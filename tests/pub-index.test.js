/** 「색인」 조회 — 주제 문서 파싱·거르기·주제 찾기(네트워크 없음). HTML 은 2026-12-06 "겸손"(1200272810) 구조. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseSubject, filterSubject, findSubjects, citationYear, renderSubject } from '../src/tools/pub-index.js';
import { isCitationUrl } from '../src/tools/wol-document.js';

const HTML = `<html><body><article class="article document docId-1200272810 pub-dx86-26 docClass-3">
<p class="st"><strong>겸손</strong></p>
<p class="sa">(또한 참조 <a class="it" href="/ko/wol/tc/r8/lp-ko/1200272810/0">겸허[정숙, 수수함]</a>; <a class="it" href="/ko/wol/tc/r8/lp-ko/1200272810/1">온유</a>)</p>
<p class="sa"><strong>(유의 중간 제목:</strong> <a class="it" href="/ko/wol/d/r8/lp-ko/1200272810#h=101"><strong>성경에 나오는 본</strong></a><strong>)</strong></p>
<p class="su">가정에서:</p>
<p class="sv">가장: <a href="/ko/wol/pc/r8/lp-ko/1200272810/0/0">파21.02 4-5</a></p>
<p class="su">강함: <a href="/ko/wol/pc/r8/lp-ko/1200272810/1/0">파07 11/1 6;</a><a href="/ko/wol/pc/r8/lp-ko/1200272810/1/2"> 깨 07/3 21</a></p>
<p class="su">거짓 겸손: <a href="/ko/wol/pc/r8/lp-ko/1200272810/2/0">그리성 26;</a><a href="/ko/wol/pc/r8/lp-ko/1200272810/2/2"> 파19.09 2-3;</a><a href="/ko/wol/pc/r8/lp-ko/1200272810/2/4"> 통-1 113</a></p>
<p class="su">겸손을 가르침:</p>
<p class="sv">자녀에게: <a href="/ko/wol/pc/r8/lp-ko/1200272810/5/0">깨19.2 6-7;</a><a href="/ko/wol/pc/r8/lp-ko/1200272810/5/4"> 파15 11/15 5-6,</a><a href="/ko/wol/pc/r8/lp-ko/1200272810/5/6"> 10-11;</a><a href="/ko/wol/pc/r8/lp-ko/1200272810/5/8"> 파96 5/15 13</a></p>
<p class="su">길러 나감: <a href="/ko/wol/pc/r8/lp-ko/1200272810/19/0">파25.03 10-11;</a><a href="/ko/wol/pc/r8/lp-ko/1200272810/19/2"> 집교20.07 8</a></p>
<p class="sb"></p>
<p class="ss">성경에 나오는 본</p>
<p class="su">기드온: <a href="/ko/wol/pc/r8/lp-ko/1200272810/40/0">파17.01 21</a></p>
</article></body></html>`;

test('출처의 연도를 읽는다(정기 간행물만)', () => {
  assert.equal(citationYear('파21.02 4-5'), 2021);
  assert.equal(citationYear('파07 11/1 6'), 2007);
  assert.equal(citationYear('깨 07/3 21'), 2007);
  assert.equal(citationYear('깨19.2 6-7'), 2019);
  assert.equal(citationYear('파96 5/15 13'), 1996);
  assert.equal(citationYear('집교20.07 8'), 2020);
  assert.equal(citationYear('그리성 26'), null);
  assert.equal(citationYear('통-1 113'), null);
});

test('주제 문서를 소주제·출처로 나눈다', () => {
  const s = parseSubject(HTML);
  assert.equal(s.title, '겸손');
  assert.equal(s.docid, 1200272810);
  assert.deepEqual(s.see_also, ['겸허[정숙, 수수함]', '온유']);
  const paths = s.entries.map((e) => e.path);
  assert.deepEqual(paths, ['가정에서 › 가장', '강함', '거짓 겸손', '겸손을 가르침 › 자녀에게', '길러 나감', '성경에 나오는 본 › 기드온']);
  const kids = s.entries[3].citations;
  assert.deepEqual(kids.map((c) => c.text), ['깨19.2 6-7', '파15 11/15 5-6', '파15 11/15 10-11', '파96 5/15 13'], '면만 오는 조각은 앞 출처의 호를 물려받는다');
  assert.equal(kids[2].href, '/ko/wol/pc/r8/lp-ko/1200272810/5/6', '조각의 링크(다른 기사일 수 있음)는 따로 둔다');
  assert.equal(kids[2].year, 2015);
  assert.equal(kids[0].href, '/ko/wol/pc/r8/lp-ko/1200272810/5/0');
});

test('연도·소주제로 거르고, 서적 출처는 연도 거르기에서 남긴다', () => {
  const s = filterSubject(parseSubject(HTML), { since: 2019 });
  const byPath = Object.fromEntries(s.entries.map((e) => [e.path, e.citations.map((c) => c.text)]));
  assert.deepEqual(byPath['거짓 겸손'], ['그리성 26', '파19.09 2-3', '통-1 113']);
  assert.equal(byPath['강함'], undefined, '2007년 출처만 있던 소주제는 빠진다');
  const f = filterSubject(parseSubject(HTML), { filter: '자녀' });
  assert.deepEqual(f.entries.map((e) => e.path), ['겸손을 가르침 › 자녀에게']);
  assert.match(renderSubject(f, { filter: '자녀' }), /get_wol_document/);
});

test('주제 이름은 똑같은 것 → 시작 → 포함 순으로 찾는다', () => {
  const subjects = [{ name: '기도', docid: 1 }, { name: '기도, 찬양, 증언 집회', docid: 2 }, { name: '감사 기도', docid: 3 }];
  assert.deepEqual(findSubjects(subjects, '기도').map((s) => s.docid), [1]);
  assert.deepEqual(findSubjects(subjects, '기도,').map((s) => s.docid), [2]);
  assert.deepEqual(findSubjects(subjects, '찬양').map((s) => s.docid), [2]);
  const yth = [{ name: '청소년 범죄', docid: 5 }, { name: '청소년(기)(젊은이)', docid: 4 }, { name: '십 대 청소년', docid: 6 }];
  assert.deepEqual(findSubjects(yth, '청소년').map((s) => s.docid), [4], '괄호를 뗀 이름이 같으면 그것');
});

test('색인 출처 링크를 알아본다', () => {
  assert.equal(isCitationUrl('/ko/wol/pc/r8/lp-ko/1200272810/19/0'), true);
  assert.equal(isCitationUrl('https://wol.jw.org/ko/wol/pc/r8/lp-ko/1200272810/19/0'), true);
  assert.equal(isCitationUrl('https://wol.jw.org/ko/wol/d/r8/lp-ko/2025321'), false);
});
