/**
 * 로컬 LLM 게이트웨이 임베딩 클라이언트 (hosub llm-gateway /v1/embed).
 *
 * **jw.org 자료를 가져오는 곳이 아니다.** 같은 서버의 게이트웨이(127.0.0.1)에 검색어·색인 글을 보내
 * 벡터만 받는다. 그래서 safe-fetch(jw.org 전용 관문)를 거치지 않고, src/tools 밖에 둔다.
 *
 * 환경변수
 *   LLMGW_URL         http://127.0.0.1:8603
 *   LLMGW_TOKEN       jwmcp 서비스 토큰
 *   LLMGW_EMBED_ROLE  임베딩 역할 (기본 embed_search — 게이트웨이 roles.yaml 에서 qwen3-embedding:4b,
 *                     2026-12-13 비교에서 Qwen3-Embedding-4B 채택)
 *   LLMGW_EMBED_INSTRUCT  질의에 Qwen3 검색 지시문을 붙일지 (1/0). 없으면 역할 이름으로 정한다 —
 *                     embed_search·*qwen3* 는 붙인다. 역할의 모델을 Qwen3 아닌 것으로 바꾸면 0 으로.
 *
 * 모델 비교(질의 30개, Claude 직접 판정): Outline 「임베딩 모델 3종 비교」(2026-12-13).
 */

export const DEFAULT_EMBED_ROLE = 'embed_search';

export function embedRole() {
  return process.env.LLMGW_EMBED_ROLE || DEFAULT_EMBED_ROLE;
}

export function embedConfigured() {
  return Boolean(process.env.LLMGW_URL && process.env.LLMGW_TOKEN);
}

/**
 * Qwen3-Embedding 은 질의 앞에 과제 지시문을 붙여야 성능이 난다(모델 카드 권장, 문서 쪽은 붙이지 않음).
 * bge-m3·KURE 같은 다른 모델은 질의를 그대로 넣는다.
 */
export function queryText(query, role = embedRole()) {
  const q = String(query || '').trim();
  const env = process.env.LLMGW_EMBED_INSTRUCT;
  const instruct = env === '1' ? true : env === '0' ? false : role === 'embed_search' || /qwen3/i.test(role);
  if (instruct) {
    return `Instruct: Given a search query, retrieve relevant passages that answer the query\nQuery: ${q}`;
  }
  return q;
}

/** texts → number[][] (+ .model). 게이트웨이가 정규화하지 않으므로 호출하는 쪽에서 정규화한다. */
export async function embedTexts(texts, { role = embedRole(), timeoutMs = 15000 } = {}) {
  if (!embedConfigured()) throw new Error('임베딩 게이트웨이 설정(LLMGW_URL·LLMGW_TOKEN)이 없습니다.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${process.env.LLMGW_URL}/v1/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LLMGW_TOKEN}` },
      body: JSON.stringify({ role, input: texts }),
      signal: ctrl.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.status !== 'ok' || !Array.isArray(body.embeddings)) {
      throw new Error(`임베딩 실패 (${res.status} ${body.error || body.detail || ''})`.trim());
    }
    // 모델 이름(qwen3-embedding:4b)을 함께 넘긴다 — 벡터 DB 가 모델이 바뀐 행을 알아보는 데 쓴다.
    return Object.assign(body.embeddings, { model: body.model || role });
  } finally {
    clearTimeout(timer);
  }
}
