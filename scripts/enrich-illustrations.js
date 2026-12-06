#!/usr/bin/env node
/**
 * 삽화 색인 보강 — 그림마다 요약(장면 문장은 그림 설명으로, 교훈 문장만 로컬 LLM), 소제목 단락 요점, 주제어를 만든다.
 * 지어냄을 막는 장치는 src/tools/illustration-summary.js 머리 주석 참고.
 *
 *   LLMGW_URL=http://127.0.0.1:8603 LLMGW_TOKEN=… node scripts/enrich-illustrations.js [--db …] [--limit 50]
 *   OLLAMA_URL=http://맥:11434 OLLAMA_MODEL=qwen4:35b-a3b node scripts/enrich-illustrations.js
 *
 * - **jw.org 에 요청하지 않는다.** 입력은 색인 DB 에 이미 있는 설명·제목·항 본문뿐이다.
 * - 요청은 사용자의 로컬 LLM(hosub 공유 게이트웨이 또는 Ollama)에만 간다 — 외부 유료 API 를 쓰지 않는다.
 * - summary 가 빈 행만 처리한다. 중간에 멈춰도 다시 돌리면 이어서 한다.
 * - 한 번에 하나씩 보낸다(다른 서비스와 같은 맥을 나눠 쓴다).
 */

import { openIndex, illustrationsDbPath, hasForeignScript } from '../src/tools/illustration-index.js';
import { sceneSentence, isThinAlt, fixedLesson, unsupportedFacts } from '../src/tools/illustration-summary.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const DB_PATH = args.db || illustrationsDbPath();
const LIMIT = parseInt(args.limit || '100000', 10);
// --redo-foreign 1: 요약·주제어에 한자·영어가 섞인 행만 다시 만든다.
const REDO_FOREIGN = Boolean(args['redo-foreign']);

const SYSTEM =
  '너는 여호와의 증인 출판물의 삽화를 색인하는 도우미다. 주어진 그림 설명·그림 제목·관련 항만 근거로 삼고, ' +
  '없는 내용을 지어내지 않는다. 반드시 JSON 하나만 출력한다.';

function prompt(r) {
  return [
    `기사: ${r.article_title}`,
    r.heading ? `소제목: ${r.heading}` : null,
    r.caption ? `그림 제목: ${r.caption}` : null,
    r.alt ? `그림 설명: ${r.alt}` : null,
    r.para_refs ? `그림이 가리키는 항: ${r.para_refs}항` : null,
    r.para_text ? `그림이 가리키는 항 본문: ${r.para_text}` : null,
    r.section_text ? `\n그림이 속한 소제목 단락 전문(단락 요점용 — 이 단락에는 다른 그림·인물·예도 들어 있다):\n${r.section_text}` : null,
    '',
    '규칙:',
    '- 그림이 무엇을 보여 주는지는 이미 그림 설명으로 쓴다. 너는 장면을 다시 묘사하지 않는다.',
    '- lesson 은 이 그림이 어떤 교훈과 연결되는지 한 문장이다. 그림 제목과 그림이 가리키는 항을 근거로 쓰고, 그림 설명에 없는 사람·행동·장소·연도를 새로 말하지 않는다. 뜻을 반대로 옮기지 않는다(예: "여호와께서 싫어하시는" ≠ "여호와를 싫어하는").',
    '- 주제어는 그림 설명·그림 제목·그림이 가리키는 항에서만 뽑는다. 단락의 다른 그림·인물·예에서 뽑지 않는다.',
    '',
    '다음 JSON 을 만들어라.',
    '{"lesson": "이 그림이 연결되는 교훈 한국어 1문장 (\\"이 그림은\\" 으로 시작)",',
    r.section_text ? ' "section_summary": "소제목 단락 전체의 요점 — 무엇을 가르치고 어떤 성구·예·적용을 드는지 한국어 2~3문장",' : null,
    ' "keywords": ["연설에서 이 그림을 찾을 때 쓸 한국어 주제어 6~10개 — 성경 인물·장면·덕목·상황(예: 청소년, 가족 숭배, 병, 박해)"]}',
  ]
    .filter((l) => l !== null)
    .join('\n');
}

async function generate(text) {
  if (process.env.LLMGW_URL && process.env.LLMGW_TOKEN) {
    const res = await fetch(`${process.env.LLMGW_URL}/v1/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LLMGW_TOKEN}` },
      body: JSON.stringify({ role: process.env.LLMGW_ROLE || 'jw_index', prompt: text, system: SYSTEM, wait: 300 }),
    });
    const j = await res.json();
    if (j.status !== 'ok') throw new Error(`게이트웨이 ${j.status}: ${j.error || ''}`);
    return { text: j.response, model: `gw:${process.env.LLMGW_ROLE || 'jw_index'}` };
  }
  const url = process.env.OLLAMA_URL;
  const model = process.env.OLLAMA_MODEL;
  if (!url || !model) throw new Error('LLMGW_URL+LLMGW_TOKEN 또는 OLLAMA_URL+OLLAMA_MODEL 을 지정하십시오.');
  const res = await fetch(`${url}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      format: 'json',
      options: { temperature: 0.2, num_predict: 400 },
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: text },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
  const j = await res.json();
  return { text: j.message?.content || '', model, tokens: (j.prompt_eval_count || 0) + (j.eval_count || 0) };
}

function parseJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`JSON 없음: ${String(text).slice(0, 120)}`);
  const j = JSON.parse(m[0]);
  // 옛 형식(summary)으로 답해도 받는다.
  const summary = String(j.lesson || j.summary || '').trim();
  const keywords = (Array.isArray(j.keywords) ? j.keywords : String(j.keywords || '').split(','))
    .map((k) => String(k).trim())
    .filter(Boolean)
    .slice(0, 12);
  if (!summary) throw new Error('summary 비어 있음');
  const sectionSummary = String(j.section_summary || '').trim() || null;
  return { summary, sectionSummary, keywords: keywords.join(', ') };
}

async function main() {
  const t0 = Date.now();
  const db = openIndex(DB_PATH, { readonly: false });
  const rows = REDO_FOREIGN
    ? db.prepare('SELECT * FROM illustrations WHERE summary IS NOT NULL ORDER BY id').all().filter((r) => hasForeignScript(r.summary) || hasForeignScript(r.keywords) || hasForeignScript(r.section_summary)).slice(0, LIMIT)
    : db
        .prepare(
          // 요약이 없거나, 소제목 단락은 모았는데 단락 요약이 아직 없는 행(단락 맥락으로 그림 요약·주제어도 다시 만든다).
          'SELECT * FROM illustrations WHERE summary IS NULL OR (section_text IS NOT NULL AND section_summary IS NULL) ORDER BY id LIMIT ?',
        )
        .all(LIMIT);
  const update = db.prepare('UPDATE illustrations SET summary = ?, section_summary = ?, keywords = ?, enriched_model = ?, review_note = ? WHERE id = ?');
  let ok = 0;
  let failed = 0;
  let tokens = 0;
  for (const r of rows) {
    try {
      let parsed;
      let out;
      for (let attempt = 0; attempt < 3; attempt++) {
        out = await generate(prompt(r) + (attempt ? '\n\n주의: 한글로만 쓴다. 한자·영어 낱말을 섞지 않는다.' : ''));
        tokens += out.tokens || 0;
        parsed = parseJson(out.text);
        if (!hasForeignScript(parsed.summary) && !hasForeignScript(parsed.keywords) && !hasForeignScript(parsed.sectionSummary)) break;
      }
      // 세 번 다 섞이면 섞인 주제어만 빼고, 요약이 섞였으면 비워 둔다(도구는 그림 설명을 보여 준다).
      const keywords = parsed.keywords.split(', ').filter((k) => !hasForeignScript(k)).join(', ');
      // 요약 = 그림 설명으로 만든 장면 문장(모델 안 거침) + 모델의 교훈 문장.
      // 설명이 이름·사물 한 줄뿐이면 교훈 문장도 정해진 문장으로 바꾼다(지어낼 틈을 없앤다).
      const lesson = isThinAlt(r) ? fixedLesson(r) : hasForeignScript(parsed.summary) ? null : parsed.summary;
      const scene = sceneSentence(r);
      const summary = lesson ? [scene, lesson].filter(Boolean).join(' ') : null;
      const facts = lesson && !isThinAlt(r) ? unsupportedFacts(lesson, r) : [];
      const reviewNote = facts.length ? `입력에 없음: ${facts.join(', ')}` : null;
      const sectionSummary = hasForeignScript(parsed.sectionSummary) ? null : parsed.sectionSummary;
      if (!summary || (r.section_text && !sectionSummary)) {
        // 섞인 부분만 비우고 저장한다(섞인 옛 요약이 남지 않게). 다음 보통 실행 때 다시 시도된다.
        update.run(summary, sectionSummary, keywords || null, out.model, reviewNote, r.id);
        throw new Error('요약에 한자·영어가 섞였거나 비어 비워 둠');
      }
      update.run(summary, sectionSummary, keywords, out.model, reviewNote, r.id);
      ok++;
      if (ok % 10 === 0) console.log(`  ${ok}/${rows.length} (${Math.round((Date.now() - t0) / 1000)}초)`);
    } catch (e) {
      failed++;
      console.error(`  #${r.id}: ${e.message}`);
    }
  }
  db.close();
  console.log(`\n완료: 보강 ${ok}건, 실패 ${failed}건, 로컬 LLM 토큰 ${tokens}, ${Math.round((Date.now() - t0) / 1000)}초`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
