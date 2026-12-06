#!/usr/bin/env node
/**
 * 「색인」 주제 목록 수집 — 주제 이름 → 색인 문서 번호. publication_index 도구가 쓴다. LLM 을 쓰지 않는다.
 *
 *   node scripts/build-pub-index.js [--out data/pub-index-subjects.json]
 *
 * 흐름 (2026-12-06 실측)
 *   /wol/library/{rs}/{lib}/all-publications → "색인" → "출판물 색인" → "색인 1986-YYYY"(가장 최근)
 *   → "제목 색인" → "#", "가" … "하" 15쪽 → 각 쪽의 주제 링크 /wol/d/…/{번호}
 *   lv 번호는 색인이 갱신되면 바뀔 수 있으니 링크 글자로 찾는다. 요청은 20번 남짓.
 *
 * 주제 문서 본문은 받지 않는다 — 도구가 호출 때 받으므로 색인이 갱신돼도 늘 최신이다.
 * 목록이 지난번과 같으면 파일을 다시 쓰지 않는다(보고에 "변화 없음").
 */

import * as cheerio from 'cheerio';
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { safeFetch } from '../src/tools/safe-fetch.js';
import { resolveLocale } from '../src/tools/wol-locales.js';
import { wolBase, clean } from '../src/tools/wol-document.js';
import { subjectsPath } from '../src/tools/pub-index.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const OUT = args.out || subjectsPath();
const lang = resolveLocale('KO');
const origin = new URL(wolBase(lang)).origin;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let requests = 0;

async function dirLinks(url) {
  await sleep(700);
  requests++;
  const res = await safeFetch(url.startsWith('http') ? url : origin + url);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  const $ = cheerio.load(await res.text());
  return $('ul.directory a[href]')
    .map((_, a) => ({ text: clean($(a).text()), href: $(a).attr('href') }))
    .get();
}

function pick(links, pred, what) {
  const l = links.find((x) => pred(x.text));
  if (!l) throw new Error(`"${what}" 링크를 찾지 못했습니다 (${links.map((x) => x.text).join(', ')})`);
  return l;
}

async function main() {
  const t0 = Date.now();
  const top = await dirLinks(`${wolBase(lang)}/library/${lang.rsconf}/${lang.lib}/all-publications`);
  const idx = pick(top, (t) => t === '색인', '색인');
  const pubIdx = pick(await dirLinks(idx.href), (t) => t === '출판물 색인', '출판물 색인');
  // "색인 1986-2026" 처럼 끝 연도가 가장 큰 것
  const editions = (await dirLinks(pubIdx.href))
    .map((l) => ({ ...l, to: parseInt((l.text.match(/(\d{4})\s*$/) || [])[1], 10) || 0 }))
    .sort((a, b) => b.to - a.to);
  const edition = editions[0];
  if (!edition?.to) throw new Error('색인 판을 찾지 못했습니다');
  const subjIdx = pick(await dirLinks(edition.href), (t) => t === '제목 색인', '제목 색인');
  const letters = await dirLinks(subjIdx.href);

  const subjects = [];
  for (const l of letters) {
    const items = await dirLinks(l.href);
    for (const it of items) {
      const m = String(it.href).match(/\/wol\/d\/[^/]+\/[^/]+\/(\d+)/);
      if (m) subjects.push({ name: it.text, docid: parseInt(m[1], 10), letter: l.text });
    }
    console.log(`  ${l.text}: ${items.length}`);
  }
  if (subjects.length < 1000) throw new Error(`주제가 너무 적습니다(${subjects.length}) — 구조가 바뀌었을 수 있습니다. 파일을 바꾸지 않습니다.`);

  const data = { edition: edition.text, subjects };
  const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;
  const same = prev && prev.edition === data.edition && JSON.stringify(prev.subjects) === JSON.stringify(subjects);
  if (same) {
    console.log(`\n완료: ${data.edition} 주제 ${subjects.length}개 — 변화 없음, 요청 ${requests}회, ${Math.round((Date.now() - t0) / 1000)}초`);
    return;
  }
  mkdirSync(path.dirname(OUT), { recursive: true });
  const tmp = `${OUT}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...data, fetched_at: new Date().toISOString() }));
  renameSync(tmp, OUT);
  const added = prev ? subjects.length - prev.subjects.length : subjects.length;
  console.log(
    `\n완료: ${data.edition} 주제 ${subjects.length}개 (${prev ? `${prev.edition} 대비 ${added >= 0 ? '+' : ''}${added}` : '새로 만듦'}), 요청 ${requests}회, ${Math.round((Date.now() - t0) / 1000)}초`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
