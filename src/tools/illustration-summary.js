/**
 * 삽화 요약을 "지어내지 못하게" 만드는 도우미 — 네트워크 요청 없음, 순수 함수만.
 *
 * 근거(Claude 전수 점검·재생성 시험 2026-12-06): 로컬 LLM 이 지어낸 내용은 거의 다 요약 첫 문장,
 * 즉 "무엇이 보이는가"에서 나왔다. 특히 그림 설명이 "기우치 켄", "알렉산드라 팰리스(흑백 사진)" 처럼
 * 이름 한 줄뿐인 그림에서 "그가 그린 삽화", "1926년 집회 모습" 같은 장면을 상상으로 채웠다.
 *
 * 그래서
 *   1) 장면 문장은 모델에게 맡기지 않고 그림 설명을 다듬어 쓴다(sceneSentence).
 *   2) 설명이 이름·사물 한 줄뿐이면 정해진 문장으로 채운다(같은 함수, 짧은 설명 분기).
 *   3) 모델이 쓴 교훈 문장에 입력에 없는 숫자·인용 제목이 있으면 표시한다(unsupportedFacts).
 */

/** 받침 유무로 조사를 고른다. 마지막 글자가 한글이 아니면 받침 없는 쪽(가·를·는)을 쓴다. */
export function josa(word, withBatchim, withoutBatchim) {
  const ch = String(word || '').trim().slice(-1);
  const code = ch.charCodeAt(0) - 0xac00;
  if (code < 0 || code > 11171) return withoutBatchim;
  return code % 28 ? withBatchim : withoutBatchim;
}

/** 서술어(…다/…요)로 끝나는 문장이 하나라도 있으면 "장면 설명", 아니면 이름·사물 한 줄로 본다. */
function hasPredicate(text) {
  return /(다|요)[.!?”"’']*\s*($|\s)/.test(String(text || '').trim());
}

/**
 * 그림 설명(alt)으로 요약 첫 문장을 만든다. 모델을 거치지 않는다.
 * - "삽화 모음: 1. … 2. …" 는 머리말·번호를 걷어 문장들을 잇는다.
 * - 서술어 없는 짧은 설명("기우치 켄", "신용 카드.", "알렉산드라 팰리스(흑백 사진)")은
 *   "○○이/가 나오는 사진(그림)입니다." 로 채운다.
 * - 설명이 없으면 null(교훈 문장만 쓴다).
 */
export function sceneSentence(r) {
  let alt = String(r.alt || '').replace(/\s+/g, ' ').trim();
  if (!alt) return null;
  alt = alt.replace(/^삽화 모음\s*:\s*/, '').replace(/(^|\s)\d+\.\s+/g, '$1').trim();
  if (hasPredicate(alt)) return /[.!?]$/.test(alt) ? alt : `${alt}.`;
  // 짧은 설명: 괄호 속 "흑백 사진" 등은 사진 종류로 옮긴다.
  let kind = '그림';
  const m = alt.match(/\(([^)]*사진[^)]*)\)/);
  if (m) {
    kind = m[1].trim();
    alt = alt.replace(m[0], '');
  } else if (!/[,，]/.test(alt) && alt.split(' ').length <= 4) {
    // 생애 기사·체험기의 인물 사진은 설명이 이름뿐인 경우가 많다.
    kind = '사진';
  }
  // "…하는 모습. …하는 모습" 처럼 서술어 없는 조각이 여럿이면 쉼표로 잇는다(삽화 모음).
  alt = alt.replace(/[.\s]+$/, '').replace(/\.\s+/g, ', ').trim();
  if (!alt) return null;
  return `${alt}${josa(alt, '이', '가')} 나오는 ${kind}입니다.`;
}

/** 설명이 이름·사물 한 줄뿐인가 — 이때는 교훈 문장도 모델 대신 정해진 문장을 쓴다. */
export function isThinAlt(r) {
  const alt = String(r.alt || '').trim();
  // "…하는 모습" 처럼 장면을 말하는 설명은 서술어가 없어도 교훈 문장을 모델에게 맡긴다.
  return Boolean(alt) && !hasPredicate(alt) && !/모습/.test(alt) && alt.split(/\s+/).length <= 6 && !String(r.caption || '').trim();
}

/** 정해진 교훈 문장(설명이 짧고 그림 제목도 없을 때). */
export function fixedLesson(r) {
  return r.article_title ? `「${r.article_title}」 기사에 실려 있습니다.` : null;
}

/**
 * 모델이 쓴 문장에서 입력 어디에도 없는 숫자·연도·인용 제목을 찾는다.
 * 빈 배열이면 통과, 아니면 사람(Claude) 검수 대상으로 표시한다.
 */
export function unsupportedFacts(text, r) {
  const src = [r.alt, r.caption, r.para_text, r.section_text, r.article_title, r.heading, r.section_heading, r.para_refs]
    .map((v) => String(v || ''))
    .join('\n');
  const out = [];
  for (const m of String(text || '').matchAll(/\d+(?:[:,.]\d+)*/g)) {
    if (!src.includes(m[0])) out.push(m[0]);
  }
  for (const m of String(text || '').matchAll(/[「“‘'"]([^」”’'"]{2,40})[」”’'"]/g)) {
    if (!src.includes(m[1])) out.push(m[1]);
  }
  return [...new Set(out)];
}
