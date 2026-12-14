#!/usr/bin/env node
/**
 * 월간 색인 갱신 — jw-index-monthly.timer(매월 2일 04:00 KST)가 부른다. Claude 를 쓰지 않는다.
 *
 *   node scripts/monthly-index.js [--dry 1]
 *
 * 순서
 *   1. 연구용 「파수대」 새 호 (build-illustration-index.js, 최근 90일 ~ 앞으로 90일)
 *   2. 배부용 「파수대」·「깨어라!」 새 호 (build-library-index.js, 작년·올해)
 *   2b. 「생활과 봉사 집회 교재」 새 주 (build-extra-index.js --pub mwb, 최근 90일 ~ 앞으로 90일)
 *   3. 새 동영상 — 월간 방송·연설·아침 숭배·대회·인터뷰·청소년·가족·성경 등 분류와 집회 교재 (build-video-index.js, 월간 방송·집회 교재는 최근 60일, 분류는 새 동영상만)
 *   3b. 「색인」 주제 목록(build-pub-index.js, 요청 20번 남짓 — 색인이 갱신되면 새 주제가 들어온다)
 *   4. 로컬 LLM 요약·태그 — 비어 있는 행만 (enrich-illustrations.js, tag-illustrations.js, enrich-videos.js, tag-videos.js)
 *   5. 결과를 data/index-report.json 에 남긴다 → /api/dash/summary 가 대시보드에 보여 준다.
 *
 * 수집 단계는 이미 받은 문서·동영상을 건너뛰므로 다시 돌려도 안전하다.
 * 한 단계가 실패해도 다음 단계는 돈다(보고서에 단계별 성공 여부를 남긴다).
 */

import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { illustrationsDbPath, indexReportPath } from '../src/tools/illustration-index.js';
import { videosDbPath } from '../src/tools/video-index.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const DRY = Boolean(args.dry);
const iso = (d) => d.toISOString().slice(0, 10);
const now = new Date();
const daysAgo = (n) => iso(new Date(now.getTime() - n * 864e5));

function counts() {
  const Database = require('better-sqlite3');
  const out = { illustrations: null, videos: null };
  try {
    const db = new Database(illustrationsDbPath(), { readonly: true, fileMustExist: true });
    out.illustrations = db
      .prepare('SELECT COUNT(*) AS total, SUM(summary IS NULL) AS unenriched FROM illustrations')
      .get();
    db.close();
  } catch {}
  try {
    const db = new Database(videosDbPath(), { readonly: true, fileMustExist: true });
    out.videos = {
      ...db.prepare('SELECT COUNT(*) AS total FROM videos').get(),
      ...db.prepare('SELECT COUNT(*) AS segments, SUM(summary IS NULL) AS unenriched FROM video_segments').get(),
    };
    db.close();
  } catch {}
  return out;
}

const STEPS = [
  ['파수대 연구용', 'scripts/build-illustration-index.js', ['--from', daysAgo(90)]],
  ['파수대 배부용·깨어라', 'scripts/build-library-index.js', []],
  ['집회 교재 삽화', 'scripts/build-extra-index.js', ['--pub', 'mwb']],
  ['동영상', 'scripts/build-video-index.js', ['--since', daysAgo(60)]],
  ['색인 주제 목록', 'scripts/build-pub-index.js', []],
  ['삽화 요약', 'scripts/enrich-illustrations.js', []],
  ['삽화 태그', 'scripts/tag-illustrations.js', []],
  ['동영상 요약', 'scripts/enrich-videos.js', []],
  ['동영상 태그', 'scripts/tag-videos.js', []],
  // 요약·태그가 채워진 뒤라야 색인 글이 확정된다 — 바뀐 행만 다시 임베딩
  ['뜻 검색 벡터', 'scripts/embed-index.js', []],
];

function main() {
  const started = new Date();
  const before = counts();
  const steps = [];
  for (const [name, script, extra] of STEPS) {
    const t0 = Date.now();
    console.log(`\n== ${name}: node ${script} ${extra.join(' ')}`);
    if (DRY) {
      steps.push({ name, ok: true, seconds: 0, dry: true });
      continue;
    }
    const r = spawnSync(process.execPath, [script, ...extra], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    process.stdout.write(r.stdout || '');
    process.stderr.write(r.stderr || '');
    const last = String(r.stdout || '').trim().split('\n').pop() || '';
    steps.push({ name, ok: r.status === 0, seconds: Math.round((Date.now() - t0) / 1000), last: last.slice(0, 200) });
  }
  const after = counts();
  const diff = (k, f) => (after[k]?.[f] ?? 0) - (before[k]?.[f] ?? 0);
  const report = {
    started_at: started.toISOString(),
    finished_at: new Date().toISOString(),
    added: { illustrations: diff('illustrations', 'total'), videos: diff('videos', 'total'), segments: diff('videos', 'segments') },
    after,
    steps,
  };
  const file = indexReportPath();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\n보고서: ${file}\n${JSON.stringify(report.added)}`);
  if (steps.some((s) => !s.ok)) process.exitCode = 1;
}

main();
