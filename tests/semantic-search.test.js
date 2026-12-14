/**
 * 뜻 검색 — 벡터 저장·순위·혼합, 게이트웨이가 없을 때 낱말 검색으로 돌아가기.
 * 게이트웨이는 이 테스트 안에서 띄운 가짜 HTTP 서버다(외부 네트워크 없음).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import {
  openVectors, loadVectors, rankBySimilarity, fuseRanks, normalize, toBlob, illustrationText, segmentText, textHash,
} from '../src/tools/semantic-index.js';
import { queryText } from '../src/llm/embed.js';
import { SCHEMA as ILLUS_SCHEMA } from '../src/tools/illustration-index.js';
import { SCHEMA as VIDEO_SCHEMA } from '../src/tools/video-index.js';

const dir = mkdtempSync(path.join(tmpdir(), 'jw-sem-'));

// 3차원 장난감 벡터: x=용서, y=기도, z=노아
function vecFor(text) {
  const v = [0.01, 0.01, 0.01];
  if (/용서/.test(text)) v[0] += 1;
  if (/기도|응답/.test(text)) v[1] += 1;
  if (/노아|방주/.test(text)) v[2] += 1;
  return v;
}

function makeIllusDb() {
  const p = path.join(dir, 'illustrations.db');
  if (existsSync(p)) return p;
  const db = new Database(p);
  db.exec(ILLUS_SCHEMA);
  const ins = db.prepare(
    `INSERT INTO illustrations (id, img_src, docid, doc_url, pub_symbol, issue, article_title, alt, summary, keywords, lang)
     VALUES (?, ?, 1, 'u', ?, ?, ?, ?, ?, ?, 'KO')`,
  );
  ins.run(1, '/a', 'w', '2025-01', '용서하는 사람', '두 자매가 화해합니다', '자매들이 서로 용서합니다', '용서');
  ins.run(2, '/b', 'w', '2025-02', '기도', '한 자매가 기도합니다', '여호와께서 기도에 응답하십니다', '기도');
  ins.run(3, '/c', 'lfb', null, '노아 방주', '노아 가족이 방주를 짓습니다', '노아가 순종합니다', '노아');
  db.close();
  return p;
}

function makeVectors(rows, kind) {
  const p = path.join(dir, `vectors-${kind}.db`);
  const db = openVectors(p, { readonly: false });
  const up = db.prepare('INSERT OR REPLACE INTO vectors (kind, ref_id, model, text_hash, dim, vec) VALUES (?, ?, ?, ?, ?, ?)');
  for (const [id, text] of rows) {
    const v = normalize(vecFor(text));
    up.run(kind, id, 'toy', textHash(text), v.length, toBlob(v));
  }
  db.close();
  return p;
}

test('Qwen3 역할이면 질의에 검색 지시문을 붙이고, 다른 모델은 그대로 둔다', () => {
  assert.match(queryText('용서', 'embed_qwen3'), /^Instruct: .*\nQuery: 용서$/s);
  assert.match(queryText('용서', 'embed_search'), /^Instruct: /);
  assert.equal(queryText('용서', 'embed'), '용서');
});

test('임베딩 글 틀은 평가(2026-12-13) 때와 같다 — 바꾸면 전체 재임베딩', () => {
  const t = illustrationText({ article_title: '가', heading: null, alt: '나', caption: '다', summary: '라', section_summary: '마', keywords: '바' });
  assert.equal(t, '기사: 가\n소제목: \n그림: 나 다\n요약: 라\n단락 요점: 마\n주제어: 바');
  const v = segmentText({ title: 'T', summary: 'S', keywords: null, text: 'x'.repeat(2000) });
  assert.equal(v.length, '동영상: T\n요약: S\n주제어: \n자막: '.length + 1500);
});

test('벡터 저장·읽기와 코사인 순위', () => {
  const p = makeVectors([[1, '용서'], [2, '기도'], [3, '노아']], 'I');
  const store = loadVectors('I', p);
  assert.equal(store.dim, 3);
  assert.equal(store.model, 'toy');
  const r = rankBySimilarity(store, [0.1, 1, 0], 3);
  assert.equal(r[0].id, 2);
  assert.throws(() => rankBySimilarity(store, [1, 0], 3), /차원/);
});

test('RRF: 두 순위에 다 있는 것이 앞선다', () => {
  assert.deepEqual(fuseRanks([{ ids: [1, 2, 3] }, { ids: [3, 2], weight: 0.5 }]), [2, 3, 1]);
});

test('게이트웨이 설정이 없으면 낱말 검색으로 돌아간다', async () => {
  const illus = makeIllusDb();
  delete process.env.LLMGW_URL;
  delete process.env.LLMGW_TOKEN;
  const { smartSearchIllustrations } = await import('../src/tools/smart-search.js');
  const db = new Database(illus, { readonly: true });
  const out = await smartSearchIllustrations(db, { query: '용서' });
  db.close();
  assert.equal(out.method, 'keyword');
  assert.match(out.note, /게이트웨이/);
  assert.equal(out.rows[0].id, 1);
});

let gatewayModel = 'toy';

test('뜻 검색: 낱말이 안 맞아도 뜻이 가까운 그림을 찾고, 필터는 그대로 적용된다', async () => {
  const illus = makeIllusDb();
  process.env.JW_VECTORS_DB = makeVectors([[1, '용서'], [2, '기도 응답'], [3, '노아 방주']], 'I');
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { input } = JSON.parse(body);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', model: gatewayModel, embeddings: input.map(vecFor) }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.LLMGW_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.LLMGW_TOKEN = 't';
  try {
    const { smartSearchIllustrations } = await import('../src/tools/smart-search.js');
    const db = new Database(illus, { readonly: true });
    // "응답된 체험" — 낱말 검색으로는 2번의 '응답'만 맞지만, 뜻 검색은 기도 그림을 1위로
    const sem = await smartSearchIllustrations(db, { query: '기도가 응답된 체험', mode: 'semantic', limit: 3 });
    assert.equal(sem.method, 'semantic');
    assert.equal(sem.rows[0].id, 2);
    // 필터: pub=lfb 이면 노아 그림만
    const f = await smartSearchIllustrations(db, { query: '기도가 응답된 체험', pub: 'lfb' });
    assert.deepEqual(f.rows.map((r) => r.id), [3]);
    // 기본(auto)은 뜻 검색, 혼합은 mode=hybrid 로만
    const a = await smartSearchIllustrations(db, { query: '방주를 지은 노아' });
    assert.equal(a.method, 'semantic');
    assert.equal(a.rows[0].id, 3);
    const h = await smartSearchIllustrations(db, { query: '방주를 지은 노아', mode: 'hybrid' });
    assert.equal(h.method, 'hybrid');
    assert.equal(h.rows[0].id, 3);
    // 게이트웨이 모델이 바뀌어 저장된 벡터와 다르면(차원이 같아도) 낱말 검색으로 돌아간다
    gatewayModel = 'other';
    const m = await smartSearchIllustrations(db, { query: '방주를 지은 노아 새 질의' });
    assert.equal(m.method, 'keyword');
    assert.match(m.note, /모델/);
    // 벡터를 새 모델로 다시 만든 경우: 캐시된 옛 질의 벡터를 버리고 다시 임베딩해 뜻 검색으로 돌아온다
    gatewayModel = 'toy';
    const r = await smartSearchIllustrations(db, { query: '방주를 지은 노아 새 질의' });
    assert.equal(r.method, 'semantic');
    db.close();
  } finally {
    server.close();
    delete process.env.LLMGW_URL;
    delete process.env.LLMGW_TOKEN;
    delete process.env.JW_VECTORS_DB;
  }
});

test('동영상 뜻 검색은 동영상마다 가장 가까운 구간 하나를 낸다', async () => {
  const p = path.join(dir, 'videos.db');
  const db = new Database(p);
  db.exec(VIDEO_SCHEMA);
  db.prepare(`INSERT INTO videos (id, lank, title, source, url, segments) VALUES (1, 'a', '긴 방송', 'monthly', 'u1', 2), (2, 'b', '짧은 영상', 'lff', 'u2', 1)`).run();
  const seg = db.prepare('INSERT INTO video_segments (id, video_id, seq, start_sec, end_sec, text, summary) VALUES (?, ?, ?, ?, ?, ?, ?)');
  seg.run(10, 1, 0, 0, 100, '노아 이야기', '노아');
  seg.run(11, 1, 1, 100, 200, '용서 이야기', '용서');
  seg.run(20, 2, 0, 0, 50, '용서', '용서와 화해');
  db.close();
  process.env.JW_VECTORS_DB = makeVectors([[10, '노아'], [11, '용서'], [20, '용서']], 'V');
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { input } = JSON.parse(body);
      res.end(JSON.stringify({ status: 'ok', model: 'toy', embeddings: input.map(vecFor) }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.LLMGW_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.LLMGW_TOKEN = 't';
  try {
    const { smartSearchVideos } = await import('../src/tools/smart-search.js');
    const vdb = new Database(p, { readonly: true });
    const out = await smartSearchVideos(vdb, { query: '형제를 용서하기', mode: 'semantic' });
    vdb.close();
    assert.equal(out.rows.length, 2);
    const long = out.rows.find((r) => r.id === 1);
    assert.equal(long.seq, 1, '긴 방송은 용서 구간(100초~)을 낸다');
  } finally {
    server.close();
    delete process.env.LLMGW_URL;
    delete process.env.LLMGW_TOKEN;
    delete process.env.JW_VECTORS_DB;
  }
});
