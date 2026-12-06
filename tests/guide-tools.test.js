/**
 * 개인 정리 지침 도구(guide_*) — 임시 폴더의 픽스처 md 로 네트워크 없이 돈다.
 *
 * 핵심 계약: (1) 모든 응답에 "jw.org 원문 아님" 머리말, (2) 폴더 밖 파일을 읽지 않음,
 * (3) 파일을 더하면 재시작 없이 목록에 나타남, (4) 저장소에 지침 파일이 없음.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { callTool } from '../src/tools/registry.js';
import { GUIDE_HEADER, parseGuide, extractPart, normalizeKey } from '../src/tools/guide-tools.js';

const dir = mkdtempSync(join(tmpdir(), 'guides-'));
for (const sub of ['common', 'assignments', 'talks']) mkdirSync(join(dir, sub));
writeFileSync(join(dir, 'common', 'checklist.md'), `---
id: checklist
title: 원고 점검표
aliases: [점검표, 체크리스트]
summary: 작성 후 점검
order: 9
---
# 원고 점검표

## 구성
- 목적이 분명한가

## 성경
- 성구를 소개했는가

### 세부
- 적용했는가

## 시간
- 시간 표기
`);
writeFileSync(join(dir, 'common', 'core.md'), `---
id: core
title: 핵심 원칙
order: 1
---
# 핵심
본문
`);
writeFileSync(join(dir, 'assignments', 'treasures.md'), `---
id: treasures
title: 성경에 담긴 보물 (10분)
aliases: 보물, 성경에 담긴 보물
---
템플릿 본문
`);
writeFileSync(join(dir, 'secret.md'), '바깥 파일');
process.env.JW_GUIDES_DIR = dir;

const call = (name, args = {}) => callTool({ params: { name, arguments: args } });

test('guide_list 는 세 분류를 보여 주고 머리말이 붙는다', async () => {
  const r = await call('guide_list');
  assert.notEqual(r.isError, true);
  const t = r.content[0].text;
  assert.ok(t.startsWith(GUIDE_HEADER));
  assert.match(t, /공통 지침/);
  assert.match(t, /core: 핵심 원칙/);
  assert.match(t, /treasures: 성경에 담긴 보물/);
  assert.match(t, /연설 지침: 등록된 파일 없음/);
  // order 가 작은 것이 먼저
  assert.ok(t.indexOf('core:') < t.indexOf('checklist:'));
});

test('별칭·공백 무시로 찾는다', async () => {
  const r = await call('guide_assignment', { name: '성경에담긴 보물' });
  assert.notEqual(r.isError, true);
  assert.match(r.content[0].text, /템플릿 본문/);
  const r2 = await call('guide_common', { name: '체크리스트' });
  assert.match(r2.content[0].text, /목적이 분명한가/);
});

test('part 는 ## 절과 그 아래 ### 를 함께 돌려준다', async () => {
  const r = await call('guide_common', { name: 'checklist', part: '성경' });
  const t = r.content[0].text;
  assert.match(t, /성구를 소개했는가/);
  assert.match(t, /적용했는가/);
  assert.doesNotMatch(t, /시간 표기/);
});

test('없는 이름은 목록과 함께 isError', async () => {
  const r = await call('guide_talk', { name: '공개 강연' });
  assert.equal(r.isError, true);
  assert.ok(r.content[0].text.startsWith(GUIDE_HEADER));
});

test('경로 조작으로 폴더 밖 파일을 읽지 못한다', async () => {
  for (const name of ['../secret', '../secret.md', '/etc/passwd', '..']) {
    const r = await call('guide_common', { name });
    assert.doesNotMatch(r.content[0].text, /바깥 파일|root:/);
  }
});

test('파일을 더하면 재시작 없이 나타난다', async () => {
  writeFileSync(join(dir, 'talks', 'funeral.md'), '---\nid: funeral\ntitle: 장례 연설\n---\n위로');
  const r = await call('guide_talk', { name: '장례' });
  assert.match(r.content[0].text, /위로/);
});

test('폴더가 없으면 안내 오류', async () => {
  process.env.JW_GUIDES_DIR = join(dir, 'nope');
  try {
    const r = await call('guide_list');
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /GUIDES\.md/);
  } finally {
    process.env.JW_GUIDES_DIR = dir;
  }
});

test('파서 단위', () => {
  const g = parseGuide('# 제목만\n본문', 'x');
  assert.equal(g.id, 'x');
  assert.equal(g.title, '제목만');
  assert.equal(extractPart('## 가\n1\n## 나\n2', '없음'), null);
  assert.equal(normalizeKey('「성경」 안내서 (gwt)'), '성경안내서gwt');
});

test('저장소에 지침 본문 파일을 커밋하지 않는다 (공개 저장소)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  assert.equal(existsSync(join(root, 'guides')), false);
});

// ---------------------------------------------------------------------------
// guide_update — 관리자 전용 쓰기
// ---------------------------------------------------------------------------
import { readFileSync, readdirSync } from 'node:fs';
import { toolsFor } from '../src/tools/registry.js';
import { replacePart } from '../src/tools/guide-tools.js';

const admin = { principal: { role: 'admin', email: 'a@x' } };
const user = { principal: { role: 'user', email: 'u@x' } };
const upd = (args, ctx) => callTool({ params: { name: 'guide_update', arguments: args } }, ctx);

test('일반 계정에는 guide_update 가 보이지도, 실행되지도 않는다', async () => {
  assert.equal(toolsFor(user).some((t) => t.name === 'guide_update'), false);
  assert.equal(toolsFor(admin).some((t) => t.name === 'guide_update'), true);
  assert.equal(toolsFor({ local: true }).some((t) => t.name === 'guide_update'), true);
  const r = await upd({ category: 'common', action: 'append', name: 'core', content: 'x', reason: 'r' }, user);
  assert.equal(r.isError, true);
  const r2 = await upd({ category: 'common', action: 'append', name: 'core', content: 'x', reason: 'r' });
  assert.equal(r2.isError, true, 'principal 없는 HTTP 호출도 거부');
});

test('create → replace_part → restore', async () => {
  let r = await upd({ category: 'talk', action: 'create', id: 'public-talk', title: '공개 강연', aliases: ['강연'],
    content: '## 골자\n옛 내용\n\n## 시간\n30분', reason: '신설' }, admin);
  assert.notEqual(r.isError, true, r.content[0].text);
  r = await call('guide_talk', { name: '강연' });
  assert.match(r.content[0].text, /옛 내용/);

  r = await upd({ category: 'talk', action: 'replace_part', name: '공개 강연', part: '골자',
    content: '## 골자\n새 내용', reason: '갱신' }, admin);
  assert.notEqual(r.isError, true, r.content[0].text);
  const now = readFileSync(join(dir, 'talks', 'public-talk.md'), 'utf8');
  assert.match(now, /새 내용/);
  assert.match(now, /## 시간\n30분/, '다른 절은 그대로');
  assert.match(now, /aliases: \[강연\]/, '머리말 유지');

  r = await upd({ category: 'talk', action: 'restore', name: 'public-talk', reason: '되돌림' }, admin);
  assert.notEqual(r.isError, true, r.content[0].text);
  assert.match(readFileSync(join(dir, 'talks', 'public-talk.md'), 'utf8'), /옛 내용/);
  assert.match(readFileSync(join(dir, '.history', 'log.tsv'), 'utf8'), /talk\tpublic-talk\trestore/);
});

test('경로 조작 id 와 reason 누락은 거부', async () => {
  for (const id of ['../x', 'a/b', '..', '']) {
    const r = await upd({ category: 'common', action: 'create', id, content: 'x', reason: 'r' }, admin);
    assert.equal(r.isError, true, id);
  }
  const r = await upd({ category: 'common', action: 'append', name: 'core', content: 'x' }, admin);
  assert.equal(r.isError, true);
  assert.equal(readdirSync(dir).includes('x.md'), false);
});

test('백업은 파일당 HISTORY_KEEP 개까지만', async () => {
  const { HISTORY_KEEP } = await import('../src/tools/guide-tools.js');
  for (let i = 0; i < HISTORY_KEEP + 3; i++) {
    await upd({ category: 'common', action: 'append', name: 'core', content: `줄 ${i}`, reason: 'r' }, { local: true });
  }
  const n = readdirSync(join(dir, '.history', 'common')).filter((f) => f.startsWith('core.')).length;
  assert.ok(n <= HISTORY_KEEP, `백업 ${n}개`);
});

test('replacePart 는 같은 수준 다음 제목 전까지만 바꾼다', () => {
  const out = replacePart('## 가\n1\n### 가-1\n2\n## 나\n3', '가', '## 가\nX');
  assert.equal(out, '## 가\nX\n\n## 나\n3');
});

test('코드 울타리 안의 ## 는 절로 보지 않는다 (replace_part·extract)', () => {
  const body = '## 템플릿\n```\n## 서론\n예시\n```\n\n## 서론\n진짜\n\n## 결론\n끝';
  assert.equal(replacePart(body, '서론', '## 서론\n새것'), '## 템플릿\n```\n## 서론\n예시\n```\n\n## 서론\n새것\n\n## 결론\n끝');
  assert.equal(extractPart(body, '서론'), '## 서론\n진짜');
});

test('여러 절에 걸리는 part 는 쓰기에서 거부, 정확한 제목은 우선', () => {
  const body = '## 서론 점검표\nA\n\n## 서론\nB';
  assert.equal(replacePart(body, '서론', '## 서론\nX'), '## 서론 점검표\nA\n\n## 서론\nX\n');
  assert.throws(() => replacePart('## 서론 하나\n1\n## 서론 둘\n2', '서론', '## x'), /여럿/);
});

test('append+part 는 그 절 하나 끝에 붙인다', async () => {
  await upd({ category: 'common', action: 'create', id: 'amb', content: '## 서론 점검표\nA\n\n## 서론\nB', reason: 'r' }, admin);
  const r = await upd({ category: 'common', action: 'append', name: 'amb', part: '서론', content: 'C', reason: 'r' }, admin);
  assert.notEqual(r.isError, true, r.content[0].text);
  const t = readFileSync(join(dir, 'common', 'amb.md'), 'utf8');
  assert.match(t, /## 서론 점검표\nA\n\n## 서론\nB\nC/);
  assert.equal((t.match(/서론 점검표/g) || []).length, 1);
});

test('같은 밀리초 연속 갱신도 백업이 겹치지 않는다', async () => {
  const before = readdirSync(join(dir, '.history', 'common')).filter((f) => f.startsWith('amb.')).length;
  await Promise.all([1, 2, 3].map((i) =>
    upd({ category: 'common', action: 'append', name: 'amb', content: `n${i}`, reason: 'r' }, admin)));
  const after = readdirSync(join(dir, '.history', 'common')).filter((f) => f.startsWith('amb.')).length;
  assert.equal(after - before, 3);
});
