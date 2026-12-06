#!/usr/bin/env node
/**
 * 동영상 자막 색인 수집 — jw.org 동영상 정보와 자막(WebVTT)을 SQLite 에 넣는다. LLM 을 쓰지 않는다.
 *
 *   node scripts/build-video-index.js [--since 2023-12-01] [--to 2027-02-28] [--sources monthly,lff,mwb] [--db data/videos.db]
 *   --sources 에 쓸 수 있는 이름: CATEGORY 의 키(monthly·lff·talks·morning·convention·interviews·teen·family·bjf·
 *   biblebooks·bibledrama) 와 mwb. 기본은 전부.
 *
 * 출처 (2026-12-06 실측)
 *   monthly  미디에이터 분류 StudioMonthlyPrograms (월간 JW 방송) — since 이후 게시분
 *   lff      미디에이터 분류 SeriesLFFVideos (「행복한 삶을 영원히 누리십시오!」 동영상) — 전부
 *   mwb      날짜별 집회 페이지 `/wol/dt/…` 의 `.todayItem` 중 pub-mwb 문서(그 주 집회 교재)를 열어
 *            `a[href*="lank="]` 동영상 링크를 모은다 — since ~ to, 한 주 간격
 *
 * 동영상 정보·자막은 `b.jw-cdn.org/apis/mediator` 에서, 집회 교재는 wol.jw.org 에서 받는다.
 * 모든 요청은 safeFetch(jw.org·jw-cdn.org) 를 거친다. 이미 받은 동영상은 건너뛴다(매월 재실행용).
 */

import * as cheerio from 'cheerio';
import { safeFetch } from '../src/tools/safe-fetch.js';
import { resolveLocale } from '../src/tools/wol-locales.js';
import { docUrl, wolBase, clean } from '../src/tools/wol-document.js';
import { openVideoIndex, videosDbPath, parseVtt, chunkCues } from '../src/tools/video-index.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const iso = (d) => d.toISOString().slice(0, 10);
const now = new Date();
const SINCE = args.since || iso(new Date(now.getTime() - 3 * 365 * 864e5));
const TO = args.to || iso(new Date(now.getTime() + 60 * 864e5));
const SOURCES = (args.sources || 'monthly,lff,mwb,talks,morning,convention,interviews,teen,family,bjf,biblebooks,bibledrama').split(',');
const DB_PATH = args.db || videosDbPath();
const lang = resolveLocale(args.lang || 'KO');
const MEDIATOR = 'https://b.jw-cdn.org/apis/mediator/v1';
const DELAY_MS = 500;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let requests = 0;
async function get(url, kind = 'text') {
  await sleep(DELAY_MS);
  requests++;
  const res = await safeFetch(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return kind === 'json' ? res.json() : res.text();
}

// 출처 이름 → 미디에이터 분류 키들. 분류 나무는 VideoOnDemand 아래를 실측(2026-12-06)해 골랐다.
// 화면 해설(…AD)·노래 분류는 같은 동영상의 다른 판이거나 자막 내용이 가사뿐이라 뺐다.
const CATEGORY = {
  monthly: { keys: ['StudioMonthlyPrograms'], label: '월간 JW 방송' },
  lff: { keys: ['SeriesLFFVideos'], label: '「행복한 삶」 책 동영상' },
  talks: { keys: ['StudioTalks'], label: 'JW 방송 연설' },
  morning: { keys: ['VODPgmEvtMorningWorship'], label: '아침 숭배' },
  convention: { keys: ['2026Convention', '2025Convention'], label: '지역 대회' },
  interviews: {
    keys: ['VODIntExpTransformations', 'VODIntExpBlessings', 'VODIntExpEndurance', 'VODIntExpYouth', 'VODIntExpArchives', 'OriginsLife'],
    label: '인터뷰와 경험담',
  },
  teen: { keys: ['TeenSpiritualGrowth', 'TeenSocialLife', 'TeenGoals', 'TeenWhatPeersSay', 'TeenMovies'], label: '청소년' },
  family: { keys: ['FamilyChallenges', 'FamilyDatingMarriage', 'FamilyWorship', 'FamilyMovies'], label: '가족' },
  bjf: { keys: ['SeriesBJFLessons'], label: '여호와의 친구가 되세요' },
  biblebooks: { keys: ['SeriesBibleBooks'], label: '성경 책 소개' },
  bibledrama: { keys: ['VODMoviesBibleTimes', 'DramasGoodNews'], label: '성경 드라마' },
};

/** 분류 → 동영상 목록 */
async function categoryMedia(key) {
  const j = await get(`${MEDIATOR}/categories/${lang.code}/${key}?detailed=1&clientType=www`, 'json');
  return j?.category?.media || [];
}

/** 동영상 키 하나 → 미디어 정보 */
async function mediaItem(lank) {
  const j = await get(`${MEDIATOR}/media-items/${lang.code}/${encodeURIComponent(lank)}?clientType=www`, 'json');
  return j?.media?.[0] || null;
}

/** 집회 교재 주간 문서 → [{ lank, week }] */
async function workbookVideos() {
  const out = new Map();
  const seenDocs = new Set();
  for (let d = new Date(SINCE); d <= new Date(TO); d = new Date(d.getTime() + 7 * 864e5)) {
    try {
      const html = await get(`${wolBase(lang)}/dt/${lang.rsconf}/${lang.lib}/${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`);
      if (!html) continue;
      const $ = cheerio.load(html);
      const item = $('.todayItem').filter((_, el) => /\bpub-mwb\d*\b/.test($(el).attr('class') || '')).first();
      const m = (item.attr('class') || '').match(/\bdocId-(\d+)\b/);
      if (!m || seenDocs.has(m[1])) continue;
      seenDocs.add(m[1]);
      const doc = await get(docUrl(lang, m[1]));
      if (!doc) continue;
      const $d = cheerio.load(doc);
      const week = clean($d('article h1').first().text()) || iso(d);
      $d('article a[href*="lank="]').each((_, a) => {
        const lank = new URL($d(a).attr('href'), 'https://www.jw.org').searchParams.get('lank');
        if (lank && !out.has(lank)) out.set(lank, { lank, week, docid: parseInt(m[1], 10) });
      });
    } catch (e) {
      console.error(`집회 교재 ${iso(d)}: ${e.message}`);
    }
  }
  return [...out.values()];
}

function subtitlesUrl(media) {
  return (media.files || []).map((f) => f.subtitles?.url).find(Boolean) || null;
}

async function main() {
  const t0 = Date.now();
  const db = openVideoIndex(DB_PATH, { readonly: false });
  const have = new Set(db.prepare('SELECT lank FROM videos WHERE lang = ?').all(lang.code).map((r) => r.lank));

  // 수집 대상: { lank, media?, source, source_label, ref? }
  const targets = [];
  for (const s of SOURCES) {
    if (CATEGORY[s]) {
      for (const key of CATEGORY[s].keys) {
        for (const m of await categoryMedia(key)) {
          if (s === 'monthly' && String(m.firstPublished).slice(0, 10) < SINCE) continue;
          targets.push({ lank: m.languageAgnosticNaturalKey, media: m, source: s, source_label: CATEGORY[s].label });
        }
      }
    } else if (s === 'mwb') {
      for (const v of await workbookVideos()) targets.push({ ...v, source: 'mwb', source_label: '집회 교재 동영상', ref: `집회 교재 ${v.week}` });
    }
  }
  // 같은 동영상이 여러 분류에 들어 있다(예: 인터뷰가 청소년에도). 먼저 나온 출처 하나만 남긴다.
  {
    const seen = new Set();
    const keep = [];
    for (const t of targets) {
      if (!t.ref && seen.has(t.lank)) continue;
      if (!t.ref) seen.add(t.lank);
      keep.push(t);
    }
    targets.splice(0, targets.length, ...keep);
  }
  console.log(`대상 ${targets.length}개 (이미 있음 ${targets.filter((t) => have.has(t.lank)).length})`);

  const insVideo = db.prepare(`INSERT INTO videos (lank, lang, natural_key, title, source, source_label, category, first_published, duration, subtitles_url, url, segments)
    VALUES (@lank, @lang, @natural_key, @title, @source, @source_label, @category, @first_published, @duration, @subtitles_url, @url, @segments)`);
  const insSeg = db.prepare('INSERT INTO video_segments (video_id, seq, start_sec, end_sec, text) VALUES (?, ?, ?, ?, ?)');
  const insRef = db.prepare('INSERT OR IGNORE INTO video_refs (lank, ref, docid) VALUES (?, ?, ?)');

  let added = 0;
  let segs = 0;
  let noSubs = 0;
  for (const t of targets) {
    if (t.ref) insRef.run(t.lank, t.ref, t.docid || null);
    if (have.has(t.lank)) continue;
    try {
      const m = t.media || (await mediaItem(t.lank));
      if (!m || m.type !== 'video') continue;
      const lank = m.languageAgnosticNaturalKey || t.lank;
      if (have.has(lank)) continue;
      const sub = subtitlesUrl(m);
      const vtt = sub ? await get(sub) : null;
      let chunks = vtt ? chunkCues(parseVtt(vtt)) : [];
      if (!chunks.length) {
        noSubs++;
        chunks = [{ seq: 0, start_sec: 0, end_sec: Math.round(m.duration || 0), text: clean(`${m.title} ${m.description || ''}`) }];
      }
      db.transaction(() => {
        const { lastInsertRowid } = insVideo.run({
          lank,
          lang: lang.code,
          natural_key: m.naturalKey || null,
          title: clean(m.title),
          source: t.source,
          source_label: t.source_label,
          category: m.primaryCategory || null,
          first_published: String(m.firstPublished || '').slice(0, 10) || null,
          duration: Math.round(m.duration || 0) || null,
          subtitles_url: sub,
          url: `https://www.jw.org/finder?wtlocale=${lang.code}&lank=${encodeURIComponent(lank)}`,
          segments: chunks.length,
        });
        for (const c of chunks) insSeg.run(lastInsertRowid, c.seq, c.start_sec, c.end_sec, c.text);
        if (t.ref && lank !== t.lank) insRef.run(lank, t.ref, t.docid || null);
      })();
      have.add(lank);
      added++;
      segs += chunks.length;
      console.log(`  [${t.source}] ${clean(m.title)} — 구간 ${chunks.length}${vtt ? '' : ' (자막 없음)'}`);
    } catch (e) {
      console.error(`  ${t.lank}: ${e.message}`);
    }
  }

  const total = db.prepare('SELECT COUNT(*) n FROM videos').get().n;
  const totalSeg = db.prepare('SELECT COUNT(*) n FROM video_segments').get().n;
  db.close();
  console.log(`\n완료: 새 동영상 ${added}개(자막 없음 ${noSubs}), 새 구간 ${segs}개, 색인 전체 동영상 ${total}개·구간 ${totalSeg}개, 요청 ${requests}회, ${Math.round((Date.now() - t0) / 1000)}초`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
