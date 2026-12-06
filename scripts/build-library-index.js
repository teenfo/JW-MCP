#!/usr/bin/env node
/**
 * 삽화 색인 수집 — 배부용 「파수대」(wp)·「깨어라!」(g). WOL 서재 목록을 따라간다. LLM 을 쓰지 않는다.
 *
 *   node scripts/build-library-index.js [--pubs wp,g] [--years 2025,2026] [--db data/illustrations.db] [--lang KO]
 *
 * 왜 따로 있나 (2026-12-06 실측)
 *   배부용 호는 날짜별 집회 페이지에 나오지 않아 build-illustration-index.js 의 방식으로 찾을 수 없다.
 *   대신 서재 목록이 같은 틀로 이어진다:
 *     /wol/library/{rs}/{lib}/all-publications/watchtower → "파수대" /wol/lv/…/0/20401
 *       → "파수대—2026" → "배부용" → "제1호 …" → 기사 /wol/d/…
 *     "깨어라!" /wol/lv/…/0/35521 → "깨어라!—2026" → "제1호 …" → 기사
 *   lv 번호는 해마다 늘어나니 하드코딩하지 않고 링크 글자로 찾는다.
 *   2026년 현재 둘 다 1년에 1호. 번호 항·"(3항 참조)"가 없고 그림 제목도 드물다(그림 설명 alt 는 다 있다).
 *
 * 이미 받은 문서(sources)는 건너뛴다 — 매월 다시 돌려도 새 호만 받는다.
 * 모든 요청은 safeFetch(허용 호스트 jw.org·jw-cdn.org)를 거친다. 요청 사이 0.7초 쉰다.
 */

import * as cheerio from 'cheerio';
import { safeFetch } from '../src/tools/safe-fetch.js';
import { resolveLocale } from '../src/tools/wol-locales.js';
import { wolBase, docUrl, clean } from '../src/tools/wol-document.js';
import { parseFigures, openIndex, illustrationsDbPath } from '../src/tools/illustration-index.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const thisYear = new Date().getUTCFullYear();
const PUBS = String(args.pubs || 'wp,g').split(',').map((s) => s.trim()).filter(Boolean);
const YEARS = String(args.years || `${thisYear - 1},${thisYear}`).split(',').map((s) => parseInt(s, 10)).filter(Boolean);
const DB_PATH = args.db || illustrationsDbPath();
const lang = resolveLocale(args.lang || 'KO');
const DELAY_MS = 700;

/** 기호 → 서재에서 찾을 이름·배부용 단계 */
const PUB_DEFS = {
  wp: { root: '파수대', edition: '배부용', label: (y, n) => `「파수대」(배부용) ${y}년 제${n}호` },
  g: { root: '깨어라!', edition: null, label: (y, n) => `「깨어라!」 ${y}년 제${n}호` },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let requests = 0;
const origin = new URL(wolBase(lang)).origin;

async function load(url) {
  await sleep(DELAY_MS);
  requests++;
  const res = await safeFetch(url.startsWith('http') ? url : origin + url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.text();
}

/** 서재 목록 페이지 → [{ text, href }] (ul.directory 의 링크) */
async function dirLinks(url) {
  const html = await load(url);
  if (!html) return [];
  const $ = cheerio.load(html);
  return $('ul.directory a[href]')
    .map((_, a) => ({ text: clean($(a).text()), href: $(a).attr('href') }))
    .get();
}

const find = (links, pred) => links.find((l) => pred(l.text));

async function main() {
  const t0 = Date.now();
  const db = openIndex(DB_PATH, { readonly: false });
  const known = new Set(db.prepare('SELECT docid FROM sources WHERE lang = ?').all(lang.code).map((r) => r.docid));
  const insert = db.prepare(`INSERT OR IGNORE INTO illustrations
    (img_src, img_small_src, lang, pub_symbol, pub_label, issue, docid, doc_url, article_title, study_week, page,
     heading, in_box, alt, caption, para_refs, para_text, section_heading, section_paras, section_text,
     scriptures, scripture_keys, width, height)
    VALUES (@img_src, @img_small_src, @lang, @pub_symbol, @pub_label, @issue, @docid, @doc_url, @article_title, NULL, @page,
     @heading, @in_box, @alt, @caption, @para_refs, @para_text, @section_heading, @section_paras, @section_text,
     @scriptures, @scripture_keys, @width, @height)`);
  const insertSource = db.prepare(`INSERT OR REPLACE INTO sources (docid, lang, pub_symbol, pub_label, issue, title, figures)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  const top = await dirLinks(`${wolBase(lang)}/library/${lang.rsconf}/${lang.lib}/all-publications`);
  let docs = 0;
  let figs = 0;
  for (const sym of PUBS) {
    const def = PUB_DEFS[sym];
    if (!def) {
      console.error(`모르는 기호: ${sym} (지원: ${Object.keys(PUB_DEFS).join(', ')})`);
      continue;
    }
    const root = find(top, (t) => t === def.root);
    if (!root) {
      console.error(`서재에서 "${def.root}" 을 찾지 못했습니다`);
      continue;
    }
    const years = await dirLinks(root.href);
    for (const y of YEARS) {
      const yl = find(years, (t) => t.endsWith(`—${y}`) || t.endsWith(`-${y}`));
      if (!yl) {
        console.log(`  ${def.root} ${y}: 아직 없음`);
        continue;
      }
      let issuesUrl = yl.href;
      if (def.edition) {
        const ed = find(await dirLinks(yl.href), (t) => t === def.edition);
        if (!ed) {
          console.log(`  ${def.root} ${y}: ${def.edition} 없음`);
          continue;
        }
        issuesUrl = ed.href;
      }
      for (const iss of await dirLinks(issuesUrl)) {
        const no = parseInt((iss.text.match(/제\s*(\d+)\s*호/) || [])[1], 10) || 1;
        const issue = `${y}-${String(no).padStart(2, '0')}`; // 호 번호를 월 자리에 — since 필터용
        const label = def.label(y, no);
        const articles = (await dirLinks(iss.href)).filter((l) => /\/wol\/d\//.test(l.href));
        for (const a of articles) {
          const id = parseInt((a.href.match(/\/(\d+)(?:[?#].*)?$/) || [])[1], 10);
          if (id && known.has(id)) continue;
          try {
            const html = await load(a.href);
            if (!html) continue;
            const parsed = parseFigures(html, { langCode: lang.code });
            if (!parsed.docid) continue;
            const pubSymbol = (parsed.symbol || sym).replace(/\d+$/, '');
            db.transaction(() => {
              for (const f of parsed.figures) {
                insert.run({
                  ...f,
                  lang: lang.code,
                  pub_symbol: pubSymbol,
                  pub_label: label,
                  issue,
                  docid: parsed.docid,
                  doc_url: docUrl(lang, parsed.docid),
                  article_title: parsed.title || a.text,
                });
              }
              insertSource.run(parsed.docid, lang.code, pubSymbol, label, issue, parsed.title || a.text, parsed.figures.length);
            })();
            known.add(parsed.docid);
            docs++;
            figs += parsed.figures.length;
            if (parsed.figures.length) console.log(`  ${label} ${parsed.docid} 「${parsed.title}」 그림 ${parsed.figures.length}`);
          } catch (err) {
            console.error(`  ${a.href}: ${err.message}`);
          }
        }
      }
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
