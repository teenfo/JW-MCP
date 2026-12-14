/**
 * 삽화·동영상 검색의 순위 정하기 — 낱말 검색(LIKE)과 뜻 검색(임베딩)을 합친다.
 *
 * mode
 *   auto     (기본) 검색어가 있고 벡터·게이트웨이가 되면 뜻 검색, 아니면 낱말
 *   hybrid   뜻 검색 순위 + 낱말 검색 순위를 RRF 로 합침 (뜻 1 : 낱말 0.5)
 *   semantic 뜻 검색만 (auto 와 같다)
 *
 * auto 를 혼합이 아니라 뜻 검색으로 둔 까닭(2026-12-13 실측, 질의 20개 × 상위 5, Claude 판정):
 *   삽화 nDCG@5 뜻 0.83 · 혼합 0.75 · 낱말 0.36, 동영상 뜻 0.88 · 혼합 0.78.
 *   문장 질의에서 낱말 검색이 끌어오는 항목은 낱말만 겹치고 주제가 빗나간 것이 많았다.
 * 뜻 검색 후보(상위 SEM_POOL)가 필터에 모두 걸러지면 낱말 검색 결과로 돌아간다.
 *   keyword  낱말 검색만 (예전 방식)
 *
 * 필터(pub·since·tags·people·scripture·source·experience_only)는 어느 방식이든 그대로 적용된다 —
 * 뜻 검색 후보를 SQL 로 한 번 더 걸러서다.
 */

import { searchIllustrations } from './illustration-index.js';
import { searchVideos } from './video-index.js';
import { loadVectors, rankBySimilarity, fuseRanks, normalize } from './semantic-index.js';
import { embedTexts, embedConfigured, embedRole, queryText } from '../llm/embed.js';

const MODES = new Set(['auto', 'hybrid', 'semantic', 'keyword']);
const KEYWORD_WEIGHT = 0.5;
const SEM_POOL = 300;

function clampLimit(limit, def = 8) {
  return Math.max(1, Math.min(parseInt(limit, 10) || def, 20));
}

/**
 * 질의 벡터 — 같은 질의를 잇따라 부를 때(tag_search 가 두 색인을 찾을 때) 한 번만 임베딩한다.
 * 게이트웨이가 돌려준 모델 이름을 함께 둔다 — 저장된 벡터와 모델이 다르면 차원이 같아도 비교할 수 없다.
 */
const qcache = new Map();
async function queryVector(query, { fresh = false } = {}) {
  const key = `${embedRole()}\u0000${String(query).trim()}`;
  if (fresh) qcache.delete(key);
  if (qcache.has(key)) return qcache.get(key);
  const res = await embedTexts([queryText(String(query).trim())]);
  const out = { vec: normalize(res[0]), model: res.model };
  qcache.set(key, out);
  if (qcache.size > 50) qcache.delete(qcache.keys().next().value);
  return out;
}

/**
 * 뜻 검색 후보(가까운 순 id 목록)를 만들 수 있으면 { ranked, model, mode }, 아니면 { why }.
 * 벡터 읽기·질의 임베딩·순위 계산 중 어디서 실패해도 낱말 검색으로 돌아가도록 한 곳에서 잡는다.
 */
async function prepareSemantic(kind, args) {
  const mode = MODES.has(args.mode) ? args.mode : 'auto';
  if (mode === 'keyword') return { why: null };
  if (!String(args.query || '').trim()) return { why: mode === 'auto' ? null : '검색어(query)가 없어 뜻 검색을 하지 않았습니다' };
  if (!embedConfigured()) return { why: '임베딩 게이트웨이 설정이 없어 낱말 검색만 했습니다' };
  try {
    const store = loadVectors(kind);
    if (!store) return { why: '뜻 검색 벡터가 아직 없어 낱말 검색만 했습니다(scripts/embed-index.js)' };
    let q = await queryVector(args.query);
    // 캐시된 질의 벡터가 옛 모델 것이면(벡터를 새 모델로 다시 만든 뒤) 한 번 새로 임베딩한다
    if (q.model && store.model && q.model !== store.model) q = await queryVector(args.query, { fresh: true });
    if (q.model && store.model && q.model !== store.model) {
      return { why: `검색어 모델(${q.model})과 벡터 모델(${store.model})이 달라 낱말 검색만 했습니다 — scripts/embed-index.js 로 다시 만들어야 합니다` };
    }
    const ranked = rankBySimilarity(store, q.vec, SEM_POOL).map((x) => x.id);
    return { ranked, model: store.model, mode };
  } catch (e) {
    return { why: `뜻 검색을 못 해 낱말 검색만 했습니다 (${e.message})` };
  }
}

export async function smartSearchIllustrations(db, args = {}) {
  const n = clampLimit(args.limit);
  const sem = await prepareSemantic('I', args);
  if (!sem.ranked) return { rows: searchIllustrations(db, args), method: 'keyword', note: sem.why };

  const { ranked } = sem;
  const filtered = searchIllustrations(db, { ...args, onlyIds: ranked });
  const byId = new Map(filtered.map((r) => [r.id, r]));
  const semIds = ranked.filter((id) => byId.has(id));

  if (!semIds.length) {
    return { rows: searchIllustrations(db, args), method: 'keyword', note: '조건에 맞는 뜻 검색 후보가 없어 낱말 검색 결과입니다' };
  }
  let order = semIds;
  let method = 'semantic';
  if (sem.mode === 'hybrid') {
    let kw = [];
    try {
      kw = searchIllustrations(db, { ...args, limit: 20 });
    } catch {
      kw = [];
    }
    for (const r of kw) if (!byId.has(r.id)) byId.set(r.id, r);
    order = fuseRanks([{ ids: semIds, weight: 1 }, { ids: kw.map((r) => r.id), weight: KEYWORD_WEIGHT }]);
    method = 'hybrid';
  }
  return { rows: order.slice(0, n).map((id) => byId.get(id)), method, model: sem.model };
}

export async function smartSearchVideos(db, args = {}) {
  const n = clampLimit(args.limit);
  const sem = await prepareSemantic('V', args);
  if (!sem.ranked) return { rows: searchVideos(db, args), method: 'keyword', note: sem.why };

  const { ranked } = sem;
  const segs = searchVideos(db, { ...args, onlySegments: ranked });
  const segById = new Map(segs.map((r) => [r.seg_id, r]));
  // 동영상마다 가장 가까운 구간 하나
  const best = new Map();
  for (const sid of ranked) {
    const r = segById.get(sid);
    if (r && !best.has(r.id)) best.set(r.id, r);
  }
  const semIds = [...best.keys()];

  if (!semIds.length) {
    return { rows: searchVideos(db, args), method: 'keyword', note: '조건에 맞는 뜻 검색 후보가 없어 낱말 검색 결과입니다' };
  }
  let order = semIds;
  let method = 'semantic';
  if (sem.mode === 'hybrid') {
    let kw = [];
    try {
      kw = searchVideos(db, { ...args, limit: 20 });
    } catch {
      kw = [];
    }
    for (const r of kw) if (!best.has(r.id)) best.set(r.id, r);
    order = fuseRanks([{ ids: semIds, weight: 1 }, { ids: kw.map((r) => r.id), weight: KEYWORD_WEIGHT }]);
    method = 'hybrid';
  }
  return { rows: order.slice(0, n).map((id) => best.get(id)), method, model: sem.model };
}

export function methodLine({ method, model, note }) {
  const label = { hybrid: '뜻+낱말 혼합', semantic: '뜻 검색', keyword: '낱말 검색' }[method] || method;
  return `검색 방식: ${label}${model ? ` (${model})` : ''}${note ? ` — ${note}` : ''}`;
}
