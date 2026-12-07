#!/usr/bin/env node
/**
 * 동영상 태그 달기 — 삽화와 같은 고정 태그 목록(src/tools/illustration-tags.js)에서 3~6개를 고르고,
 * 제목·요약에 나오는 성경 인물·나라를 people 에 단다. 삽화와 동영상을 한 번의 태그 검색(tag_search)으로
 * 함께 찾게 하려는 것이다(사용자 요청 2026-12-06).
 *
 *   LLMGW_URL=… LLMGW_TOKEN=… node scripts/tag-videos.js [--db …] [--limit 50] [--redo 1]
 *
 * - **jw.org 에 요청하지 않는다.** 입력은 색인 DB 의 제목·출처·구간 요약·주제어뿐이다.
 * - 동영상 단위로 단다(구간 단위가 아니다) — 태그는 "이 동영상이 무엇에 관한 것인가"를 거르는 용도.
 * - "그림 종류" 축은 동영상에 맞지 않아 뺀다.
 * - tags 가 빈 동영상만, 구간 요약이 하나라도 있는 것만 처리한다(--redo 1 이면 전부).
 */

import { openVideoIndex, videosDbPath } from '../src/tools/video-index.js';
import { hasForeignScript } from '../src/tools/illustration-index.js';
import { vocabularyPrompt, encodeTags, encodePeople } from '../src/tools/illustration-tags.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const DB_PATH = args.db || videosDbPath();
const LIMIT = parseInt(args.limit || '100000', 10);
const REDO = Boolean(args.redo);
const ROLE = process.env.LLMGW_ROLE || 'jw_index';

const SYSTEM =
  '너는 여호와의 증인 동영상에 분류 태그를 다는 도우미다. 주어진 목록에 있는 태그만 글자 그대로 쓴다. ' +
  '반드시 JSON 하나만 출력한다.';
const VOCAB = vocabularyPrompt({ skipAxes: ['그림 종류'] });

export function videoTagPrompt(v, segs) {
  const sums = segs
    .filter((s) => s.summary)
    .slice(0, 6)
    .map((s, i) => `${i + 1}. ${s.summary}${s.keywords ? ` (주제어: ${s.keywords})` : ''}`);
  return [
    `동영상 제목: ${v.title}`,
    v.source_label ? `출처: ${v.source_label}` : null,
    sums.length ? `구간 요약:\n${sums.join('\n')}` : `자막 일부: ${String(segs[0]?.text || '').slice(0, 600)}`,
    '',
    '태그 목록:',
    VOCAB,
    '',
    '다음 JSON 을 만들어라. 동영상 전체가 주로 다루는 것만 고른다.',
    '{"tags": ["위 목록에서 이 동영상에 가장 잘 맞는 태그 3~6개"],',
    ' "people": ["제목이나 구간 요약에 실제로 나오는 성경 인물·장소, 경험담의 나라 이름만 (없으면 빈 배열)"]}',
  ]
    .filter((l) => l !== null)
    .join('\n');
}

async function generate(text) {
  if (!process.env.LLMGW_URL || !process.env.LLMGW_TOKEN) throw new Error('LLMGW_URL·LLMGW_TOKEN 을 지정하십시오.');
  const res = await fetch(`${process.env.LLMGW_URL}/v1/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LLMGW_TOKEN}` },
    body: JSON.stringify({ role: ROLE, prompt: text, system: SYSTEM, wait: 300 }),
  });
  const j = await res.json();
  if (j.status !== 'ok') throw new Error(`게이트웨이 ${j.status}: ${j.error || ''}`);
  return j.response;
}

function parse(text, src) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`JSON 없음: ${String(text).slice(0, 120)}`);
  const j = JSON.parse(m[0]);
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(','));
  return {
    tags: encodeTags(list(j.tags)),
    // 입력(제목·요약)에 실제로 나오는 이름만 — 삽화의 groundPeople 과 같은 이유.
    people: encodePeople(list(j.people).filter((p) => !hasForeignScript(p) && src.includes(String(p).trim()))),
  };
}

async function main() {
  const t0 = Date.now();
  const db = openVideoIndex(DB_PATH, { readonly: false });
  const videos = db
    .prepare(
      `SELECT * FROM videos v WHERE ${REDO ? '1' : 'tags IS NULL'}
       AND EXISTS (SELECT 1 FROM video_segments s WHERE s.video_id = v.id AND s.summary IS NOT NULL)
       ORDER BY id LIMIT ?`,
    )
    .all(LIMIT);
  const segsOf = db.prepare('SELECT seq, summary, keywords, text FROM video_segments WHERE video_id = ? ORDER BY seq');
  const update = db.prepare('UPDATE videos SET tags = ?, people = ? WHERE id = ?');
  let ok = 0;
  let failed = 0;
  for (const v of videos) {
    try {
      const segs = segsOf.all(v.id);
      const prompt = videoTagPrompt(v, segs);
      let out = null;
      for (let attempt = 0; attempt < 2 && !out?.tags; attempt++) {
        out = parse(await generate(prompt + (attempt ? '\n\n주의: 태그는 위 목록의 글자 그대로만 쓴다.' : '')), prompt.split('태그 목록:')[0]);
      }
      if (!out.tags) throw new Error('목록 태그를 하나도 고르지 못함');
      update.run(out.tags, out.people, v.id);
      ok++;
      if (ok % 20 === 0) console.log(`  ${ok}/${videos.length} (${Math.round((Date.now() - t0) / 1000)}초)`);
    } catch (e) {
      failed++;
      console.error(`  #${v.id}: ${e.message}`);
    }
  }
  db.close();
  console.log(`\n완료: 태그 ${ok}건, 실패 ${failed}건, ${Math.round((Date.now() - t0) / 1000)}초`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
