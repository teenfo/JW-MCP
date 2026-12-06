/**
 * 「색인」(워치 타워 출판물 색인 1986-현재) 조회 — 연설·과제 자료 조사용.
 *
 * 구조 (2026-12-06 wol.jw.org 실측)
 *   서재 "색인" /wol/lv/…/0/5873 → "출판물 색인" → "색인 1986-2026" → "제목 색인" → 가~하·# 목록(15쪽)
 *   → 주제 문서 /wol/d/…/{번호} (약 7,000개, 예: "겸손" 1200272810)
 *   주제 문서 article 안의 p 클래스:
 *     st = 주제 제목, sa = "(또한 참조 …)"·"(유의 중간 제목: …)",
 *     su = 1단 소주제 "길러 나감: 파25.03 10-11; 파25.07 23-24",
 *     sv = 2단 소주제(바로 앞 su 아래), ss = 중간 제목("성경에 나오는 본"), sb = 빈 줄
 *   출처마다 <a href="/wol/pc/…/{주제}/{줄}/{k}"> — 열면 인용된 문서가 나온다(get_wol_document url 로 읽는다).
 *   "파15 11/15 5-6," 다음의 " 10-11;" 처럼 같은 출판물의 면만 이어지는 조각이 따로 a 로 온다.
 *
 * 데이터
 *   주제 이름 → 문서 번호 목록만 서버에 둔다(data/pub-index-subjects.json, scripts/build-pub-index.js, 매월 갱신).
 *   주제 문서 자체는 호출 때마다 wol.jw.org 에서 받는다 — 색인이 갱신되어도 늘 최신이다.
 */

import * as cheerio from 'cheerio';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clean, fetchWolPage, docUrl } from './wol-document.js';
import { resolveLocale } from './wol-locales.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function subjectsPath() {
  return process.env.JW_PUB_INDEX || path.join(ROOT, 'data', 'pub-index-subjects.json');
}

export function loadSubjects(file = subjectsPath()) {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

/** 주제 이름 찾기: 똑같은 이름 → 그 이름으로 시작 → 포함 순. */
export function findSubjects(subjects, query) {
  const q = norm(query);
  if (!q) return [];
  const exact = subjects.filter((s) => norm(s.name) === q);
  if (exact.length) return exact;
  // "청소년(기)(젊은이)", "겸허[정숙, 수수함]" — 괄호를 뗀 이름이 똑같으면 그것
  const bare = subjects.filter((s) => norm(s.name.replace(/\([^)]*\)|\[[^\]]*\]/g, '')) === q);
  if (bare.length) return bare;
  const starts = subjects.filter((s) => norm(s.name).startsWith(q));
  const contains = subjects.filter((s) => !norm(s.name).startsWith(q) && norm(s.name).includes(q));
  return [...starts, ...contains];
}

// 정기 간행물 약호와 연도: "파21.02", "파07 11/1", "깨19.2", "깨 07/3", "집교20.07", "왕06 3"
const PERIODICAL_RE = /^(파|깨|집교|왕)\s?(\d{2})(?=[./]|\s\d{1,2}\/|\s\d)/;

/** 출처 글자 → 연도(정기 간행물만). 서적(「통찰」 등)은 null. */
export function citationYear(text) {
  const m = String(text || '').trim().match(PERIODICAL_RE);
  if (!m) return null;
  const yy = parseInt(m[2], 10);
  return yy >= 50 ? 1900 + yy : 2000 + yy;
}

/** 주제 문서 HTML → { title, docid, see_also, entries: [{ level, label, path, citations: [{ text, href, year }] }] } */
export function parseSubject(html) {
  const $ = cheerio.load(html);
  const art = $('article').first();
  const docid = parseInt(((art.attr('class') || '').match(/\bdocId-(\d+)\b/) || [])[1], 10) || null;
  const title = clean(art.find('p.st').first().text()) || clean(art.find('h1').first().text());
  const seeAlso = [];
  const entries = [];
  let parent = null; // "…:" 로 끝나고 출처가 없는 1단 머리
  let midHeading = null; // "(유의 중간 제목: …)" 로 나뉘는 큰 묶음 이름

  art.find('p').each((_, p) => {
    const $p = $(p);
    const cls = ($p.attr('class') || '').split(/\s+/);
    if (cls.includes('st')) return;
    if (cls.includes('sa')) {
      const t = clean($p.text());
      if (/^\(또한 참조/.test(t)) seeAlso.push(...$p.find('a').map((_, a) => clean($(a).text())).get());
      return;
    }
    const level = cls.includes('sv') ? 2 : cls.includes('su') ? 1 : 0;
    if (!level) {
      // ss = 중간 제목("성경에 나오는 본"), sb = 빈 줄
      if (cls.includes('ss')) {
        midHeading = clean($p.text()).replace(/:$/, '') || midHeading;
        parent = null;
      }
      return;
    }
    const pcLinks = $p.find('a[href*="/wol/pc/"]');
    // 라벨 = 첫 출처 링크 앞까지의 글자
    const clone = $p.clone();
    clone.find('a[href*="/wol/pc/"]').remove();
    const label = clean(clone.text()).replace(/[:：]\s*$/, '').trim();

    const citations = [];
    pcLinks.each((_, a) => {
      const text = clean($(a).text()).replace(/[;,]\s*$/, '');
      const href = $(a).attr('href');
      // 출판물 약호 없이 면만 오는 조각(" 10-11;")은 같은 호의 다른 면 — 다른 기사일 수 있어 링크는 따로 두고
      // 앞 출처의 약호·호를 물려받는다("파15 11/15 5-6," + " 10-11" → "파15 11/15 10-11").
      if (citations.length && /^[\d\s,\-–]+$/.test(text)) {
        const prev = citations[citations.length - 1];
        const prefix = (prev.text.match(/^(.*\s)[\d,\-–]+$/) || [])[1] || '';
        citations.push({ text: `${prefix}${text.trim()}`, href, year: prev.year });
        return;
      }
      citations.push({ text, href, year: citationYear(text) });
    });

    // 1단 줄은 뒤따르는 2단(sv) 줄의 머리가 된다 — 출처가 없으면 머리로만 쓰고 목록에는 넣지 않는다.
    if (level === 1) parent = label;
    if (!citations.length) return;
    const labelPath = [midHeading, level === 2 ? parent : null, label].filter(Boolean);
    entries.push({ level, label, path: labelPath.join(' › '), citations });
  });

  return { title, docid, see_also: seeAlso, entries };
}

/**
 * 거르기: filter(소주제 글자), since(이 해 이후 정기 간행물 — 서적은 그대로 둔다).
 * 출처가 하나도 남지 않은 소주제는 뺀다.
 */
export function filterSubject(subject, { filter, since } = {}) {
  const f = norm(filter);
  const y = since ? parseInt(since, 10) : null;
  const entries = subject.entries
    .filter((e) => !f || norm(e.path).includes(f))
    .map((e) => ({ ...e, citations: y ? e.citations.filter((c) => c.year == null || c.year >= y) : e.citations }))
    .filter((e) => e.citations.length);
  return { ...subject, entries };
}

const WOL = 'https://wol.jw.org';

export function renderSubject(subject, { filter, since, maxEntries = 120 } = {}) {
  const total = subject.entries.reduce((n, e) => n + e.citations.length, 0);
  const out = [
    `「색인」 주제: ${subject.title}${filter ? ` — 소주제 "${filter}"` : ''}${since ? ` — ${since}년 이후 정기 간행물(서적은 모두)` : ''}`,
    `소주제 ${subject.entries.length}개, 출처 ${total}개 · 색인 문서 ${WOL}/ko/wol/d/r8/lp-ko/${subject.docid}`,
  ];
  if (subject.see_also.length) out.push(`또한 참조: ${subject.see_also.join(', ')}`);
  out.push('');
  subject.entries.slice(0, maxEntries).forEach((e) => {
    out.push(`- ${e.path}: ${e.citations.map((c) => `${c.text} <${c.href}>`).join('; ')}`);
  });
  if (subject.entries.length > maxEntries) {
    out.push('', `…소주제 ${subject.entries.length - maxEntries}개 더 있음 — filter(소주제 글자)나 since(연도)로 좁혀 다시 찾으십시오.`);
  }
  out.push(
    '',
    '※ 출처 링크 <…/wol/pc/…> 를 get_wol_document 의 url 로 넘기면 그 기사 본문을 받습니다.',
    '※ 약호: 파=「파수대」(파21.02 = 2021년 2월호, 파07 11/1 = 2007년 11월 1일호), 깨=「깨어라!」, 집교=집회 교재, 통=「통찰」. 숫자 끝은 면.',
  );
  return out.join('\n');
}

// ============================================================================
// 도구
// ============================================================================

export const publicationIndexTool = {
  name: 'publication_index',
  description:
    '「색인」(워치 타워 출판물 색인 1986-현재)에서 주제를 찾아 소주제별 출처(「파수대」·「깨어라!」·집회 교재·서적의 호·면) 목록을 돌려줍니다. ' +
    '연설·과제 자료 조사에서 "이 주제로 최근 기사 몇 편"을 찾을 때 씁니다 — since 로 연도를, filter 로 소주제를 좁힙니다. ' +
    '출처마다 링크가 있어 get_wol_document(url) 로 본문을 읽습니다. 주제 이름이 여럿 맞으면 후보 목록을 줍니다.',
  inputSchema: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: '주제 (예: "겸손", "기도", "부활", "청소년")' },
      filter: { type: 'string', description: '소주제 글자로 좁히기 (예: "자녀", "결혼")' },
      since: { type: 'number', description: '이 해 이후의 정기 간행물 출처만 (예: 2016). 서적 출처는 그대로 보입니다.' },
      langwritten: { type: 'string', default: 'KO', description: '현재 한국어(KO)만 지원' },
    },
    required: ['subject'],
  },
};

export const pubIndexTools = [publicationIndexTool];

export async function lookupSubject({ subject, filter, since, langwritten = 'KO' }) {
  const lang = resolveLocale(langwritten);
  if (lang.code !== 'KO') throw new Error('「색인」 조회는 지금 한국어(KO)만 지원합니다.');
  const data = loadSubjects();
  if (!data) throw new Error(`「색인」 주제 목록이 서버에 아직 없습니다 (${subjectsPath()}). scripts/build-pub-index.js 를 먼저 실행해야 합니다.`);
  const found = findSubjects(data.subjects, subject);
  if (!found.length) return { text: `「색인」에 "${subject}" 주제가 없습니다. 더 짧은 말이나 다른 표현으로 찾아 보십시오.` };
  const bareName = (n) => norm(n.replace(/\([^)]*\)|\[[^\]]*\]/g, ''));
  const exact = found.filter((s) => norm(s.name) === norm(subject) || bareName(s.name) === norm(subject));
  if (!exact.length && found.length > 1) {
    return {
      text: [`"${subject}" 와 맞는 주제가 ${found.length}개입니다. subject 에 정확한 이름을 넣어 다시 찾으십시오:`, ...found.slice(0, 40).map((s) => `- ${s.name}`)].join('\n'),
    };
  }
  const pick = exact[0] || found[0];
  const $ = await fetchWolPage(docUrl(lang, pick.docid));
  if (!$) throw new Error(`색인 문서 ${pick.docid} 를 받지 못했습니다.`);
  const parsed = filterSubject(parseSubject($.html()), { filter, since });
  return { text: renderSubject(parsed, { filter, since }) + (exact.length > 1 ? `\n※ 같은 이름의 주제가 ${exact.length}개입니다(첫 번째를 보였습니다).` : '') };
}

export async function handlePubIndexTools(request) {
  const { name, arguments: args = {} } = request.params;
  if (name !== 'publication_index') return null;
  try {
    if (!args.subject) throw new Error('subject(주제)를 넣어 주십시오.');
    const r = await lookupSubject(args);
    return { content: [{ type: 'text', text: r.text }] };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error: ${error.message}` }], isError: true };
  }
}
