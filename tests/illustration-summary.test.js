/**
 * 삽화 요약 지어냄 방지 도우미 — 예시는 Claude 전수 점검(2026-12-06)에서 실제로 문제가 된 그림들.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { josa, sceneSentence, isThinAlt, fixedLesson, unsupportedFacts } from '../src/tools/illustration-summary.js';

test('조사: 받침 유무', () => {
  assert.equal(josa('켄', '이', '가'), '이');
  assert.equal(josa('카드', '이', '가'), '가');
  assert.equal(josa('jw', '이', '가'), '가');
});

test('장면 문장: 삽화 모음은 머리말·번호를 걷고 설명 그대로 잇는다', () => {
  const r = { alt: '삽화 모음: 1. 해가 뜨기 전에 한 형제가 묵상을 하고 있습니다. 2. 해가 뜬 후에도 계속 책상에 앉아 긴 시간 기도를 하고 있습니다.' };
  assert.equal(sceneSentence(r), '해가 뜨기 전에 한 형제가 묵상을 하고 있습니다. 해가 뜬 후에도 계속 책상에 앉아 긴 시간 기도를 하고 있습니다.');
});

test('장면 문장: 이름뿐인 설명은 정해진 문장(174번 "기우치 켄")', () => {
  assert.equal(sceneSentence({ alt: '기우치 켄' }), '기우치 켄이 나오는 사진입니다.');
  assert.equal(sceneSentence({ alt: '알렉산드라 팰리스(흑백 사진)' }), '알렉산드라 팰리스가 나오는 흑백 사진입니다.');
  assert.equal(sceneSentence({ alt: '' }), null);
  assert.equal(
    sceneSentence({ alt: '삽화 모음: 1. 구스타보와 동료 학생들이 함께 찍은 학급 사진. 2. 구스타보와 에밀리아가 결혼식 케이크 옆에서 웃고 있는 모습.' }),
    '구스타보와 동료 학생들이 함께 찍은 학급 사진, 구스타보와 에밀리아가 결혼식 케이크 옆에서 웃고 있는 모습이 나오는 그림입니다.',
  );
});

test('짧은 설명 판정: 이름·사물 한 줄이고 그림 제목이 없을 때만', () => {
  assert.equal(isThinAlt({ alt: '기우치 켄' }), true);
  assert.equal(isThinAlt({ alt: '신용 카드.' }), true);
  assert.equal(isThinAlt({ alt: '데이비드 스플레인 형제가 책상에 앉아 일하는 모습' }), false);
  assert.equal(isThinAlt({ alt: '조지 라이트와 젊은 시절의 에드윈 스키너', caption: '인도에서 봉사하던 시절' }), false);
  assert.equal(fixedLesson({ article_title: '여호와께서는 나를 훈련해 주셨습니다' }), '「여호와께서는 나를 훈련해 주셨습니다」 기사에 실려 있습니다.');
});

test('검수 표시: 입력에 없는 연도·제목만 잡는다(211번 "1926년 집회")', () => {
  const r = { alt: '알렉산드라 팰리스(흑백 사진)', caption: '알렉산드라 팰리스, 런던', para_text: '1926년에 런던에서 대회가 열렸습니다.' };
  assert.deepEqual(unsupportedFacts('이 그림은 1926년 대회를 보여 줍니다.', r), []);
  assert.deepEqual(unsupportedFacts('이 그림은 1931년 「왕국 소식」 배부를 보여 줍니다.', r), ['1931', '왕국 소식']);
});
