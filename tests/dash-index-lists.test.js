/**
 * 대시보드 색인 목록(/api/dash/illustrations · /videos) — 임시 DB 로 필터·쪽·선택지를 확인한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openIndex } from '../src/tools/illustration-index.js';
import { openVideoIndex } from '../src/tools/video-index.js';
import { listIllustrations, listVideos, videoSegments, illustrationImage } from '../src/dash/index-lists.js';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jw-lists-'));
  const ip = path.join(dir, 'illustrations.db');
  const vp = path.join(dir, 'videos.db');
  const idb = openIndex(ip, { readonly: false });
  const ins = idb.prepare(`INSERT INTO illustrations (img_src, img_small_src, pub_symbol, pub_label, issue, docid, doc_url, article_title, page, alt, summary, keywords, section_heading, section_summary, tags, people)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run('/ko/wol/mp/a/1', '/ko/wol/mp/a/1s', 'w', '「파수대」 2026년 10월호', '2026-10', 1, '/ko/wol/d/r8/lp-ko/1', '기도의 힘', 3, '형제가 기도합니다', '기도 장면', '기도, 묵상', '기도할 때', '기도 요점', '|기도|청소년|', '|다윗|');
  ins.run('/ko/wol/mp/a/2', null, 'w', '「파수대」 2026년 10월호', '2026-10', 1, '/ko/wol/d/r8/lp-ko/1', '기도의 힘', 5, '가족이 함께 성경을 읽습니다', '가족 숭배', '가족', null, null, '|가족 숭배|', null);
  ins.run('/ko/wol/mp/b/3', null, 'g', '「깨어라!」 2025년 제1호', '2025-01', 2, '/ko/wol/d/r8/lp-ko/2', '스트레스', 1, '청년이 걱정합니다', '걱정', '걱정, 청소년', null, null, '|청소년|', null);
  idb.close();

  const vdb = openVideoIndex(vp, { readonly: false });
  const v = vdb.prepare(`INSERT INTO videos (lank, title, source, source_label, first_published, duration, url, segments) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  v.run('L1', '2026년 월간 방송 11월', 'monthly', '월간 JW 방송', '2026-11-01', 3600, 'https://www.jw.org/finder?lank=L1', 2);
  v.run('L2', '용기를 내다', 'lff', '「행복한 삶」 동영상', '2024-01-01', 300, 'https://www.jw.org/finder?lank=L2', 1);
  const s = vdb.prepare(`INSERT INTO video_segments (video_id, seq, start_sec, end_sec, text, summary, keywords, is_experience) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  s.run(1, 0, 0, 600, '자막', '봉사 소식', '봉사', 0);
  s.run(1, 1, 600, 1500, '자막', '박해를 견딘 형제의 경험', '박해, 인내', 1);
  s.run(2, 0, 0, 300, '자막', '용기를 내어 전파한 청소년', '용기, 청소년', 1);
  vdb.close();
  return { ip, vp };
}

test('삽화 목록은 최신 호부터, 쪽 단위로 돌려준다', () => {
  const { ip } = fixture();
  const r = listIllustrations({ size: 2 }, { dbPath: ip });
  assert.equal(r.total, 3);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].issue, '2026-10');
  assert.equal(r.items[0].image, 'https://wol.jw.org/ko/wol/mp/a/1s', '작은 그림을 우선하고 절대 주소로');
  assert.deepEqual(r.items[0].tags, ['기도', '청소년']);
  assert.deepEqual(r.items[0].keywords, ['기도', '묵상'], '쉼표 구분 주제어는 배열로 나눈다');
  const p2 = listIllustrations({ size: 2, page: 2 }, { dbPath: ip });
  assert.equal(p2.items.length, 1);
  assert.equal(p2.items[0].pub, 'g');
});

test('삽화 필터: 낱말은 모두 맞아야 하고, 태그·인물·출판물·연도로 좁힌다', () => {
  const { ip } = fixture();
  assert.equal(listIllustrations({ q: '기도 묵상' }, { dbPath: ip }).total, 1);
  assert.equal(listIllustrations({ q: '기도 걱정' }, { dbPath: ip }).total, 0);
  assert.equal(listIllustrations({ tag: '청소년' }, { dbPath: ip }).total, 2);
  assert.equal(listIllustrations({ person: '다윗' }, { dbPath: ip }).total, 1);
  assert.equal(listIllustrations({ pub: 'g' }, { dbPath: ip }).total, 1);
  assert.equal(listIllustrations({ issue: '2025' }, { dbPath: ip }).total, 1);
  assert.equal(listIllustrations({ q: '%' }, { dbPath: ip }).total, 3, '와일드카드 문자는 지운다');
});

test('삽화 선택지: 출판물·연도·축별 태그·인물 수', () => {
  const { ip } = fixture();
  const f = listIllustrations({ tag: '가족 숭배' }, { dbPath: ip }).facets;
  assert.deepEqual(f.pubs.map((p) => p.pub), ['w', 'g']);
  assert.deepEqual(f.years.map((y) => y.year), ['2026', '2025']);
  const all = f.tag_axes.flatMap((a) => a.tags);
  assert.equal(all.find((t) => t.tag === '청소년').n, 2, '선택지는 필터와 무관한 전체 분포');
  assert.deepEqual(f.people, [{ name: '다윗', n: 1 }]);
});

test('색인 DB 가 없으면 available=false 로 빈 목록', () => {
  const r = listIllustrations({}, { dbPath: path.join(os.tmpdir(), 'none-' + Date.now() + '.db') });
  assert.equal(r.available, false);
  assert.deepEqual(r.items, []);
});

test('동영상 목록: 경험담 구간 수·요약 구간 수, 검색은 구간 단위', () => {
  const { vp } = fixture();
  const all = listVideos({}, { dbPath: vp });
  assert.equal(all.total, 2);
  assert.equal(all.items[0].title, '2026년 월간 방송 11월');
  assert.equal(all.items[0].experiences, 1);
  assert.equal(all.items[0].duration, '1:00:00');
  assert.equal(all.items[0].hits, null);

  const hit = listVideos({ q: '박해 인내' }, { dbPath: vp });
  assert.equal(hit.total, 1);
  assert.equal(hit.items[0].hits, 1);
  assert.equal(listVideos({ q: '봉사 박해' }, { dbPath: vp }).total, 0, '두 낱말이 한 구간에 있어야 맞는다');
  assert.equal(listVideos({ q: '청소년', experience: '1' }, { dbPath: vp }).total, 1);
  assert.equal(listVideos({ source: 'lff' }, { dbPath: vp }).total, 1);
  assert.ok(all.facets.sources.some((s) => s.source === 'monthly'));
});

test('동영상 구간: 시각·경험담·맞은 구간 표시, 없는 id 는 not_found', () => {
  const { vp } = fixture();
  const r = videoSegments(1, { q: '박해' }, { dbPath: vp });
  assert.equal(r.segments.length, 2);
  assert.equal(r.segments[1].start, '10:00');
  assert.equal(r.segments[1].experience, true);
  assert.deepEqual(r.segments.map((s) => s.matched), [false, true]);
  assert.equal(videoSegments(99, {}, { dbPath: vp }).error, 'not_found');
  // 목록에서 제목 낱말로 맞았으면 상세에서도 맞은 구간이 있어야 한다.
  assert.equal(listVideos({ q: '월간 박해' }, { dbPath: vp }).items[0].hits, 1);
  assert.deepEqual(videoSegments(1, { q: '월간 박해' }, { dbPath: vp }).segments.map((s) => s.matched), [false, true]);
});

test('삽화 그림은 DB 의 wol 경로로만 받아 넘기고, 이미지가 아니면 502', async () => {
  const { ip } = fixture();
  const seen = [];
  const ok = (type) => async (url) => { seen.push(url); return { ok: true, status: 200, headers: new Map([['content-type', type]]), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }; };
  const r = await illustrationImage(1, {}, { dbPath: ip, fetcher: ok('image/jpeg') });
  assert.equal(r.type, 'image/jpeg');
  assert.equal(r.buf.length, 3);
  assert.deepEqual(seen, ['https://wol.jw.org/ko/wol/mp/a/1']);
  const bad = await illustrationImage(2, {}, { dbPath: ip, fetcher: ok('text/html') });
  assert.equal(bad.status, 502);
  assert.equal((await illustrationImage(999, {}, { dbPath: ip, fetcher: ok('image/jpeg') })).status, 404);
});
