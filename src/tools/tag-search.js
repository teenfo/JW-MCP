/**
 * tag_search — 같은 고정 태그로 삽화와 동영상을 한 번에 찾는다 (사용자 요청 2026-12-06).
 *
 * 두 색인(illustrations.db · videos.db)은 따로 있지만 태그 목록(illustration-tags.js)이 같아서
 * "청소년, 용기" 같은 한 번의 필터로 양쪽 후보를 나란히 보여 줄 수 있다. 외부 요청 없음.
 */

import { openIndex, illustrationsDbPath, searchIllustrations, parseTagFilter } from './illustration-index.js';
import { openVideoIndex, searchVideos, fmtTime } from './video-index.js';
import { decodeTags } from './illustration-tags.js';

export const tagSearchTool = {
  name: 'tag_search',
  description:
    '정해진 태그(대상·상황·활동·성품·교리 등, 목록은 illustration_tag_list)와 성경 인물로 삽화와 동영상을 한 번에 찾습니다. ' +
    '결과는 "삽화"와 "동영상" 두 묶음으로 나오고, 자세한 내용은 illustration_search·video_search 로 더 볼 수 있습니다. ' +
    '연설·과제의 삽화·예화 후보를 넓게 훑을 때 씁니다 — 후보 제안만 하고 사용자가 고른 것만 원고에 넣습니다.',
  inputSchema: {
    type: 'object',
    properties: {
      tags: { type: 'string', description: '태그 — 모두 맞는 것만 (쉼표 구분, 예: "청소년, 용기")' },
      people: { type: 'string', description: '성경 인물·나라 (예: "다윗")' },
      query: { type: 'string', description: '주제어를 더해 좁히기 (선택)' },
      limit: { type: 'number', description: '묶음마다 돌려줄 수 (기본 6, 최대 20)', default: 6 },
      langwritten: { type: 'string', description: '언어 코드 (기본 "KO")', default: 'KO' },
    },
    required: [],
  },
};

export function renderTagSearch({ tags, people, query, illus, videos }) {
  const what = [tags && `태그 ${tags}`, people && `인물 ${people}`, query && `"${query}"`].filter(Boolean).join(', ');
  const out = [`태그 검색 — ${what}`, '', `## 삽화 ${illus.error ? '(오류)' : `${illus.rows.length}건`}`];
  if (illus.error) out.push(`- ${illus.error}`);
  for (const r of illus.rows || []) {
    out.push(`- ${r.caption || r.alt || '(설명 없음)'} — ${r.pub_label || r.pub_symbol}${r.page ? ` ${r.page}면` : ''} 「${r.article_title}」`);
    if (r.tags) out.push(`  태그: ${decodeTags(r.tags).join(', ')}`);
    out.push(`  그림: https://wol.jw.org${r.img_src}`);
  }
  out.push('', `## 동영상 ${videos.error ? '(오류)' : `${videos.rows.length}건`}`);
  if (videos.error) out.push(`- ${videos.error}`);
  for (const r of videos.rows || []) {
    const t = r.segments > 1 && query ? ` (${fmtTime(r.start_sec)}~)` : '';
    out.push(`- ${r.title}${t} — ${r.source_label || r.source}${r.first_published ? ` · ${r.first_published}` : ''}`);
    if (r.tags) out.push(`  태그: ${decodeTags(r.tags).join(', ')}`);
    out.push(`  동영상: ${r.url}`);
  }
  out.push('', '※ 후보는 제안만 하고, 사용자가 고른 것만 원고에 넣습니다(공통 지침 "삽화 선정").');
  return out.join('\n');
}

export async function handleTagSearch(request) {
  const { name, arguments: args = {} } = request.params;
  if (name !== 'tag_search') return null;
  try {
    if (!parseTagFilter(args.tags).length && !args.people) throw new Error('tags(태그) 또는 people(인물)을 넣어 주십시오. 목록은 illustration_tag_list');
    const opts = { tags: args.tags, people: args.people, query: args.query, limit: args.limit || 6, langwritten: args.langwritten || 'KO' };
    // 주제어를 더하면 삽화·동영상 검색과 같은 순위(뜻+낱말)로 좁힌다.
    const { smartSearchIllustrations, smartSearchVideos } = await import('./smart-search.js');
    const run = async (open, search, smart) => {
      const db = open();
      if (!db) return { rows: [], error: '색인이 아직 없습니다' };
      try {
        return { rows: opts.query ? (await smart(db, opts)).rows : search(db, opts) };
      } catch (e) {
        return { rows: [], error: e.message };
      } finally {
        db.close();
      }
    };
    const illus = await run(() => openIndex(illustrationsDbPath()), searchIllustrations, smartSearchIllustrations);
    const videos = await run(() => openVideoIndex(), searchVideos, smartSearchVideos);
    return { content: [{ type: 'text', text: renderTagSearch({ ...opts, illus, videos }) }] };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error: ${error.message}` }], isError: true };
  }
}

export const tagSearchTools = [tagSearchTool];
