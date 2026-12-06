/**
 * 대시보드용 색인 목록 — 삽화·동영상 색인을 사람이 훑어보는 화면의 데이터.
 *
 * MCP 도구(illustration_search·video_search)는 Claude 가 "가장 잘 맞는 몇 개"를 고르는
 * 점수 검색이고, 이 목록은 사람이 **전체를 넘겨 보며** 거르는 용도다(사용자 요청
 * 2026-12-06 "정리된 목록을 hosub 대시보드에서 보고 싶어"). 그래서 점수를 매기지 않고
 * 최신 호부터 쪽 단위로 돌려준다. 검색어는 모든 낱말이 어느 열에든 들어 있어야 맞는다.
 *
 * - jw.org 에 요청하지 않는다. 디스크의 색인 DB 만 읽는다.
 * - 요청마다 DB 를 읽기 전용으로 열고 닫는다 — 월간 갱신이 DB 파일을 통째로 바꿔
 *   끼워도(sudo install) 재시작 없이 새 파일을 본다.
 * - section_text(단락 전문)·자막 전문은 보내지 않는다. 화면엔 요약이면 충분하고
 *   쪽마다 수십 KB 가 오가면 대시보드가 느려진다.
 */

import { openIndex, splitTerms } from '../tools/illustration-index.js';
import { openVideoIndex, fmtTime } from '../tools/video-index.js';
import { decodeTags, TAG_AXES } from '../tools/illustration-tags.js';
import { safeFetch } from '../tools/safe-fetch.js';

const WOL_HOST = 'https://wol.jw.org';
const abs = (u) => (u ? (u.startsWith('http') ? u : `${WOL_HOST}${u}`) : null);

/** 모든 낱말이 cols 중 어디엔가 있어야 한다 → [sql, params] */
function termsWhere(query, cols) {
  const terms = splitTerms(query);
  const sql = [];
  const params = [];
  for (const t of terms) {
    const like = `%${t.replace(/[%_]/g, '')}%`;
    sql.push(`(${cols.map((c) => `${c} LIKE ?`).join(' OR ')})`);
    for (let i = 0; i < cols.length; i++) params.push(like);
  }
  return [sql, params];
}

const pageArgs = ({ page, size }) => {
  const s = Math.min(Math.max(parseInt(size, 10) || 30, 1), 100);
  const p = Math.max(parseInt(page, 10) || 1, 1);
  return { page: p, size: s, offset: (p - 1) * s };
};

function withDb(open, fn) {
  let db = null;
  try {
    db = open();
  } catch {
    db = null;
  }
  if (!db) return { ok: true, available: false, total: 0, items: [] };
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

const ILLUS_TEXT_COLS = ['alt', 'caption', 'summary', 'section_summary', 'keywords', 'tags', 'people', 'article_title', 'heading', 'section_heading'];

/**
 * 삽화 목록. 필터: q(낱말 AND), tag(정해진 태그 하나), person, pub(w|wp|g …), issue(접두 "2026", "2026-10").
 * facets 는 필터와 무관한 전체 분포(선택지 그리기용).
 */
export function listIllustrations(opts = {}, { dbPath } = {}) {
  return withDb(() => openIndex(dbPath), (db) => {
    const cols = new Set(db.prepare("SELECT name FROM pragma_table_info('illustrations')").all().map((c) => c.name));
    const has = (c) => cols.has(c);
    const where = ['lang = ?'];
    const params = ['KO'];
    const [tw, tp] = termsWhere(opts.q, ILLUS_TEXT_COLS.filter(has));
    where.push(...tw);
    params.push(...tp);
    if (opts.tag && has('tags')) {
      where.push('tags LIKE ?');
      params.push(`%|${String(opts.tag).trim()}|%`);
    }
    if (opts.person && has('people')) {
      where.push('people LIKE ?');
      params.push(`%|${String(opts.person).trim()}|%`);
    }
    if (opts.pub) {
      where.push('pub_symbol = ?');
      params.push(String(opts.pub));
    }
    if (opts.issue) {
      where.push('issue LIKE ?');
      params.push(`${String(opts.issue).replace(/[%_]/g, '')}%`);
    }
    const { page, size, offset } = pageArgs(opts);
    const W = where.join(' AND ');
    const total = db.prepare(`SELECT COUNT(*) AS n FROM illustrations WHERE ${W}`).get(...params).n;
    const pick = ['id', 'img_src', 'img_small_src', 'pub_symbol', 'pub_label', 'issue', 'doc_url', 'article_title', 'study_week', 'page',
      'heading', 'alt', 'caption', 'para_refs', 'scriptures', 'summary', 'keywords', 'section_heading', 'section_paras', 'section_summary', 'tags', 'people']
      .filter(has);
    const rows = db
      .prepare(`SELECT ${pick.join(', ')} FROM illustrations WHERE ${W} ORDER BY issue DESC, docid DESC, page ASC, id ASC LIMIT ? OFFSET ?`)
      .all(...params, size, offset);
    const items = rows.map((r) => ({
      id: r.id,
      image: abs(r.img_small_src || r.img_src),
      image_full: abs(r.img_src),
      pub: r.pub_symbol,
      pub_label: r.pub_label,
      issue: r.issue,
      article_title: r.article_title,
      article_url: abs(r.doc_url),
      study_week: r.study_week || null,
      page: r.page ?? null,
      heading: r.heading || null,
      caption: r.caption || null,
      alt: r.alt || null,
      paras: r.para_refs || null,
      scriptures: r.scriptures || null,
      summary: r.summary || null,
      section: r.section_heading ? { heading: r.section_heading, paras: r.section_paras || null, summary: r.section_summary || null } : null,
      keywords: r.keywords ? String(r.keywords).split(/\s*,\s*/).filter(Boolean) : [],
      tags: decodeTags(r.tags),
      people: decodeTags(r.people),
    }));

    // 선택지: 출판물·연도·태그(축별)·인물
    const pubs = db.prepare("SELECT pub_symbol AS pub, MAX(pub_label) AS label, COUNT(*) AS n FROM illustrations WHERE lang='KO' GROUP BY pub_symbol ORDER BY n DESC").all();
    const years = db.prepare("SELECT substr(issue,1,4) AS year, COUNT(*) AS n FROM illustrations WHERE lang='KO' AND issue IS NOT NULL GROUP BY year ORDER BY year DESC").all();
    const tagN = new Map();
    const personN = new Map();
    if (has('tags')) {
      for (const r of db.prepare("SELECT tags, people FROM illustrations WHERE lang='KO'").all()) {
        for (const t of decodeTags(r.tags)) tagN.set(t, (tagN.get(t) || 0) + 1);
        for (const p of decodeTags(r.people)) personN.set(p, (personN.get(p) || 0) + 1);
      }
    }
    const tag_axes = Object.entries(TAG_AXES).map(([axis, list]) => ({
      axis,
      tags: list.map((t) => ({ tag: t, n: tagN.get(t) || 0 })).filter((x) => x.n > 0),
    })).filter((a) => a.tags.length);
    const people = [...personN.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([name, n]) => ({ name, n }));

    return { ok: true, available: true, total, page, size, items, facets: { pubs, years, tag_axes, people } };
  });
}

/**
 * 동영상 목록. 필터: q(제목·구간 요약·주제어·성구, 낱말 AND), source(monthly|lff|mwb …), experience(1 이면 경험담 구간이 있는 것만).
 * 각 동영상에 맞은 구간 수·경험담 구간 수를 붙인다. 구간 상세는 videoSegments().
 */
export function listVideos(opts = {}, { dbPath } = {}) {
  return withDb(() => openVideoIndex(dbPath), (db) => {
    const where = ['v.lang = ?'];
    const params = ['KO'];
    // 낱말은 구간 단위로 맞춘다 — 한 구간에 모든 낱말이 있어야 그 구간이 맞는다.
    const [tw, tp] = termsWhere(opts.q, ['v.title', 's.summary', 's.keywords', 's.scriptures']);
    const segWhere = [...tw];
    const segParams = [...tp];
    if (opts.experience && String(opts.experience) !== '0') segWhere.push('s.is_experience = 1');
    if (opts.source) {
      where.push('v.source = ?');
      params.push(String(opts.source));
    }
    const filtered = segWhere.length > 0;
    const hitSql = filtered
      ? `JOIN (SELECT s.video_id, COUNT(*) AS hits FROM video_segments s JOIN videos v ON v.id = s.video_id
               WHERE ${segWhere.join(' AND ')} GROUP BY s.video_id) h ON h.video_id = v.id`
      : 'LEFT JOIN (SELECT NULL AS video_id, NULL AS hits) h ON 0';
    const { page, size, offset } = pageArgs(opts);
    const W = where.join(' AND ');
    const total = db.prepare(`SELECT COUNT(*) AS n FROM videos v ${hitSql} WHERE ${W}`).get(...segParams, ...params).n;
    const rows = db
      .prepare(
        `SELECT v.id, v.title, v.source, v.source_label, v.first_published, v.duration, v.url, v.segments, h.hits,
                (SELECT COUNT(*) FROM video_segments x WHERE x.video_id = v.id AND x.is_experience = 1) AS experiences,
                (SELECT COUNT(*) FROM video_segments x WHERE x.video_id = v.id AND x.summary IS NOT NULL) AS summarized,
                (SELECT x.summary FROM video_segments x WHERE x.video_id = v.id AND x.summary IS NOT NULL ORDER BY x.seq LIMIT 1) AS first_summary
           FROM videos v ${hitSql} WHERE ${W}
          ORDER BY v.first_published DESC, v.id DESC LIMIT ? OFFSET ?`,
      )
      .all(...segParams, ...params, size, offset);
    const items = rows.map((r) => ({
      id: r.id,
      title: r.title,
      source: r.source,
      source_label: r.source_label,
      published: r.first_published,
      duration: r.duration ? fmtTime(r.duration) : null,
      url: r.url,
      segments: r.segments ?? 0,
      summarized: r.summarized,
      experiences: r.experiences,
      hits: filtered ? r.hits : null,
      summary: r.first_summary || null,
    }));
    const sources = db.prepare("SELECT source, MAX(source_label) AS label, COUNT(*) AS n FROM videos WHERE lang='KO' GROUP BY source ORDER BY n DESC").all()
      // 집회 교재 동영상은 source_label 에 주차가 붙는다 — 선택지엔 분류 이름만
      .map((s) => ({ ...s, label: s.source === 'mwb' ? '집회 교재 동영상' : s.label }));
    return { ok: true, available: true, total, page, size, items, facets: { sources } };
  });
}

/** 동영상 하나의 구간들(요약·시각·경험담 여부). q 를 주면 맞은 구간에 matched 표시. */
export function videoSegments(id, { q } = {}, { dbPath } = {}) {
  return withDb(() => openVideoIndex(dbPath), (db) => {
    const v = db.prepare('SELECT id, title, url, source_label, first_published FROM videos WHERE id = ?').get(Number(id));
    if (!v) return { ok: false, error: 'not_found' };
    // 목록(listVideos)과 같은 열로 맞춘다 — 제목에만 있는 낱말로 맞은 동영상이 상세에서 0구간이 되지 않게.
    const [tw, tp] = termsWhere(q, ['v.title', 's.summary', 's.keywords', 's.scriptures']);
    const matched = tw.length ? `(CASE WHEN ${tw.join(' AND ')} THEN 1 ELSE 0 END)` : '0';
    const segs = db
      .prepare(`SELECT s.seq, s.start_sec, s.end_sec, s.summary, s.keywords, s.scriptures, s.is_experience, ${matched} AS matched
                  FROM video_segments s JOIN videos v ON v.id = s.video_id WHERE s.video_id = ? ORDER BY s.seq`)
      .all(...tp, v.id)
      .map((s) => ({
        seq: s.seq,
        start: fmtTime(s.start_sec),
        end: fmtTime(s.end_sec),
        summary: s.summary || null,
        keywords: s.keywords ? String(s.keywords).split(/\s*,\s*/).filter(Boolean) : [],
        scriptures: s.scriptures || null,
        experience: s.is_experience === 1,
        matched: s.matched === 1,
      }));
    return { ok: true, video: v, segments: segs };
  });
}

/**
 * 삽화 그림 바이트 — 대시보드가 wol.jw.org 그림을 브라우저에서 바로 못 여는 경우가 있어
 * (2026-12-06 휴대폰에서 전부 깨짐, 같은 주소가 서버·데스크톱 브라우저에서는 열림)
 * 서버가 받아 넘겨준다. 주소는 DB 에 저장된 wol 경로만 쓰고(요청 값으로 주소를 받지
 * 않는다), 외부 요청은 safeFetch(허용 호스트) 하나로만 간다.
 * size=small 은 WOL 의 60px 썸네일이라 목록에는 full 을 쓴다.
 */
const imageCache = new Map(); // 그림 주소 → { type, buf } — 최근 200장(약 20MB)
const IMAGE_CACHE_MAX = 200;
export async function illustrationImage(id, { size = 'full' } = {}, { dbPath, fetcher = safeFetch } = {}) {
  const row = withDb(() => openIndex(dbPath), (db) => ({ ok: true, row: db.prepare('SELECT img_src, img_small_src FROM illustrations WHERE id = ?').get(Number(id)) }));
  const src = size === 'small' ? row.row?.img_small_src || row.row?.img_src : row.row?.img_src;
  if (!src) return { ok: false, status: 404, error: 'not_found' };
  // 캐시 열쇠는 그림 주소 — 월간 갱신으로 DB 가 바뀌어 id 가 달라져도 엉뚱한 그림이 나오지 않게.
  if (imageCache.has(src)) {
    const hit = imageCache.get(src);
    imageCache.delete(src);
    imageCache.set(src, hit);
    return { ok: true, ...hit };
  }
  const res = await fetcher(abs(src));
  const type = String(res.headers.get('content-type') || '');
  if (!res.ok || !type.startsWith('image/')) return { ok: false, status: 502, error: `upstream ${res.status}` };
  const buf = Buffer.from(await res.arrayBuffer());
  imageCache.set(src, { type, buf });
  if (imageCache.size > IMAGE_CACHE_MAX) imageCache.delete(imageCache.keys().next().value);
  return { ok: true, type, buf };
}
