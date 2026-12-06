#!/usr/bin/env node
/**
 * 삽화 색인 수집 — 「파수대」 연구용 호들의 그림 정보를 SQLite 에 넣는다. LLM 을 쓰지 않는다.
 *
 *   node scripts/build-illustration-index.js [--from 2025-12-01] [--to 2027-02-28] [--db data/illustrations.db] [--lang KO]
 *
 * 흐름 (2026-12-06 실측)
 *   1. 날짜별 집회 페이지 `/wol/dt/{rs}/{lib}/{y}/{m}/{d}` 를 한 주 간격으로 연다.
 *      `.todayItem.pub-w` 의 docId 가 그 주 「파수대」 호의 **차례** 문서다(docClass-68).
 *   2. 차례 문서의 `/wol/tc/{rs}/{lib}/{차례}/{i}` 링크를 따라가 각 기사를 받는다.
 *      기사 docid 는 차례 번호에서 산술로 나오지 않는다(2026607 차례 → 2번 기사 2026602) —
 *      반드시 링크를 따라간다.
 *   3. parseFigures 로 그림을 뽑아 넣는다. 이미 받은 문서(sources)는 건너뛴다 — 다시 돌려도
 *      새 호만 받는다(매월 예약 실행용).
 *   4. 그림마다 그림이 속한 소제목 단락 전문(section_text)도 넣는다 — LLM 단락 요약의 입력.
 *      이미 색인한 문서에 채울 때는 --refresh-sections 1.
 *
 * 모든 요청은 safeFetch(허용 호스트 jw.org·jw-cdn.org)를 거친다. 요청 사이 0.7초 쉰다.
 */

import * as cheerio from 'cheerio';
import { safeFetch } from '../src/tools/safe-fetch.js';
import { resolveLocale } from '../src/tools/wol-locales.js';
import { docUrl, wolBase, clean } from '../src/tools/wol-document.js';
import { parseFigures, openIndex, illustrationsDbPath } from '../src/tools/illustration-index.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const today = new Date();
const iso = (d) => d.toISOString().slice(0, 10);
const FROM = new Date(args.from || iso(new Date(today.getTime() - 365 * 864e5)));
const TO = new Date(args.to || iso(new Date(today.getTime() + 90 * 864e5)));
const DB_PATH = args.db || illustrationsDbPath();
const lang = resolveLocale(args.lang || 'KO');
const DELAY_MS = 700;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let requests = 0;

async function load(url) {
  await sleep(DELAY_MS);
  requests++;
  const res = await safeFetch(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.text();
}

/** 날짜 페이지 → 「파수대」 차례 docid (없으면 null) */
async function tocForDate(d) {
  const html = await load(`${wolBase(lang)}/dt/${lang.rsconf}/${lang.lib}/${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`);
  if (!html) return null;
  const $ = cheerio.load(html);
  const cls = $('.todayItem.pub-w').first().attr('class') || '';
  const m = cls.match(/\bdocId-(\d+)\b/);
  return m ? parseInt(m[1], 10) : null;
}

/** 차례 → [{ i, title, week }] */
async function tocEntries(tocId) {
  const html = await load(docUrl(lang, tocId));
  if (!html) return [];
  const $ = cheerio.load(html);
  const out = [];
  let week = null;
  $('article .groupTOC').find('h3, p').each((_, el) => {
    const $el = $(el);
    if ($el.is('h3')) {
      week = clean($el.text()).replace(/\s*주에 연구할 기사$/, '') || null;
      return;
    }
    const a = $el.find('a[href*="/wol/tc/"]').first();
    const m = (a.attr('href') || '').match(/\/wol\/tc\/[^/]+\/[^/]+\/(\d+)\/(\d+)/);
    if (!m) return;
    out.push({ i: parseInt(m[2], 10), title: clean(a.text()), week: $el.is('.se') ? week : null });
    if (!$el.is('.se')) week = null;
  });
  return out;
}

/** 연구 주간 "2026년 12월 7-13일" → 호 "2026-10" (연구는 호 발행 2개월 뒤) */
function issueFromWeek(week) {
  const m = String(week || '').match(/(\d{4})년\s*(\d{1,2})월/);
  if (!m) return null;
  const d = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1 - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * --refresh-sections 1: 이미 색인한 문서를 다시 받아 소제목 단락(section_*) 열만 채운다.
 * 다른 열·LLM 요약은 건드리지 않는다. 단락 글이 바뀐 그림은 section_summary 를 비워 다시 요약되게 한다.
 */
async function refreshSections() {
  const t0 = Date.now();
  const db = openIndex(DB_PATH, { readonly: false });
  const docs = db.prepare('SELECT DISTINCT docid, doc_url FROM illustrations WHERE lang = ? ORDER BY docid').all(lang.code);
  const upd = db.prepare(`UPDATE illustrations SET section_heading = @section_heading, section_paras = @section_paras,
      section_text = @section_text,
      section_summary = CASE WHEN section_text IS @section_text THEN section_summary ELSE NULL END
    WHERE docid = @docid AND img_src = @img_src AND lang = @lang`);
  let n = 0;
  for (const d of docs) {
    try {
      const html = await load(d.doc_url);
      if (!html) {
        console.error(`  ${d.docid}: 404`);
        continue;
      }
      const parsed = parseFigures(html, { langCode: lang.code });
      const tx = db.transaction(() => {
        for (const f of parsed.figures) n += upd.run({ ...f, docid: d.docid, lang: lang.code }).changes;
      });
      tx();
      console.log(`  ${d.docid} 「${parsed.title}」 그림 ${parsed.figures.length}`);
    } catch (err) {
      console.error(`  ${d.docid}: ${err.message}`);
    }
  }
  const filled = db.prepare('SELECT COUNT(*) AS n FROM illustrations WHERE section_text IS NOT NULL').get().n;
  db.close();
  console.log(`\n완료: 문서 ${docs.length}개, 갱신 ${n}행, 단락 채움 ${filled}행, 요청 ${requests}회, ${Math.round((Date.now() - t0) / 1000)}초`);
}

async function main() {
  if (args['refresh-sections']) return refreshSections();
  const t0 = Date.now();
  const db = openIndex(DB_PATH, { readonly: false });
  // 문서 번호는 언어판끼리 같으므로 받은 목록은 언어별로 본다.
  const known = new Set(db.prepare('SELECT docid FROM sources WHERE lang = ?').all(lang.code).map((r) => r.docid));
  const knownToc = new Set(db.prepare("SELECT docid FROM sources WHERE title = '#toc' AND lang = ?").all(lang.code).map((r) => r.docid));

  // 1. 주마다 차례 docid
  const tocs = new Set();
  for (let d = new Date(FROM); d <= TO; d = new Date(d.getTime() + 7 * 864e5)) {
    try {
      const id = await tocForDate(d);
      if (id) tocs.add(id);
    } catch (e) {
      console.error(`날짜 ${iso(d)}: ${e.message}`);
    }
  }
  console.log(`차례 ${tocs.size}개: ${[...tocs].join(', ')}`);

  const insert = db.prepare(`INSERT OR IGNORE INTO illustrations
    (img_src, img_small_src, lang, pub_symbol, pub_label, issue, docid, doc_url, article_title, study_week, page,
     heading, in_box, alt, caption, para_refs, para_text, section_heading, section_paras, section_text,
     scriptures, scripture_keys, width, height)
    VALUES (@img_src, @img_small_src, @lang, @pub_symbol, @pub_label, @issue, @docid, @doc_url, @article_title, @study_week, @page,
     @heading, @in_box, @alt, @caption, @para_refs, @para_text, @section_heading, @section_paras, @section_text,
     @scriptures, @scripture_keys, @width, @height)`);
  const insertSourceStmt = db.prepare(`INSERT OR REPLACE INTO sources (docid, lang, pub_symbol, pub_label, issue, title, figures)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const insertSource = { run: (docid, ...rest) => insertSourceStmt.run(docid, lang.code, ...rest) };

  let docs = 0;
  let figs = 0;
  for (const tocId of [...tocs].sort()) {
    if (knownToc.has(tocId)) continue;
    const entries = await tocEntries(tocId);
    const issue = issueFromWeek(entries.find((e) => e.week)?.week);
    const pubLabel = issue ? `「파수대」(연구용) ${issue.slice(0, 4)}년 ${parseInt(issue.slice(5), 10)}월호` : '「파수대」(연구용)';
    let complete = entries.length > 0;

    for (const e of entries) {
      const url = `${wolBase(lang)}/tc/${lang.rsconf}/${lang.lib}/${tocId}/${e.i}`;
      try {
        const html = await load(url);
        // 아직 공개 전(404)이거나 문서 번호를 못 읽었으면 그 호를 "완료"로 적지 않는다 — 다음 실행 때 다시 본다.
        if (!html) {
          complete = false;
          continue;
        }
        const parsed = parseFigures(html, { langCode: lang.code });
        if (!parsed.docid) {
          complete = false;
          continue;
        }
        if (known.has(parsed.docid)) continue;
        const tx = db.transaction(() => {
          for (const f of parsed.figures) {
            insert.run({
              ...f,
              lang: lang.code,
              pub_symbol: parsed.symbol || 'w',
              pub_label: pubLabel,
              issue,
              docid: parsed.docid,
              doc_url: docUrl(lang, parsed.docid),
              article_title: parsed.title || e.title,
              study_week: e.week,
            });
          }
          insertSource.run(parsed.docid, parsed.symbol || 'w', pubLabel, issue, parsed.title || e.title, parsed.figures.length);
        });
        tx();
        known.add(parsed.docid);
        docs++;
        figs += parsed.figures.length;
        console.log(`  ${pubLabel} ${parsed.docid} 「${parsed.title}」 그림 ${parsed.figures.length}`);
      } catch (err) {
        complete = false;
        console.error(`  ${url}: ${err.message}`);
      }
    }
    if (complete) insertSource.run(tocId, 'w', pubLabel, issue, '#toc', 0);
  }

  const total = db.prepare('SELECT COUNT(*) AS n FROM illustrations').get().n;
  db.close();
  console.log(`\n완료: 새 문서 ${docs}개, 새 그림 ${figs}개, 색인 전체 ${total}개, 요청 ${requests}회, ${Math.round((Date.now() - t0) / 1000)}초`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
