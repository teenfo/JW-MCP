/**
 * 개인 정리 지침 도구 (guide_*) — 연설·과제·사회 원고를 쓸 때의 형식·스타일 기준.
 *
 * 이 파일만은 **jw.org 에서 아무것도 가져오지 않는다.** 서버 디스크의 md 파일을 읽기만 한다.
 * 그래서 출처 제한 원칙(safe-fetch.js)과 부딪히지 않고, 결과 맨 앞에 "개인 정리 지침 ·
 * jw.org 원문 아님" 머리말을 늘 붙여 원문 도구의 결과와 섞이지 않게 한다.
 *
 * 지침 파일은 **저장소에 넣지 않는다**(공개 저장소라 개인 원고 평가·스타일이 노출된다).
 * 기본 위치는 `data/guides/` (gitignore 대상, 서비스가 읽을 수 있는 곳)이고
 * `JW_GUIDES_DIR` 로 바꿀 수 있다. 매 호출마다 디스크를 다시 읽으므로 파일만 고치면
 * 재배포·재시작 없이 바로 반영된다.
 *
 * 폴더 구조와 파일 형식은 docs/GUIDES.md 에 있다.
 *
 *   <GUIDES_DIR>/common/*.md       공통 지침   → guide_common
 *   <GUIDES_DIR>/assignments/*.md  집회 과제   → guide_assignment
 *   <GUIDES_DIR>/talks/*.md        연설        → guide_talk
 *   <GUIDES_DIR>/.history/         갱신 백업·기록 (guide_update)
 */

import {
  readdirSync, readFileSync, statSync, writeFileSync, renameSync, mkdirSync, copyFileSync, unlinkSync, appendFileSync, existsSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 한 파일 상한. 지침은 길어도 수십 KB 라, 이보다 크면 잘못 둔 파일로 본다. */
export const MAX_GUIDE_BYTES = 200_000;

export const GUIDE_HEADER =
  '※ 개인 정리 지침 — jw.org 원문이 아닙니다. 형식·스타일·역할의 기준으로만 쓰고, ' +
  '성구·교재 내용은 jw.org 도구(get_bible_verse, getWorkbookContent, get_wol_document 등)로 새로 확인하십시오.';

export const CATEGORIES = {
  common: { dir: 'common', label: '공통 지침', tool: 'guide_common' },
  assignment: { dir: 'assignments', label: '집회 과제 지침', tool: 'guide_assignment' },
  talk: { dir: 'talks', label: '연설 지침', tool: 'guide_talk' },
};

/** 호출 때마다 읽는다 — 테스트가 환경변수로 픽스처 폴더를 가리킬 수 있게. */
export function guidesDir() {
  return resolve(process.env.JW_GUIDES_DIR || join(REPO_ROOT, 'data', 'guides'));
}

/** 이름 비교용: 공백·가운뎃점·괄호·문장부호를 걷고 소문자로. */
export function normalizeKey(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\s·・_\-–—()（）「」『』\[\]{}.,:;!?'"`/\\]+/g, '');
}

/**
 * 맨 앞의 `---` 블록에서 `키: 값` 줄만 읽는다(YAML 전체가 필요 없다).
 * aliases 는 `[a, b]` 또는 `a, b` 둘 다 받는다.
 */
export function parseGuide(text, fallbackId) {
  const meta = {};
  let body = text.replace(/^﻿/, '');
  const m = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z_]+)\s*:\s*(.*)$/);
      if (kv) meta[kv[1].toLowerCase()] = kv[2].trim();
    }
    body = body.slice(m[0].length);
  }
  const aliases = (meta.aliases || '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((a) => a.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
  const titleFromBody = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  return {
    id: meta.id || fallbackId,
    title: meta.title || titleFromBody || fallbackId,
    summary: meta.summary || '',
    order: Number.isFinite(Number(meta.order)) && meta.order !== '' ? Number(meta.order) : 999,
    aliases,
    body: body.trim(),
  };
}

/** 한 분류의 지침 목록. 폴더가 없으면 빈 배열(오류는 호출 쪽에서 안내). */
export function loadCategory(category) {
  const cat = CATEGORIES[category];
  if (!cat) throw new Error(`알 수 없는 분류: ${category}`);
  const dir = join(guidesDir(), cat.dir);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const guides = [];
  for (const name of names) {
    // 파일 이름은 readdir 결과만 쓴다 — 사용자 입력으로 경로를 만들지 않는다.
    if (!name.endsWith('.md') || name.startsWith('.') || name.startsWith('_')) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (!st.isFile() || st.size > MAX_GUIDE_BYTES) continue;
    guides.push({ ...parseGuide(readFileSync(full, 'utf8'), name.replace(/\.md$/, '')), file: name });
  }
  return guides.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/** id·제목·별칭이 같으면 먼저, 없으면 부분 일치가 하나뿐일 때만 고른다. */
export function findGuide(guides, query) {
  const q = normalizeKey(query);
  if (!q) return null;
  const keys = (g) => [g.id, g.title, ...g.aliases].map(normalizeKey);
  const exact = guides.find((g) => keys(g).includes(q));
  if (exact) return exact;
  const partial = guides.filter((g) => keys(g).some((k) => k.includes(q) || (q.length >= 2 && q.includes(k) && k.length >= 2)));
  return partial.length === 1 ? partial[0] : null;
}

/**
 * body 의 ##/### 절 목록. 코드 울타리(``` / ~~~) 안의 "## …" 는 예시 템플릿이지 절이 아니므로 건너뛴다.
 * end 는 같은 수준 이하의 다음 제목(또는 # 제목) 줄 번호 — 즉 ## 절은 그 아래 ### 들을 포함한다.
 */
export function findSections(body) {
  const lines = body.split(/\r?\n/);
  const heads = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const f = lines[i].match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const h = lines[i].match(/^(#{1,3})\s+(.+)$/);
    if (h) heads.push({ level: h[1].length, title: h[2].trim(), start: i });
  }
  const sections = [];
  for (let k = 0; k < heads.length; k++) {
    if (heads[k].level < 2) continue;
    let end = lines.length;
    for (let m = k + 1; m < heads.length; m++) {
      if (heads[m].level <= heads[k].level) {
        end = heads[m].start;
        break;
      }
    }
    sections.push({ ...heads[k], end });
  }
  return { lines, sections };
}

/**
 * part 에 맞는 절 **하나**를 고른다. 제목이 정확히 같으면 그것, 아니면 부분 일치가 하나일 때만.
 * 여러 개면 { ambiguous: [...] } — 쓰기 동작은 이때 거부한다(엉뚱한 절을 고치지 않게).
 */
export function resolveSection(body, part) {
  const q = normalizeKey(part);
  const { lines, sections } = findSections(body);
  if (!q) return { lines, section: null, ambiguous: [] };
  const exact = sections.filter((s) => normalizeKey(s.title) === q);
  if (exact.length === 1) return { lines, section: exact[0], ambiguous: [] };
  const partial = exact.length > 1 ? exact : sections.filter((s) => normalizeKey(s.title).includes(q));
  if (partial.length === 1) return { lines, section: partial[0], ambiguous: [] };
  return { lines, section: null, ambiguous: partial.map((s) => s.title) };
}

/** 읽기용: 제목에 part 가 들어간 절들(겹치지 않게)을 모두 돌려준다. 코드 울타리 안 제목은 무시. */
export function extractPart(body, part) {
  const q = normalizeKey(part);
  if (!q) return body;
  const { lines, sections } = findSections(body);
  const picked = [];
  let coveredUntil = -1;
  for (const s of sections) {
    if (s.start < coveredUntil || !normalizeKey(s.title).includes(q)) continue;
    picked.push(lines.slice(s.start, s.end).join('\n').trim());
    coveredUntil = s.end;
  }
  return picked.length ? picked.join('\n\n').trim() : null;
}

function listing(category, guides) {
  const cat = CATEGORIES[category];
  if (!guides.length) return `(${cat.label}: 등록된 파일 없음)`;
  return [
    `■ ${cat.label} — ${cat.tool}(name)`,
    ...guides.map((g) => {
      const alias = g.aliases.length ? ` (별칭: ${g.aliases.join(', ')})` : '';
      return `- ${g.id}: ${g.title}${alias}${g.summary ? ` — ${g.summary}` : ''}`;
    }),
  ].join('\n');
}

function text(t, isError = false) {
  const out = { content: [{ type: 'text', text: `${GUIDE_HEADER}\n\n${t}` }] };
  if (isError) out.isError = true;
  return out;
}

function missingDirMessage() {
  return (
    `지침 폴더를 찾지 못했거나 비어 있습니다: ${guidesDir()}\n` +
    '서버 관리자가 지침 md 파일을 이 폴더(common/·assignments/·talks/)에 두어야 합니다. 형식은 저장소의 docs/GUIDES.md 참고.'
  );
}

export function getGuide(category, name, part) {
  const guides = loadCategory(category);
  if (!guides.length) return text(missingDirMessage(), true);
  if (!name) return text(listing(category, guides));
  const g = findGuide(guides, name);
  if (!g) {
    return text(`'${name}' 에 맞는 ${CATEGORIES[category].label}을(를) 찾지 못했습니다.\n\n${listing(category, guides)}`, true);
  }
  let body = g.body;
  if (part) {
    const sub = extractPart(g.body, part);
    if (!sub) {
      const heads = g.body.match(/^##\s+.+$/gm) || [];
      return text(`'${g.title}' 에 '${part}' 절이 없습니다. 있는 절:\n${heads.join('\n')}`, true);
    }
    body = sub;
  }
  return text(`[${CATEGORIES[category].label} · ${g.id}] ${g.title}\n\n${body}`);
}

// ---------------------------------------------------------------------------
// 도구 정의
// ---------------------------------------------------------------------------
const nameSchema = (examples) => ({
  type: 'string',
  description: `지침 이름·id·별칭. 생략하면 이 분류의 목록을 돌려줍니다. 예: ${examples}`,
});
const partSchema = {
  type: 'string',
  description: '선택. 문서 안의 한 절(## 제목의 일부)만 받습니다. 예: "점검표", "서론", "템플릿"',
};

export const guideListTool = {
  name: 'guide_list',
  description:
    '[개인 정리 지침 — jw.org 원문 아님] 연설·과제·사회 원고 작성 지침 전체 목록을 봅니다. ' +
    '공통 지침(guide_common), 주중 집회 과제 지침(guide_assignment), 연설 지침(guide_talk)으로 나뉩니다. ' +
    '원고를 쓰거나 검토하기 전에 먼저 부르십시오. 성구·교재 내용은 이 도구가 아니라 jw.org 도구로 확인합니다.',
  inputSchema: { type: 'object', properties: {}, required: [] },
};

export const guideCommonTool = {
  name: 'guide_common',
  description:
    '[개인 정리 지침 — jw.org 원문 아님] 모든 연설·과제에 공통인 작성 기준을 가져옵니다: 핵심 원칙, 원고 방식, ' +
    '준비 순서, 부분별 기준(서론·주제·성구·예·질문·결론·시간), 문체(말하듯 쓰는 합쇼체), 원고 점검표 등. ' +
    'name 을 생략하면 목록을 돌려줍니다.',
  inputSchema: {
    type: 'object',
    properties: { name: nameSchema('"핵심", "준비 순서", "부분별 기준", "문체", "점검표"'), part: partSchema },
    required: [],
  },
};

export const guideAssignmentTool = {
  name: 'guide_assignment',
  description:
    '[개인 정리 지침 — jw.org 원문 아님] 집회 임명 과제별 지침을 가져옵니다: 주중 집회 사회, 성경에 담긴 보물, ' +
    '영적 보물 찾기, 그리스도인 생활, 회중의 필요, 야외 봉사 학생 과제·실연, 회중 성서 연구, 주말 「파수대」 연구 사회 등. 구성 템플릿·시간 배분·자주 쓰는 표현·' +
    '특히 볼 「익」 과가 들어 있습니다. name 을 생략하면 목록을 돌려줍니다.',
  inputSchema: {
    type: 'object',
    properties: { name: nameSchema('"사회", "성경에 담긴 보물", "영적 보물", "학생 과제", "파수대 연구"'), part: partSchema },
    required: [],
  },
};

export const guideTalkTool = {
  name: 'guide_talk',
  description:
    '[개인 정리 지침 — jw.org 원문 아님] 집회 과제 밖의 연설 유형별 지침을 가져옵니다: 공개 강연, 장례 연설, ' +
    '기념식 기도, 대회·특별 모임 연설 등. 골자 사용법·시간 처리·구성·주의점이 들어 있습니다. name 을 생략하면 목록을 돌려줍니다.',
  inputSchema: {
    type: 'object',
    properties: { name: nameSchema('"공개 강연", "장례", "기념식 기도"'), part: partSchema },
    required: [],
  },
};

export const guideTools = [guideListTool, guideCommonTool, guideAssignmentTool, guideTalkTool];
// guide_update 는 파일 끝에 정의하고 레지스트리에서 함께 등록한다.

const TOOL_CATEGORY = { guide_common: 'common', guide_assignment: 'assignment', guide_talk: 'talk' };

export async function handleGuideTools(request) {
  const name = request.params?.name;
  const args = request.params?.arguments || {};
  try {
    if (name === 'guide_list') {
      const parts = Object.keys(CATEGORIES).map((c) => listing(c, loadCategory(c)));
      const empty = Object.keys(CATEGORIES).every((c) => loadCategory(c).length === 0);
      return empty ? text(missingDirMessage(), true) : text(parts.join('\n\n'));
    }
    const category = TOOL_CATEGORY[name];
    if (!category) return null;
    return getGuide(category, args.name, args.part);
  } catch (err) {
    return text(`지침을 읽는 중 오류: ${err.message}`, true);
  }
}

// ---------------------------------------------------------------------------
// 지침 갱신 (guide_update) — 관리자 전용 쓰기
// ---------------------------------------------------------------------------
//
// 다중 사용자 서버라 쓰기는 **role=admin 인 계정만** 된다(http-server 가 principal 을 넘긴다).
// stdio 진입점은 로컬 단일 사용자라 local=true 로 허용한다.
// tools/list 에서도 관리자에게만 보인다(registry.toolsFor).
//
// 안전장치
// - 대상 파일은 분류 폴더 안의 `<id>.md` 뿐. id 는 글자·숫자·-·_ 만 허용(경로 조작 차단).
// - 쓰기 전에 `.history/<분류>/<id>.<시각>.md` 로 백업, 파일당 최근 HISTORY_KEEP 개만 남긴다.
// - 임시 파일에 쓴 뒤 rename 해서 반쯤 쓰인 파일이 읽히지 않게 한다.
// - 변경 기록은 `.history/log.tsv` 에 한 줄(시각·분류·id·동작·사유·계정). 본문은 남기지 않는다.


export const HISTORY_KEEP = 20;
const ID_RE = /^[\p{L}\p{N}_-]{1,60}$/u;

function guidePath(category, id) {
  const cat = CATEGORIES[category];
  if (!cat) throw new Error(`category 는 ${Object.keys(CATEGORIES).join(' | ')} 중 하나여야 합니다.`);
  if (!ID_RE.test(id)) throw new Error('id 는 글자·숫자·-·_ 만 쓸 수 있습니다(60자 이내).');
  return { dir: join(guidesDir(), cat.dir), file: join(guidesDir(), cat.dir, `${id}.md`) };
}

function historyDir(category) {
  return join(guidesDir(), '.history', CATEGORIES[category].dir);
}

function listBackups(category, id) {
  try {
    return readdirSync(historyDir(category))
      .filter((f) => f.startsWith(`${id}.`) && f.endsWith('.md'))
      .sort();
  } catch {
    return [];
  }
}

let backupSeq = 0;

function backup(category, id, file) {
  if (!existsSync(file)) return null;
  const hdir = historyDir(category);
  mkdirSync(hdir, { recursive: true });
  // 같은 밀리초에 여러 번 갱신해도 겹치지 않고, 이름순 = 시간순이 되게 순번을 붙인다.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let name;
  do {
    backupSeq = (backupSeq + 1) % 1_000_000;
    name = `${id}.${stamp}-${String(backupSeq).padStart(6, '0')}.md`;
  } while (existsSync(join(hdir, name)));
  copyFileSync(file, join(hdir, name));
  const all = listBackups(category, id);
  for (const old of all.slice(0, Math.max(0, all.length - HISTORY_KEEP))) unlinkSync(join(hdir, old));
  return name;
}

function atomicWrite(file, content) {
  if (Buffer.byteLength(content, 'utf8') > MAX_GUIDE_BYTES) {
    throw new Error(`지침 한 파일은 ${MAX_GUIDE_BYTES} 바이트를 넘을 수 없습니다. 파일을 나누십시오.`);
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, file);
}

function logChange(category, id, action, reason, who) {
  try {
    mkdirSync(join(guidesDir(), '.history'), { recursive: true });
    const clean = (s) => String(s ?? '').replace(/[\t\r\n]+/g, ' ').slice(0, 200);
    appendFileSync(
      join(guidesDir(), '.history', 'log.tsv'),
      [new Date().toISOString(), category, id, action, clean(reason), clean(who)].join('\t') + '\n',
    );
  } catch {
    // 기록 실패가 갱신 자체를 막지는 않는다.
  }
}

function serialize(meta, body) {
  const lines = ['---', `id: ${meta.id}`, `title: ${meta.title}`];
  if (meta.aliases?.length) lines.push(`aliases: [${meta.aliases.join(', ')}]`);
  if (meta.summary) lines.push(`summary: ${meta.summary}`);
  if (meta.order !== undefined && meta.order !== 999) lines.push(`order: ${meta.order}`);
  lines.push('---', '');
  return `${lines.join('\n')}\n${body.trim()}\n`;
}

/**
 * part 로 고른 절 하나를 newSection 으로 바꾼다. 못 찾으면 null, 여럿에 걸리면 오류.
 * resolveSection 을 쓰므로 extract/append 와 같은 절 경계를 쓴다.
 */
export function replacePart(body, part, newSection) {
  const { lines, section, ambiguous } = resolveSection(body, part);
  if (ambiguous.length > 1) {
    throw new Error(`'${part}' 에 맞는 절이 여럿입니다: ${ambiguous.join(' / ')} — 제목을 정확히 주십시오.`);
  }
  if (!section) return null;
  return [...lines.slice(0, section.start), newSection.trim(), '', ...lines.slice(section.end)].join('\n');
}

/** part 로 고른 절 하나의 현재 본문(제목 줄 포함). */
function sectionText(body, part) {
  const { lines, section, ambiguous } = resolveSection(body, part);
  if (ambiguous.length > 1) {
    throw new Error(`'${part}' 에 맞는 절이 여럿입니다: ${ambiguous.join(' / ')} — 제목을 정확히 주십시오.`);
  }
  return section ? lines.slice(section.start, section.end).join('\n') : null;
}

const META_KEYS = ['title', 'summary', 'aliases', 'order'];

function applyMeta(meta, args) {
  const out = { ...meta };
  if (args.title) out.title = String(args.title).replace(/[\r\n]+/g, ' ').trim();
  if (args.summary !== undefined) out.summary = String(args.summary).replace(/[\r\n]+/g, ' ').trim();
  if (args.aliases !== undefined) {
    out.aliases = (Array.isArray(args.aliases) ? args.aliases : String(args.aliases).split(','))
      .map((a) => String(a).trim())
      .filter(Boolean);
  }
  if (args.order !== undefined && Number.isFinite(Number(args.order))) out.order = Number(args.order);
  return out;
}

export function updateGuide(args, who = '') {
  const { category, action, content, part, reason } = args;
  if (!reason || !String(reason).trim()) throw new Error('reason(무엇을 왜 고치는지 한 줄)은 필수입니다.');

  // name 으로 기존 지침을 찾되, create 는 id 를 그대로 쓴다.
  let id = args.id;
  if (!id && args.name) {
    const found = findGuide(loadCategory(category), args.name);
    if (!found) throw new Error(`'${args.name}' 지침을 찾지 못했습니다. 새로 만들려면 action=create 와 id 를 주십시오.`);
    id = found.file.replace(/\.md$/, '');
  }
  if (!id) throw new Error('id 또는 name 이 필요합니다.');
  const { file } = guidePath(category, id);
  const exists = existsSync(file);

  if (action === 'restore') {
    const backups = listBackups(category, id);
    if (!backups.length) throw new Error('되돌릴 백업이 없습니다.');
    const last = backups[backups.length - 1];
    const prev = readFileSync(join(historyDir(category), last), 'utf8');
    backup(category, id, file); // 되돌리기 자체도 되돌릴 수 있게.
    atomicWrite(file, prev);
    unlinkSync(join(historyDir(category), last));
    logChange(category, id, 'restore', reason, who);
    return `되돌렸습니다: ${CATEGORIES[category].dir}/${id}.md ← ${last}`;
  }

  if (action === 'create') {
    if (exists) throw new Error(`이미 있는 지침입니다: ${id}. 고치려면 replace·replace_part·append 를 쓰십시오.`);
    if (!content) throw new Error('content 가 필요합니다.');
    const meta = applyMeta({ id, title: args.title || id, aliases: [], summary: '', order: 999 }, args);
    atomicWrite(file, serialize(meta, content));
    logChange(category, id, 'create', reason, who);
    return `만들었습니다: ${CATEGORIES[category].dir}/${id}.md (${meta.title})`;
  }

  if (!exists) throw new Error(`지침 파일이 없습니다: ${id}. 새로 만들려면 action=create.`);
  const current = parseGuide(readFileSync(file, 'utf8'), id);
  current.id = id;
  let body = current.body;

  switch (action) {
    case 'replace':
      if (!content) throw new Error('content 가 필요합니다.');
      body = content;
      break;
    case 'replace_part': {
      if (!part || !content) throw new Error('part 와 content(## 제목 줄 포함 새 절 전체)가 필요합니다.');
      const next = replacePart(body, part, content);
      if (next === null) throw new Error(`'${part}' 절을 찾지 못했습니다. 있는 절: ${(body.match(/^#{2,3}\s+.+$/gm) || []).join(' / ')}`);
      body = next;
      break;
    }
    case 'append': {
      if (!content) throw new Error('content 가 필요합니다.');
      if (part) {
        const sec = sectionText(body, part);
        if (!sec) throw new Error(`'${part}' 절을 찾지 못했습니다.`);
        body = replacePart(body, part, `${sec.trim()}\n${content.trim()}`);
      } else {
        body = `${body.trim()}\n\n${content.trim()}`;
      }
      break;
    }
    case 'meta':
      if (!META_KEYS.some((k) => args[k] !== undefined)) throw new Error(`바꿀 항목(${META_KEYS.join(', ')})이 없습니다.`);
      break;
    default:
      throw new Error('action 은 create | replace | replace_part | append | meta | restore 중 하나여야 합니다.');
  }

  const meta = applyMeta(current, args);
  const saved = backup(category, id, file);
  atomicWrite(file, serialize(meta, body));
  logChange(category, id, action, reason, who);
  const before = Buffer.byteLength(current.body, 'utf8');
  const after = Buffer.byteLength(body, 'utf8');
  return (
    `갱신했습니다: ${CATEGORIES[category].dir}/${id}.md (${action}${part ? ` · ${part}` : ''})\n` +
    `본문 ${before} → ${after} 바이트 · 백업 ${saved} · 되돌리려면 action=restore`
  );
}

export const guideUpdateTool = {
  name: 'guide_update',
  description:
    '[개인 정리 지침 갱신 — 관리자 전용] 연설·과제 지침 md 파일을 만들거나 고칩니다. 고치기 전 자동 백업되고 action=restore 로 되돌릴 수 있습니다. ' +
    '반드시 사용자에게 바꿀 내용을 보여 주고 승인받은 뒤 부르십시오. jw.org 원문(성구·교재 본문)을 지침에 길게 옮겨 적지 마십시오. ' +
    'action: create(새 파일) | replace(본문 전체) | replace_part(## 절 하나 교체) | append(끝 또는 절 끝에 덧붙임) | meta(제목·별칭·요약·순서) | restore(직전 백업으로).',
  inputSchema: {
    type: 'object',
    properties: {
      category: { type: 'string', enum: Object.keys(CATEGORIES), description: 'common=공통, assignment=집회 과제, talk=연설' },
      action: { type: 'string', enum: ['create', 'replace', 'replace_part', 'append', 'meta', 'restore'] },
      name: { type: 'string', description: '기존 지침의 이름·id·별칭 (create 가 아니면 name 또는 id)' },
      id: { type: 'string', description: '파일 id (create 때 필수, 글자·숫자·-·_)' },
      part: { type: 'string', description: 'replace_part·append 대상 절 제목(일부)' },
      content: { type: 'string', description: 'md 본문. replace_part 는 "## 제목" 줄부터 새 절 전체' },
      title: { type: 'string' },
      summary: { type: 'string' },
      aliases: { type: 'array', items: { type: 'string' } },
      order: { type: 'number' },
      reason: { type: 'string', description: '무엇을 왜 고치는지 한 줄 (변경 기록에 남음, 필수)' },
    },
    required: ['category', 'action', 'reason'],
  },
};

export const adminOnlyToolNames = new Set(['guide_update']);

export async function handleGuideUpdate(request, ctx = {}) {
  if (request.params?.name !== 'guide_update') return null;
  const isAdmin = ctx.local === true || ctx.principal?.role === 'admin';
  if (!isAdmin) return text('지침 갱신은 관리자 계정만 할 수 있습니다.', true);
  try {
    const who = ctx.principal?.email || (ctx.local ? 'local' : '');
    return text(updateGuide(request.params.arguments || {}, who));
  } catch (err) {
    return text(`갱신하지 못했습니다: ${err.message}`, true);
  }
}
