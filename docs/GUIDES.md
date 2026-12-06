# 개인 정리 지침 (guide_*)

연설·집회 과제 원고를 쓸 때의 **형식·스타일·역할 기준**을 MCP 로 꺼내 쓰는 도구다.
jw.org 자료가 아니므로 모든 응답 맨 앞에 "개인 정리 지침 — jw.org 원문이 아닙니다" 머리말이 붙는다.
성구·교재 본문은 원문 도구(get_bible_verse, getWorkbookContent, get_wol_document …)로 확인한다.

## 도구

| 도구 | 하는 일 | 권한 |
|---|---|---|
| `guide_list` | 세 분류의 지침 목록 | 모든 계정 |
| `guide_common(name?, part?)` | 공통 지침 (핵심 원칙·준비 순서·부분별 기준·문체·점검표 …) | 모든 계정 |
| `guide_assignment(name?, part?)` | 주중 집회 과제 (사회·보물·영적 보물·성경 낭독·학생 과제 …) | 모든 계정 |
| `guide_talk(name?, part?)` | 그 밖의 연설 (공개 강연·장례·기념식 기도·대회 …) | 모든 계정 |
| `guide_update(...)` | 지침 만들기·고치기·되돌리기 | **관리자(role=admin)·로컬 stdio 만** |

`name` 은 id·제목·별칭 중 아무거나(공백·문장부호 무시). 생략하면 목록. `part` 는 `## 제목`의 일부로 그 절만 받는다.

## 파일 위치 — 저장소 밖

이 저장소는 **공개**라 지침 본문을 커밋하지 않는다(`tests/guide-tools.test.js` 가 `guides/` 폴더가 없는지 검사).

```
$JW_GUIDES_DIR (기본 /opt/jw-mcp/data/guides — data/ 는 gitignore, 서비스가 쓸 수 있는 유일한 경로)
├── common/*.md
├── assignments/*.md
├── talks/*.md
└── .history/            guide_update 백업(파일당 최근 20개)과 log.tsv
```

도구는 매 호출 디스크를 다시 읽는다. 파일을 더하거나 고치면 **재배포·재시작 없이** 바로 반영된다.
`_` 나 `.` 으로 시작하는 파일, 200KB 넘는 파일은 무시한다.

## 파일 형식

```markdown
---
id: treasures
title: 성경에 담긴 보물 (10분)
aliases: [보물, 성경에 담긴 보물, 10분 연설]
summary: 교재 골자 요점 2~3개를 반드시 다루는 10분 연설
order: 2
---

## 공식 지침
…
## 구성 템플릿
…
## 점검
…
```

머리말은 `키: 값` 한 줄씩만 읽는다(YAML 전체가 아니다). `order` 가 작을수록 목록 앞.

## guide_update

| action | 필요한 인자 | 동작 |
|---|---|---|
| `create` | `id`, `content` (+ `title`, `aliases`, `summary`, `order`) | 새 파일 |
| `replace` | `name`/`id`, `content` | 본문 전체 교체(머리말 유지) |
| `replace_part` | `name`/`id`, `part`, `content`(`## 제목` 줄부터) | 절 하나 교체 |
| `append` | `name`/`id`, `content` (+ `part`) | 끝(또는 그 절 끝)에 덧붙임 |
| `meta` | `name`/`id` + 바꿀 머리말 | 제목·별칭·요약·순서 |
| `restore` | `name`/`id` | 직전 백업으로 되돌림 |

모든 호출에 `reason`(무엇을 왜) 필수 — `.history/log.tsv` 에 시각·분류·id·동작·사유·계정만 남는다(본문은 남기지 않음).
id 는 글자·숫자·`-`·`_` 만 허용해 경로 조작을 막는다. 쓰기는 임시 파일 → rename 으로 원자적이다.
