/**
 * 삽화 색인 — 파서·검색 단위 테스트(네트워크 없음).
 * HTML 조각은 2026-12-06 wol.jw.org 「파수대」 2026년 10월호(문서 2026602) 구조를 따른다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import {
  parseFigures,
  parseParaRefs,
  splitTerms,
  scriptureKey,
  searchIllustrations,
  SCHEMA,
} from '../src/tools/illustration-index.js';

const HTML = `<html><body><article id="article" class="article document pub-w docId-2026602 pub-w26 docClass-40">
<header><p class="contextTtl"><span class="pageNum" data-no="12"></span><strong>2026년 12월 14-20일</strong></p>
<h1><strong>우리는 여호와께서 오늘날 이루시는 기적에 참여하고 있습니다</strong></h1></header>
<p><span class="parNum" data-pnum="1">1</span> 첫째 항입니다 (<a class="b" data-bid="1-1">시편 23:1</a>).</p>
<h2>놀라운 증가</h2>
<p><span class="parNum" data-pnum="3">3</span> 1914년 이후 증가했습니다 (<a class="b" data-bid="2-1">이사야 60:22</a>).</p>
<figure><img src="/ko/wol/mp/r8/lp-ko/w26/2026/598" data-img-small-src="/ko/wol/mp/r8/lp-ko/w26/2026/597" alt="삽화 모음: 증가하는 과정을 보여 주는 그래프." width="1920" height="1080">
<figcaption class="figcaption"><p>1914년 이후로 놀랍게 증가하는 기적을 보아 왔습니다 (3항 참조)</p></figcaption></figure>
<span class="pageNum" data-no="14"></span>
<h2>사랑</h2>
<p><span class="parNum" data-pnum="14">14</span> 사랑을 나타냅니다.</p>
<p><span class="parNum" data-pnum="15">15</span> 서로 돕습니다 (<a class="b" data-bid="3-1">요한복음 13:35</a>).</p>
<figure><img src="/ko/wol/mp/r8/lp-ko/w26/2026/600" alt="한 형제가 자매에게 생수병을 전달합니다." width="1200" height="451">
<figcaption class="figcaption"><p>진실한 사랑을 나타냅니다 (14, 15항 참조)<a class="fn" href="#">b</a></p></figcaption></figure>
<div class="boxSupplement"><div class="boxTtl">기도하는 법</div><div class="boxContent">
<figure><img src="/ko/wol/mp/r8/lp-ko/w26/2026/601" alt="가족이 함께 기도합니다."></figure></div></div>
<figure><img src="/ko/wol/mp/r8/lp-ko/w26/2026/598" alt="중복"></figure>
</article></body></html>`;

test('그림 제목의 항 참조를 푼다', () => {
  assert.deepEqual(parseParaRefs('놀랍게 증가 (3항 참조)'), [3]);
  assert.deepEqual(parseParaRefs('사랑 (14, 15항 참조)'), [14, 15]);
  assert.deepEqual(parseParaRefs('예 (4-6항 참조)'), [4, 5, 6]);
  assert.deepEqual(parseParaRefs('참조 없음'), []);
});

test('그림마다 주소·설명·제목·면·소제목·항·성구를 뽑는다', () => {
  const r = parseFigures(HTML);
  assert.equal(r.docid, 2026602);
  assert.equal(r.symbol, 'w');
  assert.equal(r.week, '2026년 12월 14-20일');
  assert.equal(r.figures.length, 3, '같은 그림 주소는 한 번만');

  const [a, b, c] = r.figures;
  assert.equal(a.img_src, '/ko/wol/mp/r8/lp-ko/w26/2026/598');
  assert.equal(a.img_small_src, '/ko/wol/mp/r8/lp-ko/w26/2026/597');
  assert.equal(a.page, 12);
  assert.equal(a.heading, '놀라운 증가');
  assert.equal(a.para_refs, '3');
  assert.match(a.para_text, /^3\. 1914년/);
  assert.match(a.scriptures, /60:22/);
  assert.equal(a.scripture_keys, ' 23:60 ');

  assert.equal(b.page, 14);
  assert.equal(b.caption, '진실한 사랑을 나타냅니다 (14, 15항 참조)', '각주 표시는 뺀다');
  assert.equal(b.para_refs, '14,15');
  assert.equal(b.scripture_keys, ' 43:13 ');

  assert.equal(c.in_box, 1);
  assert.equal(c.heading, '기도하는 법');
  assert.equal(c.para_refs, null);
  assert.match(c.para_text, /^15\./, '항 참조가 없으면 바로 앞 항을 맥락으로');
});

test('그림이 속한 소제목 단락 전문을 모은다', () => {
  const [a, b, c] = parseFigures(HTML).figures;
  assert.equal(a.section_heading, '놀라운 증가');
  assert.equal(a.section_paras, '3');
  assert.match(a.section_text, /^\[놀라운 증가\]\n3\. 1914년/);
  assert.doesNotMatch(a.section_text, /첫째 항/, '다른 단락은 넣지 않는다');

  assert.equal(b.section_heading, '사랑');
  assert.equal(b.section_paras, '14-15');
  assert.match(b.section_text, /14\. 사랑을 나타냅니다\.\n15\. 서로 돕습니다/);

  assert.match(c.section_text, /^\[네모 상자\] 기도하는 법/, '상자 그림은 상자 글이 먼저');
  assert.match(c.section_text, /\[사랑\]/, '상자가 놓인 단락도 함께');
});

test('항 참조가 두 단락에 걸치면 두 단락을, 소제목 바로 밑 그림은 앞뒤 단락을 모은다', () => {
  const html = `<article class="docId-1 pub-w"><h1>t</h1>
<h2>가</h2><p><span class="parNum" data-pnum="1">1</span> 하나.</p><p><span class="parNum" data-pnum="2">2</span> 둘.</p>
<h2>나</h2>
<figure><img src="/ko/wol/mp/x/1" alt="앞뒤"></figure>
<p><span class="parNum" data-pnum="3">3</span> 셋.</p>
<figure><img src="/ko/wol/mp/x/2" alt="걸침"><figcaption><p>예 (2, 3항 참조)</p></figcaption></figure>
<h2>다</h2><p><span class="parNum" data-pnum="4">4</span> 넷.</p></article>`;
  const [x, y] = parseFigures(html).figures;
  assert.equal(x.section_heading, '가 / 나');
  assert.equal(x.section_paras, '1-3');
  assert.equal(y.section_heading, '가 / 나');
  assert.doesNotMatch(y.section_text, /넷/);
});

test('번호 항이 없는 기사(체험기)는 단락의 번호 없는 본문을 모은다', () => {
  const html = `<article class="docId-2 pub-w"><header><p class="byline">글쓴이</p><h1>체험기</h1></header>
<div class="bodyTxt"><p>어린 시절 이야기.</p>
<h2>어려운 때가 오다</h2><p>금지령이 내려졌습니다.</p>
<div class="south_center"><figure><img src="/ko/wol/mp/x/9" alt="순회"><figcaption><p>1990년대 순회 활동</p></figcaption></figure></div>
<p>주말마다 방문했습니다.</p>
<h2>기쁨</h2><p>다른 단락.</p></div></article>`;
  const [f] = parseFigures(html).figures;
  assert.equal(f.section_heading, '어려운 때가 오다');
  assert.equal(f.section_paras, null);
  assert.equal(f.section_text, '[어려운 때가 오다]\n금지령이 내려졌습니다.\n주말마다 방문했습니다.');
});

test('그림 제목이 뒤쪽 항을 가리켜도 그 단락을 모은다', () => {
  const html = `<article class="docId-3 pub-w"><h1>t</h1>
<h2>가</h2><p><span class="parNum" data-pnum="1">1</span> 하나.</p>
<figure><img src="/ko/wol/mp/x/5" alt="앞서 나온 그림"><figcaption><p>예 (2, 3항 참조)</p></figcaption></figure>
<p><span class="parNum" data-pnum="2">2</span> 둘.</p>
<h2>나</h2><p><span class="parNum" data-pnum="3">3</span> 셋.</p></article>`;
  const [f] = parseFigures(html).figures;
  assert.equal(f.section_heading, '가 / 나');
  assert.equal(f.section_paras, '1-3');
});

test('새 열이 없는 옛 DB(읽기 전용)에서도 검색된다', () => {
  const db = new Database(':memory:');
  db.exec(SCHEMA.replace(/\s+section_\w+\s+TEXT,[^\n]*\n/g, '\n'));
  db.prepare(`INSERT INTO illustrations (img_src, docid, doc_url, alt, keywords) VALUES ('/a', 1, 'u', '기도하는 가족', '기도')`).run();
  assert.equal(searchIllustrations(db, { query: '기도 가족' })[0].img_src, '/a');
});

test('머리 그림 뒤에 바로 소제목이 오면(배부용 「파수대」) 뒤 단락을 모은다', () => {
  const html = `<article class="docId-2026003 pub-wp26"><header><div class="north_center"><figure><img src="/ko/wol/mp/x/7" alt="지도자들"></figure></div><h1>t</h1></header>
<div class="bodyTxt"><h2>어떤 사람들은 그렇게 생각합니다</h2><p>정부가 평화를 원합니다.</p>
<h2>한번 생각해 보세요</h2><p>다른 단락.</p></div>
<div class="groupFootnote"><div class="fn-ref"><p>a 각주</p></div></div></article>`;
  const [f] = parseFigures(html).figures;
  assert.equal(f.section_heading, '어떤 사람들은 그렇게 생각합니다');
  assert.equal(f.section_text, '[어떤 사람들은 그렇게 생각합니다]\n정부가 평화를 원합니다.');
});

test('옛 DB 에 소제목 단락 열을 붙인다', async () => {
  const { openIndex } = await import('../src/tools/illustration-index.js');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const file = `${mkdtempSync(`${tmpdir()}/illus-`)}/old.db`;
  const old = new Database(file);
  const oldSchema = SCHEMA.replace(/\s+section_\w+\s+TEXT,[^\n]*\n/g, '\n');
  assert.doesNotMatch(oldSchema, /section_/);
  old.exec(oldSchema);
  old.close();
  const db = openIndex(file, { readonly: false });
  const cols = db.prepare("SELECT name FROM pragma_table_info('illustrations')").all().map((c) => c.name);
  assert.ok(['section_heading', 'section_paras', 'section_text', 'section_summary'].every((c) => cols.includes(c)));
  db.close();
});

test('검색어를 나눈다', () => {
  assert.deepEqual(splitTerms('감사 기도, 가족'), ['감사', '기도', '가족']);
});

test('성구 검색 키', () => {
  assert.equal(scriptureKey('시편 23'), ' 19:23 ');
  assert.equal(scriptureKey('요한복음 13:35'), ' 43:13 ');
});

function memDb() {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  const ins = db.prepare(`INSERT INTO illustrations (img_src, docid, doc_url, pub_symbol, issue, article_title, alt, caption, keywords, scripture_keys)
    VALUES (?, 1, 'u', 'w', ?, ?, ?, ?, ?, ?)`);
  ins.run('/a', '2026-01', '기사 A', '가족이 함께 기도합니다', '기도', '기도, 가족 숭배', ' 19:23 ');
  ins.run('/b', '2026-05', '기사 B', '형제가 감사 카드를 씁니다', '감사를 표현하십시오', '감사', ' 43:13 ');
  ins.run('/c', '2026-06', '기사 C', '청소년이 학교에서 증거합니다', '용기', '청소년, 용기', null);
  return db;
}

test('주제어 검색은 가중치 순으로', () => {
  const db = memDb();
  const rows = searchIllustrations(db, { query: '감사' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].img_src, '/b');
  const two = searchIllustrations(db, { query: '기도 용기' });
  assert.deepEqual(two.map((r) => r.img_src).sort(), ['/a', '/c']);
});

test('성구·호 조건으로 좁힌다', () => {
  const db = memDb();
  assert.deepEqual(searchIllustrations(db, { scripture: '시편 23:4' }).map((r) => r.img_src), ['/a']);
  assert.deepEqual(searchIllustrations(db, { query: '기도 용기', since: '2026-06' }).map((r) => r.img_src), ['/c']);
});

test('여러 낱말 검색은 맞은 낱말 수가 먼저', () => {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  const ins = db.prepare(`INSERT INTO illustrations (img_src, docid, doc_url, alt, caption, keywords) VALUES (?, 1, 'u', ?, ?, ?)`);
  ins.run('/guard', '튜닉을 입은 근위병', '근위병 근위병', '근위병, 로마, 병사');
  ins.run('/sick', '병상의 자매', '병을 인내하는 자매', '인내');
  assert.equal(searchIllustrations(db, { query: '병 인내' })[0].img_src, '/sick');
});

test('한자·영어가 섞인 LLM 출력을 잡는다', async () => {
  const { hasForeignScript } = await import('../src/tools/illustration-index.js');
  assert.equal(hasForeignScript('지도, 航海, 원칙'), true);
  assert.equal(hasForeignScript('도덕적 bend 를'), true);
  assert.equal(hasForeignScript('JW 방송, 감사, 시 23:4'), false);
});

test('첫 판 sources(언어 열 없음)를 언어별 키로 옮기고 data 폴더를 만든다', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { openIndex } = await import('../src/tools/illustration-index.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'illus-'));
  const dbPath = path.join(dir, 'nested', 'illustrations.db');
  const old = new Database((await import('node:fs')).mkdirSync(path.dirname(dbPath), { recursive: true }) && dbPath);
  old.exec('CREATE TABLE sources (docid INTEGER PRIMARY KEY, pub_symbol TEXT, pub_label TEXT, issue TEXT, title TEXT, figures INTEGER, fetched_at TEXT)');
  old.prepare("INSERT INTO sources VALUES (2026601, 'w', 'x', '2026-10', 't', 3, '2026-12-06')").run();
  old.close();
  const db = openIndex(dbPath, { readonly: false });
  assert.deepEqual(db.prepare('SELECT docid, lang FROM sources').all(), [{ docid: 2026601, lang: 'KO' }]);
  db.prepare("INSERT INTO sources (docid, lang) VALUES (2026601, 'E')").run();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sources').get().n, 2, '같은 문서 번호도 언어가 다르면 따로');
  db.close();
  const fresh = openIndex(path.join(dir, 'a', 'b', 'new.db'), { readonly: false });
  assert.ok(fresh);
  fresh.close();
  rmSync(dir, { recursive: true, force: true });
});

// ── 전수 점검(2026-12-06)에서 찾은 섞임을 코드로 막는 장치 ──
import { groundPeople, hasForeignScript as hfs } from '../src/tools/illustration-index.js';

test('인물: 그림 설명·제목에 없는 이름은 뺀다', () => {
  const r = { alt: '요나단이 사울 앞에서 다윗을 변호합니다.', article_title: '존중심' };
  assert.deepEqual(groundPeople(r, ['요나단', '사울', '한나', '바울']), ['요나단', '사울']);
});

test('인물: 그림 설명이 비면 그림이 가리키는 항에 나오는 이름은 남긴다', () => {
  const r = { caption: '여호와께서는 자신의 친구들을 잊지 않으십니다 (8-9항 참조)', para_text: '아브라함과 다윗과 한나는…', section_text: '… 바울 …' };
  assert.deepEqual(groundPeople(r, ['아브라함', '다윗', '한나', '바울']), ['아브라함', '다윗', '한나']);
});

test('외국 문자: 베트남 문자가 섞인 낱말을 잡는다', () => {
  assert.equal(hfs('cảnh계하는 내용'), true);
  assert.equal(hfs('경계하는 내용'), false);
});

test('외국 문자: jw.org 표기는 섞임으로 보지 않는다', () => {
  assert.equal(hfs('jw.org의 「돈에 대한 올바른 생각」 기사를 보여 줍니다.'), false);
  assert.equal(hfs('jw.org 에서 hello 를'), true);
});
