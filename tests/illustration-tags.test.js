/** 삽화 태그 — 목록 정규화·저장 형식·태그 필터(네트워크 없음). */

import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { ALL_TAGS, TAG_AXES, normalizeTag, encodeTags, encodePeople, decodeTags } from '../src/tools/illustration-tags.js';
import { SCHEMA, searchIllustrations, parseTagFilter, tagCounts, renderTagList } from '../src/tools/illustration-index.js';

test('태그 목록은 6개 축 88개이고 겹치지 않는다', () => {
  assert.deepEqual(Object.keys(TAG_AXES), ['대상', '상황', '활동', '성품·가르침', '교리·성경 주제', '그림 종류']);
  assert.equal(ALL_TAGS.length, 88);
  assert.equal(new Set(ALL_TAGS).size, ALL_TAGS.length);
});

test('다른 말은 목록 태그로 바꾸고 모르는 말은 버린다', () => {
  assert.equal(normalizeTag('참을성'), '인내');
  assert.equal(normalizeTag('가정 예배'), '가족 숭배');
  assert.equal(normalizeTag('병 장애'), '병·장애');
  assert.equal(normalizeTag('우주여행'), null);
  assert.equal(encodeTags(['청소년', '참을성', '우주여행', '인내']), '|청소년|인내|');
  assert.equal(encodeTags(['우주여행']), null);
  assert.equal(encodePeople(['다윗', '용기', '아주 긴 설명이 붙은 인물 이름 문장입니다', '한나']), '|다윗|한나|');
  assert.deepEqual(decodeTags('|다윗|한나|'), ['다윗', '한나']);
});

function db() {
  const d = new Database(':memory:');
  d.exec(SCHEMA);
  const ins = d.prepare(`INSERT INTO illustrations (img_src, docid, doc_url, alt, tags, people) VALUES (?, 1, 'u', ?, ?, ?)`);
  ins.run('/a', '청소년이 학교에서 증거', '|청소년|용기|비공식 증거|현대 장면|', null);
  ins.run('/b', '다윗과 골리앗', '|용기|믿음|성경 장면|', '|다윗|골리앗|');
  ins.run('/c', '연로한 자매의 기도', '|연로자|기도|현대 장면|', null);
  return d;
}

test('태그 필터는 모두 맞는 그림만, 인물 필터는 이름 그대로', () => {
  const d = db();
  assert.deepEqual(searchIllustrations(d, { tags: '용기' }).map((r) => r.img_src).sort(), ['/a', '/b']);
  assert.deepEqual(searchIllustrations(d, { tags: ['용기', '현대 장면'] }).map((r) => r.img_src), ['/a']);
  assert.deepEqual(searchIllustrations(d, { people: '다윗' }).map((r) => r.img_src), ['/b']);
  assert.deepEqual(searchIllustrations(d, { query: '기도', tags: '연로자' }).map((r) => r.img_src), ['/c']);
});

test('목록에 없는 태그로 거르면 알려 준다', () => {
  assert.throws(() => parseTagFilter('우주여행'), /목록에 없는 태그/);
  assert.deepEqual(parseTagFilter('참을성, 청소년'), ['인내', '청소년']);
});

test('태그 목록 보기는 축별 그림 수를 센다', () => {
  const text = renderTagList(tagCounts(db()));
  assert.match(text, /그림 3개 중 3개에 태그/);
  assert.match(text, /용기\(2\)/);
  assert.match(text, /다윗\(1\)/);
});
