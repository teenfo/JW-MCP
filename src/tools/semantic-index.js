/**
 * 뜻 검색(임베딩) — 삽화·동영상 색인에 붙는 벡터 저장소와 순위 계산.
 *
 * ## 왜 따로 두나
 *
 * 낱말 검색(LIKE)은 "기도가 응답된 체험"처럼 문장으로 찾으면 "응답"·"체험" 낱말이 그대로 있는 것만
 * 잡는다. 임베딩은 뜻이 가까운 그림·구간을 찾는다(2026-12-13 비교: 질의 20개 1위 적합 17/20).
 *
 * - 벡터는 **따로 된 DB**(`data/vectors.db`, `JW_VECTORS_DB`)에 둔다. 운영 색인 DB 는 그대로다.
 *   행: (kind 'I' 삽화 | 'V' 동영상 구간, ref_id, model, text_hash, vec float32 BLOB).
 * - 색인 글이 바뀌면(text_hash) scripts/embed-index.js 가 그 행만 다시 임베딩한다.
 * - 검색 때 벡터를 메모리에 한 번 올려 두고(파일 mtime 이 바뀌면 다시 읽음) 코사인 유사도로 줄 세운다.
 *   수천 건이라 전수 비교로 충분하다(4,600건 × 2560차원 ≈ 10ms).
 * - 검색어 임베딩은 로컬 게이트웨이(src/llm/embed.js)로 한다. 게이트웨이가 안 되면 낱말 검색으로 돌아간다.
 */

import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function vectorsDbPath() {
  return process.env.JW_VECTORS_DB || path.join(ROOT, 'data', 'vectors.db');
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS vectors (
  kind       TEXT NOT NULL,      -- I = 삽화(illustrations.id), V = 동영상 구간(video_segments.id)
  ref_id     INTEGER NOT NULL,
  model      TEXT NOT NULL,      -- 게이트웨이가 돌려준 모델 이름 (qwen3-embedding:4b)
  text_hash  TEXT NOT NULL,      -- 임베딩한 글의 sha1 — 색인 글이 바뀌면 다시 임베딩
  dim        INTEGER NOT NULL,
  vec        BLOB NOT NULL,      -- 정규화한 float32
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (kind, ref_id)
);
`;

export function openVectors(dbPath = vectorsDbPath(), { readonly = true } = {}) {
  const Database = require('better-sqlite3');
  if (readonly && !existsSync(dbPath)) return null;
  if (!readonly) mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { readonly, fileMustExist: readonly });
  if (!readonly) db.exec(SCHEMA);
  return db;
}

// ============================================================================
// 임베딩할 글 — 바꾸면 모든 행이 다시 임베딩된다(text_hash). 평가(2026-12-13)와 같은 틀.
// ============================================================================

const s = (v) => (v == null ? '' : String(v));

export function illustrationText(r) {
  return [
    `기사: ${s(r.article_title)}`,
    `소제목: ${s(r.heading)}`,
    `그림: ${s(r.alt)} ${s(r.caption)}`,
    `요약: ${s(r.summary)}`,
    `단락 요점: ${s(r.section_summary)}`,
    `주제어: ${s(r.keywords)}`,
  ].join('\n');
}

export function segmentText(r) {
  return [`동영상: ${s(r.title)}`, `요약: ${s(r.summary)}`, `주제어: ${s(r.keywords)}`, `자막: ${s(r.text).slice(0, 1500)}`].join('\n');
}

export function textHash(text) {
  return createHash('sha1').update(text).digest('hex');
}

// ============================================================================
// 벡터
// ============================================================================

export function normalize(v) {
  const a = Float32Array.from(v);
  let n = 0;
  for (let i = 0; i < a.length; i++) n += a[i] * a[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < a.length; i++) a[i] /= n;
  return a;
}

export function toBlob(vec) {
  const a = vec instanceof Float32Array ? vec : normalize(vec);
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength);
}

function fromBlob(buf) {
  // better-sqlite3 Buffer 는 다른 버퍼를 공유할 수 있어 복사해서 정렬을 맞춘다.
  const copy = new Uint8Array(buf);
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}

/** kind 별 벡터 행렬 캐시: { mtime, model, dim, ids: Int32Array, mat: Float32Array } */
const cache = new Map();

export function loadVectors(kind, dbPath = vectorsDbPath()) {
  if (!existsSync(dbPath)) return null;
  const mtime = statSync(dbPath).mtimeMs;
  const key = `${dbPath}#${kind}`;
  const hit = cache.get(key);
  if (hit && hit.mtime === mtime) return hit;
  const db = openVectors(dbPath);
  try {
    const rows = db.prepare('SELECT ref_id, model, dim, vec FROM vectors WHERE kind = ? ORDER BY ref_id').all(kind);
    if (!rows.length) return null;
    // 모델이 섞였으면(교체 중) 가장 많은 모델만 쓴다 — 차원이 다른 벡터끼리는 비교할 수 없다.
    const byModel = new Map();
    for (const r of rows) byModel.set(r.model, (byModel.get(r.model) || 0) + 1);
    const model = [...byModel.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const use = rows.filter((r) => r.model === model);
    const dim = use[0].dim;
    const ids = new Int32Array(use.length);
    const mat = new Float32Array(use.length * dim);
    use.forEach((r, i) => {
      ids[i] = r.ref_id;
      mat.set(fromBlob(r.vec), i * dim);
    });
    const out = { mtime, model, dim, ids, mat };
    cache.set(key, out);
    return out;
  } finally {
    db.close();
  }
}

/** 질의 벡터와 가까운 순서 [{ id, sim }] (상위 topN) */
export function rankBySimilarity(store, qvec, topN = 200) {
  const q = qvec instanceof Float32Array ? qvec : normalize(qvec);
  if (q.length !== store.dim) throw new Error(`벡터 차원이 다릅니다 (색인 ${store.dim}, 질의 ${q.length}) — 색인 모델과 질의 모델이 다릅니다.`);
  const { ids, mat, dim } = store;
  const sims = new Float32Array(ids.length);
  for (let i = 0; i < ids.length; i++) {
    let d = 0;
    const o = i * dim;
    for (let j = 0; j < dim; j++) d += mat[o + j] * q[j];
    sims[i] = d;
  }
  const order = Array.from(sims.keys()).sort((a, b) => sims[b] - sims[a]).slice(0, topN);
  return order.map((i) => ({ id: ids[i], sim: sims[i] }));
}

/**
 * 두 순위를 합친다(Reciprocal Rank Fusion). 뜻 검색을 주로 하고, 낱말이 그대로 맞는 결과를 보탠다.
 * lists: [{ ids: [...], weight }]
 */
export function fuseRanks(lists, k = 60) {
  const score = new Map();
  for (const { ids, weight = 1 } of lists) {
    ids.forEach((id, rank) => score.set(id, (score.get(id) || 0) + weight / (k + rank + 1)));
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
