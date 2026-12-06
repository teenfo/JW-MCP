#!/usr/bin/env node
/**
 * 삽화 태그 달기 — 로컬 LLM 이 정해진 태그 목록(src/tools/illustration-tags.js)에서만 3~6개를 고르고,
 * 성경 인물·장소·체험기 나라를 따로 단다.
 *
 *   LLMGW_URL=http://127.0.0.1:8603 LLMGW_TOKEN=… node scripts/tag-illustrations.js [--db …] [--limit 50] [--redo 1]
 *
 * - **jw.org 에 요청하지 않는다.** 입력은 색인 DB 의 그림 설명·제목·요약·단락 요점뿐이다(짧은 프롬프트).
 * - 요청은 사용자의 로컬 LLM 게이트웨이에만 간다(역할 LLMGW_ROLE, 기본 jw_index).
 * - tags 가 빈 행만 처리한다(--redo 1 이면 전부 다시). 요약(summary)이 아직 없는 행은 건너뛴다.
 * - 목록에 없는 태그는 버리고(normalizeTag), 다 버려지면 한 번 더 묻는다.
 */

import { openIndex, illustrationsDbPath, hasForeignScript, groundPeople } from '../src/tools/illustration-index.js';
import { vocabularyPrompt, encodeTags, encodePeople } from '../src/tools/illustration-tags.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const DB_PATH = args.db || illustrationsDbPath();
const LIMIT = parseInt(args.limit || '100000', 10);
const REDO = Boolean(args.redo);
const ROLE = process.env.LLMGW_ROLE || 'jw_index';

const SYSTEM =
  '너는 여호와의 증인 출판물 삽화에 분류 태그를 다는 도우미다. 주어진 목록에 있는 태그만 글자 그대로 쓴다. ' +
  '반드시 JSON 하나만 출력한다.';

const VOCAB = vocabularyPrompt();

export function tagPrompt(r) {
  return [
    `기사: ${r.article_title}${r.pub_label ? ` (${r.pub_label})` : ''}`,
    r.section_heading ? `소제목: ${r.section_heading}` : r.heading ? `소제목: ${r.heading}` : null,
    r.caption ? `그림 제목: ${r.caption}` : null,
    r.alt ? `그림 설명: ${r.alt}` : null,
    r.summary ? `그림 요약: ${r.summary}` : null,
    r.section_summary ? `단락 요점: ${r.section_summary}` : null,
    '',
    '태그 목록:',
    VOCAB,
    '',
    '다음 JSON 을 만들어라. 태그는 그림 설명·그림 제목·그림 요약을 기준으로 고르고, 단락 요점은 그림이 가르치는 점을 고를 때만 참고한다.',
    '{"tags": ["위 목록에서 이 그림에 가장 잘 맞는 태그 3~6개 — 그림 종류 1개를 꼭 포함, 그림과 직접 관련 없는 일반적인 덕목은 넣지 않는다"],',
    ' "people": ["그림 설명이나 그림 제목에 실제로 나오는 성경 인물·장소, 체험기의 나라 이름만 (단락에만 나오는 이름은 넣지 않는다, 없으면 빈 배열)"]}',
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

function parse(text, r) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`JSON 없음: ${String(text).slice(0, 120)}`);
  const j = JSON.parse(m[0]);
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(','));
  return {
    tags: encodeTags(list(j.tags)),
    // 그림 설명·제목에 없는 이름(단락의 다른 인물)은 코드로 한 번 더 뺀다(groundPeople 주석 참고).
    people: encodePeople(groundPeople(r, list(j.people)).filter((p) => !hasForeignScript(p))),
  };
}

async function main() {
  const t0 = Date.now();
  const db = openIndex(DB_PATH, { readonly: false });
  const rows = db
    .prepare(`SELECT * FROM illustrations WHERE summary IS NOT NULL ${REDO ? '' : 'AND tags IS NULL'} ORDER BY id LIMIT ?`)
    .all(LIMIT);
  const update = db.prepare('UPDATE illustrations SET tags = ?, people = ? WHERE id = ?');
  let ok = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      let out = null;
      for (let attempt = 0; attempt < 2 && !out?.tags; attempt++) {
        out = parse(await generate(tagPrompt(r) + (attempt ? '\n\n주의: 태그는 위 목록의 글자 그대로만 쓴다.' : '')), r);
      }
      if (!out.tags) throw new Error('목록 태그를 하나도 고르지 못함');
      update.run(out.tags, out.people, r.id);
      ok++;
      if (ok % 20 === 0) console.log(`  ${ok}/${rows.length} (${Math.round((Date.now() - t0) / 1000)}초)`);
    } catch (e) {
      failed++;
      console.error(`  #${r.id}: ${e.message}`);
    }
  }
  db.close();
  console.log(`\n완료: 태그 ${ok}건, 실패 ${failed}건, ${Math.round((Date.now() - t0) / 1000)}초`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
