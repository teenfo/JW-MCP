#!/usr/bin/env node
/**
 * 뜻 검색 벡터 만들기 — 삽화·동영상 구간의 색인 글을 로컬 게이트웨이로 임베딩해 data/vectors.db 에 둔다.
 *
 *   LLMGW_URL=… LLMGW_TOKEN=… [LLMGW_EMBED_ROLE=embed_search] node scripts/embed-index.js \
 *     [--illus …/illustrations.db] [--videos …/videos.db] [--out …/vectors.db] [--batch 32] [--limit N] [--redo 1]
 *
 * - **jw.org 에 요청하지 않는다.** 입력은 색인 DB 의 글(요약·주제어·그림 설명·자막)뿐이다.
 * - 바뀐 행만 한다: 벡터가 없거나, 색인 글(text_hash)이 바뀌었거나, 모델이 바뀐 행. 지워진 행의 벡터는 지운다.
 * - 요약이 아직 없는 행(보강 전)은 건너뛴다 — 요약이 들어오면 글이 바뀌어 다음 실행에서 임베딩된다.
 * - Qwen3-Embedding-4B 로 1건 약 0.5초(맥 Ollama). 처음 전체(약 4,600건)는 40분쯤, 월간 증분은 1분 안쪽.
 */

import { openIndex, illustrationsDbPath } from '../src/tools/illustration-index.js';
import { openVideoIndex, videosDbPath } from '../src/tools/video-index.js';
import { openVectors, vectorsDbPath, illustrationText, segmentText, textHash, toBlob, normalize } from '../src/tools/semantic-index.js';
import { embedTexts, embedRole, embedConfigured } from '../src/llm/embed.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const BATCH = Math.max(1, Math.min(parseInt(args.batch || '32', 10), 128));
const LIMIT = parseInt(args.limit || '1000000', 10);
const REDO = Boolean(args.redo);

/** 읽은 색인 DB 의 종류('I'·'V') — 읽지 못한 종류의 벡터는 지우지 않는다(경로를 잘못 주면 벡터가 통째로 사라지던 문제). */
const readKinds = new Set();

function sources() {
  const out = [];
  const idb = openIndex(args.illus || illustrationsDbPath());
  if (idb) {
    for (const r of idb.prepare('SELECT * FROM illustrations WHERE summary IS NOT NULL').all()) {
      out.push({ kind: 'I', id: r.id, text: illustrationText(r) });
    }
    idb.close();
    readKinds.add('I');
  } else {
    console.log('삽화 색인 DB 를 열지 못함 — 삽화 벡터는 그대로 둠');
  }
  const vdb = openVideoIndex(args.videos || videosDbPath());
  if (vdb) {
    const rows = vdb
      .prepare('SELECT s.id, v.title, s.summary, s.keywords, s.text FROM video_segments s JOIN videos v ON v.id = s.video_id WHERE s.summary IS NOT NULL')
      .all();
    for (const r of rows) out.push({ kind: 'V', id: r.id, text: segmentText(r) });
    vdb.close();
    readKinds.add('V');
  } else {
    console.log('동영상 색인 DB 를 열지 못함 — 동영상 벡터는 그대로 둠');
  }
  return out;
}

async function embedWithRetry(texts) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await embedTexts(texts, { timeoutMs: 300000 });
    } catch (e) {
      // 모델을 처음 올릴 때 503 이 날 수 있다(게이트웨이 모델 목록 갱신 전·메모리 교대).
      if (attempt >= 5) throw e;
      console.log(`  재시도 ${attempt} (${e.message})`);
      await new Promise((r) => setTimeout(r, 10000 * attempt));
    }
  }
}

async function main() {
  if (!embedConfigured()) {
    console.log('LLMGW_URL·LLMGW_TOKEN 이 없어 건너뜀 (뜻 검색 벡터를 만들지 않음)');
    return;
  }
  const role = embedRole();
  const items = sources();
  const db = openVectors(args.out || vectorsDbPath(), { readonly: false });
  const have = new Map(db.prepare('SELECT kind, ref_id, text_hash, model FROM vectors').all().map((r) => [`${r.kind}${r.ref_id}`, r]));

  // 역할이 지금 가리키는 모델 — 역할의 모델을 바꾸면 모든 행이 다시 임베딩된다(차원이 달라 섞어 쓸 수 없다).
  const currentModel = (await embedWithRetry(['모델 확인'])).model;

  const live = new Set(items.map((it) => `${it.kind}${it.id}`));
  const gone = [...have.keys()].filter((k) => readKinds.has(k[0]) && !live.has(k));
  const del = db.prepare('DELETE FROM vectors WHERE kind = ? AND ref_id = ?');
  for (const k of gone) del.run(k[0], parseInt(k.slice(1), 10));

  const todo = items
    .map((it) => ({ ...it, hash: textHash(it.text) }))
    .filter((it) => {
      const h = have.get(`${it.kind}${it.id}`);
      return REDO || !h || h.text_hash !== it.hash || h.model !== currentModel;
    })
    .slice(0, LIMIT);
  console.log(`역할 ${role} (${currentModel}): 대상 ${items.length}건, 새로 임베딩 ${todo.length}건, 지운 벡터 ${gone.length}건`);

  const up = db.prepare(
    `INSERT INTO vectors (kind, ref_id, model, text_hash, dim, vec, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (kind, ref_id) DO UPDATE SET model = excluded.model, text_hash = excluded.text_hash, dim = excluded.dim,
       vec = excluded.vec, updated_at = excluded.updated_at`,
  );
  const t0 = Date.now();
  let done = 0;
  let model;
  for (let i = 0; i < todo.length; i += BATCH) {
    const part = todo.slice(i, i + BATCH);
    const res = await embedWithRetry(part.map((it) => it.text));
    model = res.model;
    const tx = db.transaction(() => {
      part.forEach((it, j) => {
        const v = normalize(res[j]);
        up.run(it.kind, it.id, model, it.hash, v.length, toBlob(v));
      });
    });
    tx();
    done += part.length;
    if ((i / BATCH) % 10 === 0 || done === todo.length) {
      const sec = (Date.now() - t0) / 1000;
      console.log(`  ${done}/${todo.length} (${sec.toFixed(0)}초, 건당 ${((1000 * sec) / done).toFixed(0)}ms)`);
    }
  }
  db.close();
  console.log('끝');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
