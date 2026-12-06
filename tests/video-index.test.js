/** 동영상 자막 색인 — 자막 파서·구간·검색 단위 테스트(네트워크 없음). */
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { parseVtt, chunkCues, fmtTime, searchVideos, SCHEMA } from '../src/tools/video-index.js';

const VTT = `WEBVTT

00:00:01.146 --> 00:00:05.025 line:90% position:50% align:center
JW 방송에 오신 것을 환영합니다.

00:00:05.025 --> 00:01:12.032 line:90% position:50% align:center
이번 달에는 <i>감사</i>에 관해
알아보겠습니다.

01:02:03.000 --> 01:02:05.500
끝입니다.
`;

test('WebVTT 를 시각·글로 푼다(태그·줄바꿈 정리)', () => {
  const cues = parseVtt(VTT);
  assert.equal(cues.length, 3);
  assert.deepEqual(cues[1], { start: 5, end: 72, text: '이번 달에는 감사에 관해 알아보겠습니다.' });
  assert.equal(cues[2].start, 3723);
});

test('구간은 문장 끝에서 나누고 짧은 꼬리는 붙인다', () => {
  const cues = Array.from({ length: 30 }, (_, i) => ({ start: i * 10, end: i * 10 + 9, text: `${'가'.repeat(95)}${i}.` }));
  const ch = chunkCues(cues, 1000);
  assert.ok(ch.length >= 2);
  assert.equal(ch[0].start_sec, 0);
  assert.equal(ch.at(-1).end_sec, 299);
  assert.equal(ch.map((c) => c.text).join(' ').split('.').length - 1, 30, '자막이 빠지지 않는다');
});

test('시각 표시', () => {
  assert.equal(fmtTime(72), '1:12');
  assert.equal(fmtTime(3723), '1:02:03');
});

test('검색은 동영상마다 가장 잘 맞는 구간 하나', () => {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  db.prepare(`INSERT INTO videos (id, lank, title, source, first_published, url, segments) VALUES
    (1, 'a', 'JW 방송—2026년 1월', 'monthly', '2026-01-05', 'u1', 2),
    (2, 'b', '감사하는 마음', 'lff', '2023-01-01', 'u2', 1)`).run();
  db.prepare(`INSERT INTO video_segments (video_id, seq, start_sec, end_sec, text, keywords, is_experience) VALUES
    (1, 0, 0, 600, '소식', '건축', 0),
    (1, 1, 600, 1200, '한 자매가 병을 겪으면서도 감사했습니다', '감사, 병, 경험담', 1),
    (2, 0, 0, 300, '감사를 배웁니다', '감사', 0)`).run();
  const rows = searchVideos(db, { query: '감사' });
  assert.equal(rows.length, 2);
  const a = rows.find((r) => r.lank === 'a');
  assert.equal(a.start_sec, 600);
  assert.deepEqual(searchVideos(db, { query: '감사', experience_only: true }).map((r) => r.lank), ['a']);
  assert.deepEqual(searchVideos(db, { query: '감사', source: 'lff' }).map((r) => r.lank), ['b']);
});

test('태그·인물만으로도 찾고, 주제어와 함께 쓰면 둘 다 맞아야 한다', () => {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  db.prepare(`INSERT INTO videos (id, lank, title, source, first_published, url, segments, tags, people) VALUES
    (1, 'a', '용기 있는 청소년', 'teen', '2024-01-01', 'u1', 2, '|청소년|용기|', NULL),
    (2, 'b', '다윗과 골리앗', 'bibledrama', '2022-01-01', 'u2', 1, '|성경 장면|용기|', '|다윗|')`).run();
  db.prepare(`INSERT INTO video_segments (video_id, seq, start_sec, end_sec, text, keywords) VALUES
    (1, 0, 0, 300, '학교에서', '학교'), (1, 1, 300, 600, '증거', '증거'), (2, 0, 0, 300, '골리앗', '믿음')`).run();
  assert.deepEqual(searchVideos(db, { tags: '용기' }).map((r) => r.lank).sort(), ['a', 'b']);
  const a = searchVideos(db, { tags: '청소년, 용기' });
  assert.deepEqual(a.map((r) => r.lank), ['a']);
  assert.equal(a[0].seq, 0, '태그만으로 찾으면 첫 구간이 대표');
  assert.deepEqual(searchVideos(db, { people: '다윗' }).map((r) => r.lank), ['b']);
  assert.deepEqual(searchVideos(db, { tags: '용기', query: '증거' }).map((r) => r.lank), ['a']);
  assert.throws(() => searchVideos(db, {}), /하나는/);
});
