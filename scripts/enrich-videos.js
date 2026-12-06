#!/usr/bin/env node
/**
 * 동영상 자막 색인 보강 — 로컬 LLM 으로 자막 구간마다 3줄 요약·주제어·등장 성구·경험담 여부를 만든다.
 *
 *   LLMGW_URL=http://127.0.0.1:8603 LLMGW_TOKEN=… [LLMGW_ROLE=jw_index] node scripts/enrich-videos.js [--db …] [--limit 50]
 *
 * - jw.org 에 요청하지 않는다. 입력은 색인 DB 의 자막 글뿐이다.
 * - 요청은 hosub LLM 게이트웨이(맥 스튜디오 로컬 모델)로만 간다 — 외부 유료 API 를 쓰지 않는다.
 * - summary 가 빈 구간만 처리한다. 다시 돌리면 이어서 한다. 한 번에 하나씩 보낸다.
 */

import { openVideoIndex, videosDbPath, fmtTime } from '../src/tools/video-index.js';
import { hasForeignScript } from '../src/tools/illustration-index.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const DB_PATH = args.db || videosDbPath();
const LIMIT = parseInt(args.limit || '100000', 10);
const ROLE = process.env.LLMGW_ROLE || 'jw_index';
// --redo-foreign 1: 요약·주제어에 한자·영어가 섞인 구간만 다시 만든다.
const REDO_FOREIGN = Boolean(args['redo-foreign']);

const SYSTEM =
  '너는 여호와의 증인 동영상 자막을 색인하는 도우미다. 주어진 자막만 근거로 삼고 없는 내용을 지어내지 않는다. 반드시 JSON 하나만 출력한다.';

function prompt(r) {
  return [
    `동영상: ${r.title} (${r.source_label})`,
    r.segments > 1 ? `구간: ${fmtTime(r.start_sec)}~${fmtTime(r.end_sec)} (${r.seq + 1}/${r.segments})` : null,
    '',
    '[자막]',
    r.text.slice(0, 6000),
    '',
    '다음 JSON 을 만들어라.',
    '{"summary": "이 구간 내용을 한국어 3문장으로 (누가 무엇을 겪고 무엇을 배웠는지)",',
    ' "keywords": ["연설 예화로 찾을 때 쓸 한국어 주제어 6~10개 — 덕목·상황·성경 인물·나라(예: 감사, 병, 박해, 청소년, 파이오니아)"],',
    ' "scriptures": ["자막에 실제로 나온 성구만 \'책 장:절\' 형식 (없으면 빈 배열)"],',
    ' "is_experience": true 또는 false  // 실제 인물의 경험담·인터뷰가 들어 있으면 true (연설·드라마·노래만이면 false)}',
  ]
    .filter((l) => l !== null)
    .join('\n');
}

async function generate(text) {
  const res = await fetch(`${process.env.LLMGW_URL}/v1/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LLMGW_TOKEN}` },
    body: JSON.stringify({ role: ROLE, prompt: text, system: SYSTEM, wait: 300 }),
  });
  const j = await res.json();
  if (j.status !== 'ok') throw new Error(`게이트웨이 ${j.status}: ${j.error || ''}`);
  return j.response;
}

function parse(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`JSON 없음: ${String(text).slice(0, 120)}`);
  const j = JSON.parse(m[0]);
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((k) => String(k).trim()).filter(Boolean);
  const summary = String(j.summary || '').trim();
  if (!summary) throw new Error('summary 비어 있음');
  return {
    summary,
    keywords: list(j.keywords).slice(0, 12).join(', '),
    scriptures: list(j.scriptures).slice(0, 12).join('; ') || null,
    is_experience: j.is_experience === true || j.is_experience === 'true' ? 1 : 0,
  };
}

async function main() {
  if (!process.env.LLMGW_URL || !process.env.LLMGW_TOKEN) throw new Error('LLMGW_URL·LLMGW_TOKEN 을 지정하십시오.');
  const t0 = Date.now();
  const db = openVideoIndex(DB_PATH, { readonly: false });
  const base = `SELECT s.*, v.title, v.source_label, v.segments FROM video_segments s JOIN videos v ON v.id = s.video_id`;
  const rows = REDO_FOREIGN
    ? db.prepare(`${base} WHERE s.summary IS NOT NULL`).all().filter((r) => hasForeignScript(r.summary) || hasForeignScript(r.keywords)).slice(0, LIMIT)
    : db.prepare(`${base} WHERE s.summary IS NULL ORDER BY v.first_published DESC, s.video_id, s.seq LIMIT ?`).all(LIMIT);
  const update = db.prepare('UPDATE video_segments SET summary=?, keywords=?, scriptures=?, is_experience=?, enriched_model=? WHERE id=?');
  let ok = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      let p;
      for (let attempt = 0; attempt < 3; attempt++) {
        p = parse(await generate(prompt(r) + (attempt ? '\n\n주의: 한글로만 쓴다. 한자·영어 낱말을 섞지 않는다.' : '')));
        if (!hasForeignScript(p.summary) && !hasForeignScript(p.keywords)) break;
      }
      p.keywords = p.keywords.split(', ').filter((k) => !hasForeignScript(k)).join(', ');
      if (hasForeignScript(p.summary)) {
        // 비운 채로 저장한다(섞인 옛 요약이 남지 않게). 다음 보통 실행 때 다시 시도된다.
        update.run(null, p.keywords || null, p.scriptures, p.is_experience, `gw:${ROLE}`, r.id);
        throw new Error('요약에 한자·영어가 섞여 비워 둠');
      }
      update.run(p.summary, p.keywords, p.scriptures, p.is_experience, `gw:${ROLE}`, r.id);
      ok++;
      if (ok % 20 === 0) console.log(`  ${ok}/${rows.length} (${Math.round((Date.now() - t0) / 1000)}초)`);
    } catch (e) {
      failed++;
      console.error(`  구간 #${r.id}: ${e.message}`);
    }
  }
  db.close();
  console.log(`\n완료: 보강 ${ok}건, 실패 ${failed}건, ${Math.round((Date.now() - t0) / 1000)}초`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
