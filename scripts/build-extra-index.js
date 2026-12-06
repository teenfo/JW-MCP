#!/usr/bin/env node
/**
 * 삽화 색인 수집 — 서적(「훈」 lfb 등)과 「생활과 봉사 집회 교재」(mwb). LLM 을 쓰지 않는다.
 *
 *   node scripts/build-extra-index.js --pub lfb [--db …]
 *   node scripts/build-extra-index.js --pub mwb [--from 2021-01-04] [--to 2027-02-28] [--db …]
 *
 * 왜 따로 있나 (2026-12-06 실측)
 *   - 서적: 날짜 페이지·서재 호 목록이 없다. 목차(getPublicationToc)의 문서 링크와 그룹을 따라간다.
 *     「훈」 1과 1102016011 은 그림 1개(alt "에덴동산"), 그림 제목·항 번호 없음. 단락 전문은 과 전체.
 *   - 집회 교재: 날짜 페이지의 todayItem 클래스가 "pub-mwb25" 처럼 연도가 붙어 `.pub-mwb` 로는 안 잡힌다
 *     → [class*="pub-mwb"]. docId 가 그 주 교재 문서 자체다(차례를 거치지 않는다, docClass-106).
 *     2025년 3월 10-16일 202025082: 그림 2개, 소제목 "1. “네 마음을 잘 지켜라”".
 *   parseFigures 는 WOL 공통 틀이라 그대로 쓴다.
 *
 * 이미 받은 문서(sources)는 건너뛴다. 모든 요청은 safeFetch 를 거치고 요청 사이 0.7초 쉰다.
 */

import * as cheerio from 'cheerio';
import { safeFetch } from '../src/tools/safe-fetch.js';
import { resolveLocale } from '../src/tools/wol-locales.js';
import { docUrl, wolBase, getPublicationToc } from '../src/tools/wol-document.js';
import { parseFigures, openIndex, illustrationsDbPath } from '../src/tools/illustration-index.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const PUB = String(args.pub || '');
const DB_PATH = args.db || illustrationsDbPath();
const lang = resolveLocale(args.lang || 'KO');
const DELAY_MS = 700;
const iso = (d) => d.toISOString().slice(0, 10);
const today = new Date();
const FROM = new Date(args.from || iso(new Date(today.getTime() - 90 * 864e5)));
const TO = new Date(args.to || iso(new Date(today.getTime() + 90 * 864e5)));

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

/** 서적 목차 → 문서 [{docid,title}] (그룹이 있으면 차례로 연다) */
async function bookDocs(symbol) {
  const first = await getPublicationToc({ symbol, langwritten: lang.code });
  requests++;
  const docs = [...first.documents];
  for (const g of first.groups) {
    if (String(g.group) === '0') continue;
    await sleep(DELAY_MS);
    requests++;
    docs.push(...(await getPublicationToc({ symbol, group: g.group, langwritten: lang.code })).documents);
  }
  const seen = new Set();
  return { title: first.page_title, docs: docs.filter((d) => !seen.has(d.docid) && seen.add(d.docid)) };
}

/** 날짜 페이지 → 그 주 집회 교재 docid */
async function mwbForDate(d) {
  const html = await load(`${wolBase(lang)}/dt/${lang.rsconf}/${lang.lib}/${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`);
  if (!html) return null;
  const $ = cheerio.load(html);
  const m = ($('.todayItem[class*="pub-mwb"]').first().attr('class') || '').match(/\bdocId-(\d+)\b/);
  return m ? { docid: parseInt(m[1], 10), year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 } : null;
}

async function main() {
  if (!PUB) throw new Error('--pub 을 지정하십시오 (예: lfb, mwb)');
  const t0 = Date.now();
  const db = openIndex(DB_PATH, { readonly: false });
  const known = new Set(db.prepare('SELECT docid FROM sources WHERE lang = ?').all(lang.code).map((r) => r.docid));
  const insert = db.prepare(`INSERT OR IGNORE INTO illustrations
    (img_src, img_small_src, lang, pub_symbol, pub_label, issue, docid, doc_url, article_title, study_week, page,
     heading, in_box, alt, caption, para_refs, para_text, section_heading, section_paras, section_text,
     scriptures, scripture_keys, width, height)
    VALUES (@img_src, @img_small_src, @lang, @pub_symbol, @pub_label, @issue, @docid, @doc_url, @article_title, @study_week, @page,
     @heading, @in_box, @alt, @caption, @para_refs, @para_text, @section_heading, @section_paras, @section_text,
     @scriptures, @scripture_keys, @width, @height)`);
  const insertSource = db.prepare(`INSERT OR REPLACE INTO sources (docid, lang, pub_symbol, pub_label, issue, title, figures)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  // 받을 문서 목록: [{ docid, label, issue, week }]
  const targets = [];
  if (PUB === 'mwb') {
    const seen = new Set();
    for (let d = new Date(FROM); d <= TO; d = new Date(d.getTime() + 7 * 864e5)) {
      try {
        const w = await mwbForDate(d);
        if (!w || seen.has(w.docid)) continue;
        seen.add(w.docid);
        const issue = `${w.year}-${String(w.month).padStart(2, '0')}`;
        targets.push({ docid: w.docid, label: `「생활과 봉사 집회 교재」 ${w.year}년`, issue, week: true });
      } catch (e) {
        console.error(`날짜 ${iso(d)}: ${e.message}`);
      }
    }
  } else {
    const book = await bookDocs(PUB);
    for (const d of book.docs) targets.push({ docid: d.docid, label: `「${book.title}」`, issue: null, week: false });
  }
  console.log(`${PUB}: 문서 ${targets.length}개 (이미 받은 것 ${targets.filter((t) => known.has(t.docid)).length})`);

  let docs = 0;
  let figs = 0;
  for (const t of targets) {
    if (known.has(t.docid)) continue;
    try {
      const html = await load(docUrl(lang, t.docid));
      if (!html) continue;
      const parsed = parseFigures(html, { langCode: lang.code });
      if (!parsed.docid) continue;
      const sym = String(parsed.symbol || PUB).replace(/\d+$/, '');
      // 집회 교재는 문서 제목이 "3월 10-16일" 이라 연도를 붙여 출처를 읽기 쉽게 한다.
      const label = t.week ? `${t.label} ${parsed.title}` : t.label;
      db.transaction(() => {
        for (const f of parsed.figures) {
          insert.run({
            ...f,
            lang: lang.code,
            pub_symbol: sym,
            pub_label: label,
            issue: t.issue,
            docid: parsed.docid,
            doc_url: docUrl(lang, parsed.docid),
            article_title: parsed.title,
            study_week: t.week ? parsed.title : null,
          });
        }
        insertSource.run(parsed.docid, lang.code, sym, label, t.issue, parsed.title, parsed.figures.length);
      })();
      known.add(parsed.docid);
      docs++;
      figs += parsed.figures.length;
      console.log(`  ${label} ${parsed.docid} 「${parsed.title}」 그림 ${parsed.figures.length}`);
    } catch (err) {
      console.error(`  ${t.docid}: ${err.message}`);
    }
  }
  const total = db.prepare('SELECT COUNT(*) AS n FROM illustrations').get().n;
  db.close();
  console.log(`\n완료: 새 문서 ${docs}개, 새 그림 ${figs}개, 색인 전체 ${total}개, 요청 ${requests}회, ${Math.round((Date.now() - t0) / 1000)}초`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
