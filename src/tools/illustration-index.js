/**
 * 출판물 삽화 색인 — illustration_search 도구와 색인 파서·스키마.
 *
 * ## 무엇을 저장하나
 *
 * **그림 파일은 저장하지 않는다.** wol.jw.org 문서의 `<figure>` 에서 아래 정보만 뽑는다.
 *
 * - 그림 주소 `img[src]` (`/ko/wol/mp/r8/lp-ko/w26/2026/598` 꼴) — 필요할 때 열어 본다
 * - 그림 설명 `img[alt]` — 대개 "삽화 모음: … 1. … 2. …" 처럼 장면을 자세히 적는다
 * - 그림 제목 `figcaption` — 대개 "(3항 참조)" 로 관련 항을 가리킨다
 * - 출처: 출판물·호·면(`span.pageNum`)·문서 번호·기사 제목·연구 주간
 * - 맥락: 가장 가까운 소제목, 참조 항(없으면 바로 앞 항)의 본문 앞부분과 인용 성구
 *
 * 요약·주제어(summary/keywords)는 색인 수집 뒤 로컬 LLM 이 채운다
 * (scripts/enrich-illustrations.js). 비어 있어도 검색은 된다.
 *
 * ## 이 파일의 경계
 *
 * - `parseFigures` 는 HTML 문자열만 받는다 — 네트워크 없이 테스트한다.
 * - 도구(illustration_search)는 **서버 디스크의 SQLite 만 읽는다.** 외부 요청이 없다.
 *   수집(네트워크)은 scripts/build-illustration-index.js 의 몫이고 safeFetch 를 거친다.
 * - 색인 DB 는 저장소에 커밋하지 않는다(공개 저장소). 기본 위치 `data/illustrations.db`
 *   (gitignore), `JW_ILLUSTRATIONS_DB` 로 변경.
 *
 * ## 검색 방식
 *
 * 한국어는 조사가 붙어 FTS 토큰이 어긋나고("감사를" ≠ "감사"), trigram 은 두 글자
 * 검색어("감사")를 못 찾는다. 색인이 수천 건 규모라 **LIKE 부분 일치 + 필드 가중치**로
 * 충분하다. 성구 검색은 책 번호·장으로 정규화한 열(`scripture_keys`)로 한다.
 */

import * as cheerio from 'cheerio';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clean, parseCitation, resolveBook, bookLabel } from './wol-document.js';
import { TAG_AXES, normalizeTag, decodeTags } from './illustration-tags.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function illustrationsDbPath() {
  return process.env.JW_ILLUSTRATIONS_DB || path.join(ROOT, 'data', 'illustrations.db');
}

/** 월간 색인 갱신 보고서(scripts/monthly-index.js 가 쓰고 /api/dash/summary 가 읽는다) */
export function indexReportPath() {
  return process.env.JW_INDEX_REPORT || path.join(path.dirname(illustrationsDbPath()), 'index-report.json');
}

// ============================================================================
// 스키마
// ============================================================================

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS illustrations (
  id             INTEGER PRIMARY KEY,
  img_src        TEXT NOT NULL,          -- /ko/wol/mp/r8/lp-ko/w26/2026/598
  img_small_src  TEXT,
  lang           TEXT NOT NULL DEFAULT 'KO',
  pub_symbol     TEXT,                   -- w, mwb, lff …
  pub_label      TEXT,                   -- 「파수대」(연구용) 2026년 10월호
  issue          TEXT,                   -- 2026-10 (정기 간행물만)
  docid          INTEGER NOT NULL,
  doc_url        TEXT NOT NULL,
  article_title  TEXT,
  study_week     TEXT,                   -- 2026년 12월 14-20일 (연구 기사만)
  page           INTEGER,                -- 인쇄본 면
  heading        TEXT,                   -- 가장 가까운 소제목(상자 안이면 상자 제목)
  in_box         INTEGER NOT NULL DEFAULT 0,
  alt            TEXT,
  caption        TEXT,
  para_refs      TEXT,                   -- "3" / "14,15"
  para_text      TEXT,                   -- 참조 항 본문 앞부분(맥락용)
  section_heading TEXT,                  -- 그림이 속한 소제목 단락(둘 이상이면 " / ", 첫 소제목 앞은 "도입")
  section_paras  TEXT,                   -- 그 단락의 항 번호 "3-7"
  section_text   TEXT,                   -- 소제목 단락 전문(LLM 요약 입력용, 검색엔 쓰지 않음)
  section_summary TEXT,                  -- 로컬 LLM: 소제목 단락 요점 2~3문장
  scriptures     TEXT,                   -- 참조 항의 성구 인용(표시용)
  scripture_keys TEXT,                   -- " 19:23 45:1 " (책번호:장, 검색용)
  width          INTEGER,
  height         INTEGER,
  summary        TEXT,                   -- 로컬 LLM: 2문장 요약
  keywords       TEXT,                   -- 로컬 LLM: 주제어 쉼표 구분
  tags           TEXT,                   -- 로컬 LLM: 정해진 목록의 태그 "|청소년|용기|" (illustration-tags.js)
  people         TEXT,                   -- 로컬 LLM: 성경 인물·장소·나라 "|다윗|한나|"
  enriched_model TEXT,
  review_note    TEXT,                   -- 검수 표시: 요약에 입력에 없는 숫자·제목이 있으면 그 목록 (illustration-summary.js)
  collected_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (docid, img_src)
);
CREATE INDEX IF NOT EXISTS idx_illus_pub ON illustrations (pub_symbol, issue);
CREATE TABLE IF NOT EXISTS sources (
  docid        INTEGER NOT NULL,
  lang         TEXT NOT NULL DEFAULT 'KO',     -- WOL 문서 번호는 언어판끼리 같다 → 언어별로 따로 센다
  pub_symbol   TEXT,
  pub_label    TEXT,
  issue        TEXT,
  title        TEXT,
  figures      INTEGER,
  fetched_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (docid, lang)
);
`;

// ============================================================================
// 파싱
// ============================================================================

const PARA_REF_RE = /\(([\d,\s\-–~]+)\s*항(?:과 [^)]*)?\s*참조\)/;

/** "(3항 참조)", "(14, 15항 참조)", "(4-6항 참조)" → [3] / [14,15] / [4,5,6] */
export function parseParaRefs(caption) {
  const m = String(caption || '').match(PARA_REF_RE);
  if (!m) return [];
  const out = [];
  for (const part of m[1].split(',')) {
    const r = part.trim().match(/^(\d+)(?:\s*[-–~]\s*(\d+))?$/);
    if (!r) continue;
    const a = parseInt(r[1], 10);
    const b = r[2] ? parseInt(r[2], 10) : a;
    for (let i = a; i <= b && i - a < 20; i++) out.push(i);
  }
  return out;
}

function citationsIn($, el, langCode) {
  const refs = [];
  const groups = new Map();
  $(el)
    .find('a.b')
    .each((_, a) => {
      const bid = String($(a).attr('data-bid') || '').split('-')[0] || `_${refs.length}`;
      if (!groups.has(bid)) groups.set(bid, { book: null, chapter: null });
      const ref = parseCitation($(a).text(), groups.get(bid), langCode);
      if (ref.text) refs.push(ref);
    });
  return refs;
}

function refLabel(ref, langCode) {
  if (!ref.book) return ref.text;
  const name = bookLabel(ref.book, langCode);
  return ref.chapter ? `${name} ${ref.chapter}${ref.verses ? `:${ref.verses}` : ''}` : name;
}

/** [3,4,5,7] → "3-5, 7" */
function paraRange(nums) {
  const xs = [...new Set(nums)].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < xs.length; i++) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    out.push(i === j ? `${xs[i]}` : `${xs[i]}-${xs[j]}`);
    i = j;
  }
  return out.join(', ');
}

/**
 * 문서 HTML 에서 그림을 뽑는다.
 *
 * @returns {{ docid, symbol, title, week, figures: object[] }}
 */
export function parseFigures(html, { langCode = 'KO' } = {}) {
  const $ = cheerio.load(html);
  const article = $('article').first();
  const cls = article.attr('class') || '';
  const docid = parseInt((cls.match(/\bdocId-(\d+)\b/) || [])[1], 10) || null;
  const symbol = (cls.match(/\bpub-([a-z][a-z0-9]*)\b/i) || [])[1] || null;
  const title = clean(article.find('h1').first().text());
  const week = clean(article.find('header p.contextTtl, p.contextTtl').first().text()) || null;

  // 번호 항: 번호 → { text, refs }
  const paragraphs = new Map();
  article.find('p').each((_, p) => {
    const pnum = $(p).find('span.parNum').attr('data-pnum');
    if (!pnum) return;
    const n = parseInt(pnum, 10);
    if (paragraphs.has(n)) return;
    const text = clean($(p).text()).replace(new RegExp(`^${pnum}\\s+`), '');
    paragraphs.set(n, { text, refs: citationsIn($, p, langCode) });
  });

  // 문서 순서대로 훑으며 면·소제목·직전 항을 따라간다.
  let page = null;
  let heading = null;
  let lastPara = null;
  const figures = [];
  // 소제목 단락: 첫 소제목 앞(도입)이 0번. 항 → 단락 번호.
  const sections = [{ heading: null, paras: [], free: [] }];
  const paraSection = new Map();

  article.find('span.pageNum, h2, h3, p, figure').each((_, node) => {
    const $n = $(node);
    if ($n.is('span.pageNum')) {
      const no = parseInt($n.attr('data-no'), 10);
      if (no) page = no;
      return;
    }
    if ($n.is('h2, h3')) {
      if (!$n.closest('.boxSupplement').length && !$n.closest('header').length) {
        const h = clean($n.text());
        if (h) {
          heading = h;
          sections.push({ heading: h, paras: [], free: [] });
        }
      }
      return;
    }
    if ($n.is('p')) {
      const pnum = $n.find('span.parNum').attr('data-pnum');
      if (pnum && !$n.closest('.boxSupplement').length) {
        lastPara = parseInt(pnum, 10);
        if (!paraSection.has(lastPara)) {
          paraSection.set(lastPara, sections.length - 1);
          sections[sections.length - 1].paras.push(lastPara);
        }
      } else if (!pnum && !$n.closest('.boxSupplement, figure, header, .groupFootnote').length) {
        // 번호 없는 본문(체험기·역사 기사·「알고 계십니까?」) — 번호 항이 없는 단락에서 대신 쓴다.
        const t = clean($n.text());
        if (t) sections[sections.length - 1].free.push(t);
      }
      return;
    }

    // figure
    const img = $n.find('img').first();
    const src = img.attr('src');
    if (!src || !/\/wol\/mp\//.test(src)) return;
    const box = $n.closest('.boxSupplement');
    // 그림 제목 끝의 각주 표시(a.fn → "…(1항 참조)b")는 뺀다.
    const cap = $n.find('figcaption').clone();
    cap.find('a.fn, sup').remove();
    const caption = clean(cap.text()).replace(/\)\s*[a-z]$/, ')');
    const refs = parseParaRefs(caption);
    const ctxParas = (refs.length ? refs : lastPara ? [lastPara] : []).filter((n) => paragraphs.has(n));
    const paraText = ctxParas.map((n) => `${n}. ${paragraphs.get(n).text}`).join(' ').slice(0, 700);
    const scr = ctxParas.flatMap((n) => paragraphs.get(n).refs);
    const keys = new Set();
    for (const r of scr) if (r.book && r.chapter) keys.add(`${r.book}:${r.chapter}`);
    // 그림이 속한 소제목 단락. 항 참조가 있으면 그 항들의 단락, 없으면 그림 앞뒤 단락
    // (바로 앞 항의 단락 + 그림이 놓인 단락 — 소제목 바로 밑 그림은 뒤 단락을 설명한다).
    // 단락의 항은 문서를 다 훑은 뒤에야 다 모이므로 번호만 적어 두고 나중에 채운다.
    // 그림 제목이 아직 나오지 않은 뒤쪽 항을 가리킬 수도 있으니 항 번호는 그대로 두고 나중에 단락으로 바꾼다.
    const secIdx = refs.length ? null : [lastPara != null ? paraSection.get(lastPara) : null, sections.length - 1];
    const boxText = box.length ? clean(box.text()).slice(0, 2500) : null;

    figures.push({
      img_src: src,
      img_small_src: img.attr('data-img-small-src') || null,
      alt: clean(img.attr('alt')) || null,
      caption: caption || null,
      page,
      heading: box.length ? clean(box.find('.boxTtl').first().text()) || heading : heading,
      in_box: box.length ? 1 : 0,
      para_refs: refs.length ? refs.join(',') : null,
      para_text: paraText || null,
      scriptures: [...new Set(scr.map((r) => refLabel(r, langCode)))].join('; ') || null,
      scripture_keys: keys.size ? ` ${[...keys].join(' ')} ` : null,
      width: parseInt(img.attr('width'), 10) || null,
      height: parseInt(img.attr('height'), 10) || null,
      _refs: refs,
      _sec: secIdx,
      _box: boxText,
    });
  });

  // 소제목 단락 전문을 채운다.
  const SECTION_MAX = 6000;
  for (const f of figures) {
    const idx = f._sec || f._refs.filter((n) => paraSection.has(n)).map((n) => paraSection.get(n));
    const hasText = (sec) => sec.paras.length || sec.free.length;
    let secs = [...new Set(idx.filter((i) => i != null))]
      .sort((x, y) => x - y)
      .map((i) => sections[i])
      .filter(hasText);
    // 머리 그림(소제목 바로 앞, 도입 글 없음 — 배부용 「파수대」)은 뒤에 오는 첫 단락을 설명한다.
    if (!secs.length && f._sec) {
      const next = sections.slice(Math.max(-1, ...idx.filter((i) => i != null)) + 1).find(hasText);
      if (next) secs = [next];
    }
    const parts = secs.map((sec) =>
      [
        `[${sec.heading || '도입'}]`,
        ...(sec.paras.length ? sec.paras.map((n) => `${n}. ${paragraphs.get(n)?.text || ''}`) : sec.free),
      ].join('\n'),
    );
    if (f._box) parts.unshift(`[네모 상자] ${f._box}`);
    f.section_heading = secs.length ? secs.map((sec) => sec.heading || '도입').join(' / ') : null;
    f.section_paras = secs.some((sec) => sec.paras.length) ? paraRange(secs.flatMap((sec) => sec.paras)) : null;
    f.section_text = parts.length ? parts.join('\n\n').slice(0, SECTION_MAX) : null;
    delete f._sec;
    delete f._refs;
    delete f._box;
  }

  // 같은 그림이 한 문서에 두 번(본문·상자) 실리면 하나만.
  const seen = new Set();
  return {
    docid,
    symbol,
    title,
    week,
    figures: figures.filter((f) => (seen.has(f.img_src) ? false : seen.add(f.img_src))),
  };
}

// ============================================================================
// DB
// ============================================================================

export function openIndex(dbPath = illustrationsDbPath(), { readonly = true } = {}) {
  const Database = require('better-sqlite3');
  if (readonly && !existsSync(dbPath)) return null;
  if (!readonly) mkdirSync(path.dirname(dbPath), { recursive: true }); // data/ 는 gitignore 라 새 체크아웃엔 없다
  const db = new Database(dbPath, { readonly, fileMustExist: readonly });
  if (!readonly) {
    // 첫 판 sources 는 lang 없이 docid 만 키였다 — 언어 열을 넣어 옮긴다(기존 행은 KO).
    const cols = db.prepare("SELECT name FROM pragma_table_info('sources')").all().map((c) => c.name);
    if (cols.length && !cols.includes('lang')) {
      db.exec(`ALTER TABLE sources RENAME TO sources_v1;`);
      db.exec(SCHEMA);
      db.exec(`INSERT INTO sources (docid, lang, pub_symbol, pub_label, issue, title, figures, fetched_at)
               SELECT docid, 'KO', pub_symbol, pub_label, issue, title, figures, fetched_at FROM sources_v1;
               DROP TABLE sources_v1;`);
    }
    db.exec(SCHEMA);
    // 소제목 단락 열(2026-12-06 추가)이 없는 옛 DB 에 열을 붙인다.
    const icols = new Set(db.prepare("SELECT name FROM pragma_table_info('illustrations')").all().map((c) => c.name));
    for (const c of ['section_heading', 'section_paras', 'section_text', 'section_summary', 'tags', 'people', 'review_note']) {
      if (!icols.has(c)) db.exec(`ALTER TABLE illustrations ADD COLUMN ${c} TEXT`);
    }
  }
  return db;
}

// ============================================================================
// 검색
// ============================================================================

/** 검색어 하나가 각 필드에 있으면 더하는 점수. 설명(alt)·제목(caption)·주제어가 핵심. */
const FIELD_WEIGHTS = [
  ['keywords', 5],
  ['tags', 4],
  ['people', 4],
  ['caption', 4],
  ['alt', 3],
  ['summary', 3],
  ['section_summary', 2],
  ['heading', 2],
  ['section_heading', 1],
  ['article_title', 2],
  ['para_text', 1],
];

/** "감사 기도, 가족" → ['감사', '기도', '가족'] */
export function splitTerms(query) {
  return [...new Set(String(query || '').split(/[\s,·/]+/).map((t) => t.trim()).filter((t) => t.length >= 1))].slice(0, 8);
}

/**
 * 성구 문자열 → 검색 키 " 책:장 ". "시편 23", "시 23:4", "Psalm 23" 모두 받는다.
 * 절은 무시한다(그림 맥락은 항 단위라 장 일치로 충분).
 */
export function scriptureKey(scripture, langCode = 'KO') {
  const m = String(scripture || '').trim().match(/^(.+?)\s*(\d+)(?:\s*[:：장]\s*\d.*)?$/);
  if (!m) return null;
  const book = resolveBook(m[1].trim(), langCode);
  return ` ${book}:${parseInt(m[2], 10)} `;
}

/** 읽기 전용으로 연 옛 DB 에는 새 열(section_*)이 없을 수 있다 — 있는 열만 검색한다. */
const columnCache = new WeakMap();
function fieldWeights(db) {
  if (!columnCache.has(db)) {
    const cols = new Set(db.prepare("SELECT name FROM pragma_table_info('illustrations')").all().map((c) => c.name));
    columnCache.set(db, FIELD_WEIGHTS.filter(([col]) => cols.has(col)));
  }
  return columnCache.get(db);
}

/** "청소년, 용기" 또는 ['청소년','용기'] → 목록 태그 배열. 목록에 없는 말이면 오류(조용히 빈 결과를 주지 않게). */
export function parseTagFilter(tags) {
  const raw = Array.isArray(tags) ? tags : String(tags || '').split(/[,，]/);
  const out = [];
  for (const t of raw.map((x) => String(x).trim()).filter(Boolean)) {
    const n = normalizeTag(t);
    if (!n) throw new Error(`목록에 없는 태그입니다: "${t}" — illustration_tag_list 로 목록을 보십시오.`);
    out.push(n);
  }
  return [...new Set(out)];
}

export function searchIllustrations(db, { query, scripture, pub, since, tags, people, limit = 8, langwritten = 'KO', onlyIds } = {}) {
  // onlyIds: 뜻 검색이 고른 후보 id — 낱말 점수 없이 필터만 적용한다(순서는 부르는 쪽이 맞춘다).
  const terms = onlyIds ? [] : splitTerms(query);
  const weights = fieldWeights(db);
  const where = [];
  const params = [];
  let score = '0';
  let matched = '0';

  if (terms.length) {
    const parts = [];
    for (const t of terms) {
      const like = `%${t.replace(/[%_]/g, '')}%`;
      for (const [col, w] of weights) {
        parts.push(`(CASE WHEN ${col} LIKE ? THEN ${w} ELSE 0 END)`);
        params.push(like);
      }
    }
    score = parts.join(' + ');
  }
  // 여러 낱말 검색은 "맞은 낱말 수"가 먼저다 — "병 인내" 에서 "근위병"(병만 맞음)이
  // 두 낱말이 다 맞는 그림보다 앞서던 것을 막는다(2026-12-06 품질 측정).
  const matchedParams = [];
  if (terms.length > 1) {
    matched = terms
      .map((t) => {
        const like = `%${t.replace(/[%_]/g, '')}%`;
        const cols = weights.map(([col]) => `${col} LIKE ?`);
        for (let i = 0; i < cols.length; i++) matchedParams.push(like);
        return `(CASE WHEN ${cols.join(' OR ')} THEN 1 ELSE 0 END)`;
      })
      .join(' + ');
  }
  // score 자리의 ? 들이 WHERE 의 ? 보다 먼저 온다.
  const scoreParams = params.splice(0);

  if (scripture) {
    const key = scriptureKey(scripture, langwritten);
    if (!key) throw new Error(`성구를 알아보지 못했습니다: "${scripture}" (예: "시편 23", "요한복음 3:16")`);
    where.push('scripture_keys LIKE ?');
    params.push(`%${key}%`);
  }
  const tagList = parseTagFilter(tags);
  if (tagList.length) {
    if (!weights.some(([c]) => c === 'tags')) throw new Error('이 색인에는 아직 태그가 없습니다.');
    for (const t of tagList) {
      where.push('tags LIKE ?');
      params.push(`%|${t}|%`);
    }
  }
  if (people) {
    if (!weights.some(([c]) => c === 'people')) throw new Error('이 색인에는 아직 인물 태그가 없습니다.');
    where.push('people LIKE ?');
    params.push(`%|${String(people).trim()}|%`);
  }
  if (pub) {
    where.push('pub_symbol = ?');
    params.push(String(pub));
  }
  if (since) {
    where.push('issue >= ?');
    params.push(String(since));
  }
  where.push('lang = ?');
  params.push(String(langwritten || 'KO').toUpperCase());
  if (onlyIds) {
    if (!onlyIds.length) return [];
    where.push(`id IN (${onlyIds.map((x) => parseInt(x, 10) || 0).join(',')})`);
  }

  const n = onlyIds ? onlyIds.length : Math.max(1, Math.min(parseInt(limit, 10) || 8, 20));
  const sql = `SELECT *, (${score}) AS score, (${matched}) AS matched FROM illustrations
    WHERE ${where.join(' AND ')}
    ${terms.length ? `AND (${score}) > 0` : ''}
    ORDER BY matched DESC, score DESC, issue DESC, page ASC
    LIMIT ${n}`;
  const all = terms.length ? [...scoreParams, ...matchedParams, ...params, ...scoreParams] : params;
  return db.prepare(sql).all(...all);
}

const WOL_HOST = 'https://wol.jw.org';

export function renderResults(rows, { query, scripture, tags, people, total }) {
  const tagText = Array.isArray(tags) ? tags.join(', ') : tags;
  const head = `삽화 색인 검색 — ${[query && `"${query}"`, scripture && `성구 ${scripture}`, tagText && `태그 ${tagText}`, people && `인물 ${people}`].filter(Boolean).join(', ')} : ${rows.length}건` +
    (total != null ? ` (색인 전체 ${total}건)` : '');
  if (!rows.length) {
    return `${head}\n\n찾은 그림이 없습니다. 더 넓은 낱말(예: "기도" 대신 "감사")이나 다른 표현으로 다시 찾아 보십시오. 색인 범위 밖이면 WOL 검색이 필요합니다.`;
  }
  const out = [head, ''];
  rows.forEach((r, i) => {
    out.push(`## ${i + 1}. ${r.caption || r.alt?.slice(0, 60) || '(제목 없음)'}`);
    out.push(`- 출처: ${[r.pub_label, r.page ? `${r.page}면` : null].filter(Boolean).join(' ')} — 「${r.article_title}」${r.study_week ? ` (${r.study_week} 연구)` : ''}`);
    if (r.heading) out.push(`- 소제목: ${r.heading}${r.in_box ? ' (네모 상자)' : ''}`);
    if (r.alt) out.push(`- 그림 설명: ${r.alt}`);
    if (r.summary) out.push(`- 요약: ${r.summary}`);
    if (r.section_summary) out.push(`- 소제목 단락(${r.section_heading || ''}${r.section_paras ? `, ${r.section_paras}항` : ''}) 요점: ${r.section_summary}`);
    if (r.tags) out.push(`- 태그: ${decodeTags(r.tags).join(', ')}`);
    if (r.people) out.push(`- 인물·장소: ${decodeTags(r.people).join(', ')}`);
    if (r.keywords) out.push(`- 주제어: ${r.keywords}`);
    if (r.para_refs) out.push(`- 관련 항: ${r.para_refs}항`);
    if (r.scriptures) out.push(`- 관련 성구: ${r.scriptures}`);
    out.push(`- 그림: ${WOL_HOST}${r.img_src}`);
    out.push(`- 문서: ${r.doc_url}`);
    out.push('');
  });
  out.push('※ 그림 파일은 색인에 없습니다. 위 그림 주소로 열어 확인하십시오. 후보는 제안만 하고, 사용자가 고른 것만 원고에 넣습니다(공통 지침 "삽화 선정").');
  return out.join('\n');
}

// ============================================================================
// 도구
// ============================================================================

export const illustrationSearchTool = {
  name: 'illustration_search',
  description:
    '주요 출판물 삽화 색인에서 주제어·연설 요점 문장·성구·태그·인물로 그림 후보를 찾습니다 — 검색어는 뜻이 가까운 그림까지 찾는 뜻 검색을 함께 씁니다(범위: 「파수대」 연구용 최근 1년 남짓, 배부용 「파수대」·「깨어라!」 2024년~, 매월 갱신). ' +
    '그림마다 출처(호·면·기사·연구 주간), 그림 설명(alt), 그림 제목, 소제목, 관련 항·성구, 그림 요약, 소제목 단락 요점, 태그, wol.jw.org 그림 주소를 돌려줍니다. ' +
    '태그(대상·상황·활동·성품·교리·그림 종류)는 정해진 목록에서만 쓰며 illustration_tag_list 로 봅니다. ' +
    '그림 파일은 저장하지 않으므로 주소로 열어 봅니다. 연설·과제의 "삽화 후보" 표를 채울 때 씁니다 — 후보 제안만 하고, 사용자가 고른 것만 원고에 넣습니다. ' +
    '색인은 서버에 미리 만들어 둔 것이라 jw.org 에 요청하지 않아 빠릅니다.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '찾을 내용 — 낱말(예: "감사 기도")이나 연설 요점 문장(예: "기도가 응답되었다고 느낀 체험") 모두 됩니다' },
      mode: {
        type: 'string',
        enum: ['auto', 'hybrid', 'semantic', 'keyword'],
        description: '검색 방식 — auto(기본: 뜻 검색, 안 되면 낱말), hybrid(뜻+낱말 혼합), semantic(뜻만), keyword(낱말만, 정확한 낱말·이름이 꼭 들어가야 할 때)',
        default: 'auto',
      },
      scripture: { type: 'string', description: '성구로 찾기 — 그 장을 인용한 항에 딸린 그림 (예: "시편 23", "요한복음 3:16")' },
      pub: { type: 'string', description: '출판물 기호로 좁히기 (예: "w" = 「파수대」)' },
      since: { type: 'string', description: '이 호 이후만 (YYYY-MM, 예: "2026-01")' },
      tags: {
        type: 'string',
        description: '태그로 거르기 — 모두 맞는 그림만 (쉼표 구분, 예: "청소년, 용기, 현대 장면"). 목록은 illustration_tag_list',
      },
      people: { type: 'string', description: '성경 인물·장소·나라로 거르기 (예: "다윗", "쿠바")' },
      limit: { type: 'number', description: '돌려줄 후보 수 (기본 8, 최대 20)', default: 8 },
      langwritten: { type: 'string', description: '언어 코드 (기본 "KO")', default: 'KO' },
    },
    required: [],
  },
};

export const illustrationTagListTool = {
  name: 'illustration_tag_list',
  description:
    '삽화 색인의 태그 목록(축별: 대상·상황·활동·성품·가르침·교리·그림 종류)과 태그마다 그림 수, 많이 나오는 인물·장소를 보여 줍니다. ' +
    'illustration_search 의 tags·people 필터에 넣을 값을 고를 때 씁니다.',
  inputSchema: { type: 'object', properties: { langwritten: { type: 'string', default: 'KO' } }, required: [] },
};

export function tagCounts(db, langwritten = 'KO') {
  const rows = db.prepare('SELECT tags, people FROM illustrations WHERE lang = ?').all(String(langwritten).toUpperCase());
  const tags = new Map();
  const people = new Map();
  for (const r of rows) {
    for (const t of decodeTags(r.tags)) tags.set(t, (tags.get(t) || 0) + 1);
    for (const p of decodeTags(r.people)) people.set(p, (people.get(p) || 0) + 1);
  }
  return { total: rows.length, tagged: rows.filter((r) => r.tags).length, tags, people };
}

export function renderTagList({ total, tagged, tags, people }) {
  const out = [`삽화 태그 목록 — 그림 ${total}개 중 ${tagged}개에 태그`, ''];
  for (const [axis, list] of Object.entries(TAG_AXES)) {
    out.push(`- ${axis}: ${list.map((t) => `${t}(${tags.get(t) || 0})`).join(', ')}`);
  }
  const top = [...people.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
  if (top.length) out.push(`- 인물·장소(많은 순): ${top.map(([p, n]) => `${p}(${n})`).join(', ')}`);
  return out.join('\n');
}

export const illustrationTools = [illustrationSearchTool, illustrationTagListTool];

export async function handleIllustrationTools(request) {
  const { name, arguments: args = {} } = request.params;
  if (name !== 'illustration_search' && name !== 'illustration_tag_list') return null;
  try {
    if (name === 'illustration_search' && !args.query && !args.scripture && !args.tags && !args.people) {
      throw new Error('query(주제어)·scripture(성구)·tags(태그)·people(인물) 중 하나는 넣어 주십시오.');
    }
    const db = openIndex();
    if (!db) throw new Error(`삽화 색인이 아직 없습니다 (${illustrationsDbPath()}). 서버에서 scripts/build-illustration-index.js 를 먼저 실행해야 합니다.`);
    try {
      if (name === 'illustration_tag_list') {
        const cols = new Set(db.prepare("SELECT name FROM pragma_table_info('illustrations')").all().map((c) => c.name));
        if (!cols.has('tags')) return { content: [{ type: 'text', text: '이 색인에는 아직 태그가 없습니다.' }] };
        return { content: [{ type: 'text', text: renderTagList(tagCounts(db, args.langwritten || 'KO')) }] };
      }
      const { smartSearchIllustrations, methodLine } = await import('./smart-search.js');
      const found = await smartSearchIllustrations(db, args);
      const total = db.prepare('SELECT COUNT(*) AS n FROM illustrations').get().n;
      const text = renderResults(found.rows, { query: args.query, scripture: args.scripture, tags: args.tags, people: args.people, total });
      return { content: [{ type: 'text', text: args.query ? `${text}\n${methodLine(found)}` : text }] };
    } finally {
      db.close();
    }
  } catch (error) {
    return { content: [{ type: 'text', text: `Error: ${error.message}` }], isError: true };
  }
}

// ============================================================================
// 로컬 LLM 출력 점검
// ============================================================================

/**
 * 한국어 요약·주제어에 한자·가나·영어 낱말이 섞였는가 — 로컬 모델(qwen)이 가끔 "항해",
 * "도덕적 bend" 처럼 섞는다(2026-12-06 품질 측정). 성경 책 약칭·JW 같은 짧은 대문자 약어는 허용.
 */
export function hasForeignScript(text) {
  // "jw.org" 는 그림 설명에 그대로 나오는 정상 표기다. 이것을 영어 섞임으로 잡아 요약을 비워 버린 일이 있다
  // (id 348·349, 재생성 시험 2026-12-06).
  const s = String(text || '').replace(/jw\.org/gi, '');
  if (/[぀-ヿ一-鿿豈-﫿]/.test(s)) return true;
  // 베트남어 등 악센트 붙은 라틴 문자 — gemma 가 "cảnh계" 처럼 섞은 적이 있다(전수 점검 2026-12-06, id 142).
  if (/[\u00c0-\u024f\u1e00-\u1eff]/.test(s)) return true;
  return /\b[a-z]{3,}\b/.test(s);
}

/**
 * 인물·장소는 그림 설명·그림 제목·기사 제목·그림이 가리키는 항에 실제로 나오는 이름만 남긴다.
 * 프롬프트로도 막지만 모델이 소제목 단락의 다른 그림 인물을 넣는 일이 있어(전수 점검 2026-12-06: 인물 오류 8건)
 * 코드로 한 번 더 거른다. 가리키는 항을 넣는 까닭: 그림 설명이 비고 제목만 있는 그림(예: id 237 "8-9항 참조",
 * 아브라함·다윗·한나)은 이름이 그 항에만 나온다.
 *
 * 주제어에는 같은 거르기를 하지 않는다 — 점검을 마친 DB에 시험해 보니 맞는 주제어(겸손·선교 봉사 등)까지
 * 17%를 지워 버렸다(2026-12-06). 주제어 섞임은 프롬프트 규칙으로만 막는다.
 */
export function groundPeople(r, people) {
  const src = [r.alt, r.caption, r.article_title, r.para_text].map((v) => String(v || '')).join('\n');
  return (people || []).map((p) => String(p || '').trim()).filter((p) => p && src.includes(p));
}
