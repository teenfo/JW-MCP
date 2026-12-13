/**
 * 동영상 자막 색인 — video_search 도구와 자막 파서·스키마.
 *
 * 삽화 색인(illustration-index.js)과 같은 구조다.
 *
 * - **동영상 파일은 저장하지 않는다.** jw.org 미디에이터 API 의 동영상 정보(제목·게시일·길이·분류)와
 *   자막(WebVTT) 글만 저장한다.
 * - 긴 동영상(월간 JW 방송 1시간)은 자막을 **구간**(약 2500자)으로 나눠, 구간마다 시작 시각·요약·
 *   주제어·성구·경험담 여부를 단다. 그래서 "몇 분 몇 초부터 이 경험담" 처럼 찾을 수 있다.
 * - 요약·주제어·성구·경험담 여부는 수집 뒤 로컬 LLM 이 채운다(scripts/enrich-videos.js).
 * - 도구는 서버 디스크의 SQLite 만 읽는다(`data/videos.db`, `JW_VIDEOS_DB`). 외부 요청 없음.
 */

import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitTerms, parseTagFilter } from './illustration-index.js';
import { decodeTags } from './illustration-tags.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function videosDbPath() {
  return process.env.JW_VIDEOS_DB || path.join(ROOT, 'data', 'videos.db');
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS videos (
  id              INTEGER PRIMARY KEY,
  lank            TEXT NOT NULL,           -- 언어 무관 키 pub-jwb-143_1_VIDEO
  lang            TEXT NOT NULL DEFAULT 'KO',
  natural_key     TEXT,                    -- pub-jwb-143_KO_1_VIDEO
  title           TEXT NOT NULL,
  source          TEXT NOT NULL,           -- monthly | lff | mwb | 그 밖의 분류 키
  source_label    TEXT,                    -- 월간 JW 방송 / 「행복한 삶」 동영상 / 집회 교재 2026년 1월 5-11일
  category        TEXT,                    -- 미디에이터 primaryCategory
  first_published TEXT,                    -- YYYY-MM-DD
  duration        INTEGER,                 -- 초
  subtitles_url   TEXT,
  url             TEXT NOT NULL,           -- https://www.jw.org/finder?wtlocale=KO&lank=…
  segments        INTEGER,
  tags            TEXT,                    -- 로컬 LLM: 삽화와 같은 고정 태그 "|청소년|용기|" (scripts/tag-videos.js)
  people          TEXT,                    -- 로컬 LLM: 제목·요약에 나오는 성경 인물·나라 "|다윗|"
  collected_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (lank, lang)
);
CREATE TABLE IF NOT EXISTS video_segments (
  id             INTEGER PRIMARY KEY,
  video_id       INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  seq            INTEGER NOT NULL,
  start_sec      INTEGER NOT NULL,
  end_sec        INTEGER NOT NULL,
  text           TEXT NOT NULL,            -- 자막 글(구간)
  summary        TEXT,                     -- 로컬 LLM: 3줄 요약
  keywords       TEXT,                     -- 로컬 LLM: 주제어
  scriptures     TEXT,                     -- 로컬 LLM: 등장 성구
  is_experience  INTEGER,                  -- 로컬 LLM: 경험담·인터뷰면 1
  enriched_model TEXT,
  UNIQUE (video_id, seq)
);
CREATE TABLE IF NOT EXISTS video_refs (       -- 집회 교재 등 어느 주에 쓰였나
  lank   TEXT NOT NULL,
  ref    TEXT NOT NULL,                       -- 집회 교재 2026년 1월 5-11일
  docid  INTEGER,
  PRIMARY KEY (lank, ref)
);
`;

// ============================================================================
// 자막
// ============================================================================

function toSec(ts) {
  const m = String(ts).match(/(?:(\d+):)?(\d+):(\d+)(?:[.,](\d+))?/);
  if (!m) return 0;
  return (parseInt(m[1] || '0', 10) * 3600) + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
}

/** WebVTT → [{ start, end, text }] */
export function parseVtt(vtt) {
  const cues = [];
  for (const block of String(vtt || '').replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const text = lines
      .slice(i + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) cues.push({ start: toSec(a), end: toSec(b), text });
  }
  return cues;
}

/** 자막 구간 나누기 — 약 maxChars 자마다, 문장 끝(. ? !)에서 끊는다. */
export function chunkCues(cues, maxChars = 2500) {
  const out = [];
  let cur = null;
  for (const c of cues) {
    if (!cur) cur = { start: c.start, end: c.end, parts: [], len: 0 };
    cur.parts.push(c.text);
    cur.len += c.text.length + 1;
    cur.end = c.end;
    if (cur.len >= maxChars && /[.?!”"’]$/.test(c.text)) {
      out.push(cur);
      cur = null;
    } else if (cur.len >= maxChars * 1.4) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) {
    // 너무 짧은 꼬리는 앞 구간에 붙인다.
    if (out.length && cur.len < maxChars * 0.3) {
      const last = out[out.length - 1];
      last.parts.push(...cur.parts);
      last.end = cur.end;
    } else out.push(cur);
  }
  return out.map((c, seq) => ({ seq, start_sec: c.start, end_sec: c.end, text: c.parts.join(' ') }));
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// ============================================================================
// DB·검색
// ============================================================================

export function openVideoIndex(dbPath = videosDbPath(), { readonly = true } = {}) {
  const Database = require('better-sqlite3');
  if (readonly && !existsSync(dbPath)) return null;
  if (!readonly) mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { readonly, fileMustExist: readonly });
  if (!readonly) {
    db.pragma('foreign_keys = ON');
    db.exec(SCHEMA);
    // 태그 열(2026-12-06 추가)이 없는 옛 DB 에 열을 붙인다.
    const cols = new Set(db.prepare("SELECT name FROM pragma_table_info('videos')").all().map((c) => c.name));
    for (const c of ['tags', 'people']) if (!cols.has(c)) db.exec(`ALTER TABLE videos ADD COLUMN ${c} TEXT`);
  }
  return db;
}

const FIELD_WEIGHTS = [
  ['s.keywords', 5],
  ['v.title', 4],
  ['s.summary', 3],
  ['s.scriptures', 3],
  ['s.text', 1],
];

/**
 * 구간 단위로 찾고, 같은 동영상은 가장 잘 맞는 구간 하나로 묶는다.
 * experience_only: 경험담·인터뷰 구간만.
 */
export function searchVideos(db, { query, source, since, experience_only, tags, people, limit = 8, langwritten = 'KO', onlySegments } = {}) {
  // onlySegments: 뜻 검색이 고른 구간 id — 낱말 점수·동영상 묶기 없이 필터만 적용해 구간을 다 돌려준다.
  const terms = onlySegments ? [] : splitTerms(query);
  const tagList = parseTagFilter(tags);
  if (!onlySegments && !terms.length && !tagList.length && !people) throw new Error('query(주제어)·tags(태그)·people(인물) 중 하나는 넣어 주십시오.');
  const hasTags = db.prepare("SELECT 1 FROM pragma_table_info('videos') WHERE name = 'tags'").get();
  if ((tagList.length || people) && !hasTags) throw new Error('이 동영상 색인에는 아직 태그가 없습니다.');
  const parts = [];
  const scoreParams = [];
  for (const t of terms) {
    const like = `%${t.replace(/[%_]/g, '')}%`;
    for (const [col, w] of FIELD_WEIGHTS) {
      parts.push(`(CASE WHEN ${col} LIKE ? THEN ${w} ELSE 0 END)`);
      scoreParams.push(like);
    }
  }
  // 태그·인물만으로 찾을 때는 모든 구간이 1점 — 동영상마다 첫 구간을 대표로 낸다.
  const score = parts.length ? parts.join(' + ') : '1';
  const matchedParams = [];
  const matched = terms
    .map((t) => {
      const like = `%${t.replace(/[%_]/g, '')}%`;
      const cols = FIELD_WEIGHTS.map(([col]) => `${col} LIKE ?`);
      for (let i = 0; i < cols.length; i++) matchedParams.push(like);
      return `(CASE WHEN ${cols.join(' OR ')} THEN 1 ELSE 0 END)`;
    })
    .join(' + ') || '0';
  const where = ['v.lang = ?'];
  const params = [String(langwritten || 'KO').toUpperCase()];
  if (source) {
    where.push('v.source = ?');
    params.push(String(source));
  }
  if (since) {
    where.push('v.first_published >= ?');
    params.push(String(since));
  }
  if (experience_only) where.push('s.is_experience = 1');
  for (const t of tagList) {
    where.push('v.tags LIKE ?');
    params.push(`%|${t}|%`);
  }
  if (people) {
    where.push('v.people LIKE ?');
    params.push(`%|${String(people).trim()}|%`);
  }

  if (onlySegments) {
    if (!onlySegments.length) return [];
    where.push(`s.id IN (${onlySegments.map((x) => parseInt(x, 10) || 0).join(',')})`);
    return db
      .prepare(
        `SELECT v.*, s.id AS seg_id, s.seq, s.start_sec, s.end_sec, s.summary, s.keywords, s.scriptures, s.is_experience,
                substr(s.text, 1, 300) AS excerpt
         FROM video_segments s JOIN videos v ON v.id = s.video_id WHERE ${where.join(' AND ')}`,
      )
      .all(...params);
  }

  const n = Math.max(1, Math.min(parseInt(limit, 10) || 8, 20));
  const sql = `
    WITH hits AS (
      SELECT v.*, s.seq, s.start_sec, s.end_sec, s.summary, s.keywords, s.scriptures, s.is_experience,
             substr(s.text, 1, 300) AS excerpt, (${score}) AS score, (${matched}) AS matched
      FROM video_segments s JOIN videos v ON v.id = s.video_id
      WHERE ${where.join(' AND ')}
    ),
    ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY matched DESC, score DESC, seq) AS rn FROM hits WHERE score > 0
    )
    SELECT * FROM ranked WHERE rn = 1 ORDER BY matched DESC, score DESC, first_published DESC LIMIT ${n}`;
  return db.prepare(sql).all(...scoreParams, ...matchedParams, ...params);
}

export function renderVideoResults(rows, { query, tags, people, total }) {
  const tagText = Array.isArray(tags) ? tags.join(', ') : tags;
  const what = [query && `"${query}"`, tagText && `태그 ${tagText}`, people && `인물 ${people}`].filter(Boolean).join(', ');
  const head = `동영상 자막 색인 검색 — ${what} : ${rows.length}건${total != null ? ` (색인 동영상 ${total}개)` : ''}`;
  if (!rows.length) return `${head}\n\n찾은 동영상이 없습니다. 다른 낱말로 다시 찾아 보십시오.`;
  const out = [head, ''];
  rows.forEach((r, i) => {
    const t = r.segments > 1 ? ` — ${fmtTime(r.start_sec)}~${fmtTime(r.end_sec)} 구간` : '';
    out.push(`## ${i + 1}. ${r.title}${t}`);
    out.push(`- 출처: ${r.source_label || r.source}${r.first_published ? ` · 게시 ${r.first_published}` : ''}${r.duration ? ` · 길이 ${fmtTime(r.duration)}` : ''}`);
    if (r.is_experience) out.push('- 경험담·인터뷰 있음');
    if (r.summary) out.push(`- 요약: ${r.summary}`);
    if (r.keywords) out.push(`- 주제어: ${r.keywords}`);
    if (r.scriptures) out.push(`- 성구: ${r.scriptures}`);
    if (r.tags) out.push(`- 태그: ${decodeTags(r.tags).join(', ')}`);
    if (r.people) out.push(`- 인물·장소: ${decodeTags(r.people).join(', ')}`);
    if (!r.summary) out.push(`- 자막 일부: ${r.excerpt}…`);
    out.push(`- 동영상: ${r.url}`);
    out.push('');
  });
  out.push('※ 자막 전문은 get_jw_captions 로 받을 수 있습니다. 후보는 제안만 하고, 사용자가 고른 것만 원고에 넣습니다(공통 지침 "삽화 선정").');
  return out.join('\n');
}

export const videoSearchTool = {
  name: 'video_search',
  description:
    'jw.org 동영상 자막 색인에서 주제어·연설 요점 문장·태그·인물로 동영상 후보를 찾습니다 — 검색어는 뜻이 가까운 구간까지 찾는 뜻 검색을 함께 씁니다(범위: 월간 JW 방송·연설, 아침 숭배, 대회 프로그램, 인터뷰와 경험담, 청소년·가족, 「여호와의 친구가 되세요」, 성경 책 소개·성경 드라마, 집회 교재 동영상, 「행복한 삶」 책 동영상). ' +
    '태그는 삽화와 같은 고정 목록(illustration_tag_list)이며, 삽화와 동영상을 한 번에 보려면 tag_search 를 씁니다. ' +
    '긴 동영상은 구간별로 색인되어 있어 맞는 구간의 시작 시각을 함께 돌려줍니다. 결과마다 출처·게시일·길이, 요약, 주제어, 성구, 경험담 여부, jw.org 동영상 주소가 붙습니다. ' +
    '연설의 예화·경험담 후보를 찾을 때 씁니다 — 후보 제안만 하고 사용자가 고른 것만 원고에 넣습니다. jw.org 에 요청하지 않아 빠릅니다.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '찾을 내용 — 낱말(예: "감사 경험담")이나 연설 요점 문장(예: "박해 속에서도 충실을 지킨 형제의 경험") 모두 됩니다' },
      mode: {
        type: 'string',
        enum: ['auto', 'hybrid', 'semantic', 'keyword'],
        description: '검색 방식 — auto(기본: 뜻 검색, 안 되면 낱말), hybrid(뜻+낱말 혼합), semantic(뜻만), keyword(낱말만, 정확한 낱말·이름이 꼭 들어가야 할 때)',
        default: 'auto',
      },
      source: {
        type: 'string',
        description:
          '출처로 좁히기: monthly(월간 JW 방송), talks(JW 방송 연설), morning(아침 숭배), convention(대회), interviews(인터뷰와 경험담), ' +
          'teen(청소년), family(가족), bjf(여호와의 친구가 되세요), biblebooks(성경 책 소개), bibledrama(성경 드라마), mwb(집회 교재 동영상), lff(「행복한 삶」 책 동영상)',
      },
      tags: { type: 'string', description: '태그로 거르기 — 모두 맞는 동영상만 (쉼표 구분, 예: "청소년, 용기"). 목록은 illustration_tag_list' },
      people: { type: 'string', description: '성경 인물·나라로 거르기 (예: "다윗")' },
      experience_only: { type: 'boolean', description: '경험담·인터뷰 구간만 (기본 false)', default: false },
      since: { type: 'string', description: '이 날짜 이후 게시분만 (YYYY-MM-DD 또는 YYYY-MM)' },
      limit: { type: 'number', description: '돌려줄 후보 수 (기본 8, 최대 20)', default: 8 },
      langwritten: { type: 'string', description: '언어 코드 (기본 "KO")', default: 'KO' },
    },
    required: [],
  },
};

export const videoTools = [videoSearchTool];

export async function handleVideoTools(request) {
  const { name, arguments: args = {} } = request.params;
  if (name !== 'video_search') return null;
  try {
    const db = openVideoIndex();
    if (!db) throw new Error(`동영상 색인이 아직 없습니다 (${videosDbPath()}). 서버에서 scripts/build-video-index.js 를 먼저 실행해야 합니다.`);
    try {
      const { smartSearchVideos, methodLine } = await import('./smart-search.js');
      const found = await smartSearchVideos(db, args);
      const total = db.prepare('SELECT COUNT(*) AS n FROM videos').get().n;
      const text = renderVideoResults(found.rows, { query: args.query, tags: args.tags, people: args.people, total });
      return { content: [{ type: 'text', text: args.query ? `${text}\n${methodLine(found)}` : text }] };
    } finally {
      db.close();
    }
  } catch (error) {
    return { content: [{ type: 'text', text: `Error: ${error.message}` }], isError: true };
  }
}
