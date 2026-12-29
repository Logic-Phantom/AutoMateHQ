import type { PublicationState } from './publications';

/**
 * 공통 실행 요약 v1. 아래 저장소들이 실행 로그에 `RUN_SUMMARY_JSON={...}` 한 줄로 남긴다.
 * 형식의 원본은 각 저장소의 docs/RUN_SUMMARY_SCHEMA.md. 형식이 어긋나면 고쳐 읽지 않고 '읽을 수 없음'으로 둔다.
 */
export const RUN_SUMMARY_REPOS = ['StrangeRecords', 'FactBokAI', 'IssueFlow-', 'haru-discovery', 'ImJR', 'FixedCost'] as const;
export const RUN_SUMMARY_MARKER = 'RUN_SUMMARY_JSON=';

export interface RunSummaryV1 {
  schema_version: 1;
  repo: string;
  workflow: string;
  run_at_kst: string;
  status: 'PASS' | 'PARTIAL' | 'FAIL' | 'BLOCKED';
  model_requested: string | null;
  model_actual: string | null;
  fallback_used: boolean;
  analytics_status: 'ok' | 'api_disabled' | 'no_scope' | 'none';
  error_code: string | null;
}

/** missing: 로그에 요약이 없음 / invalid: 형식이 다름 / unavailable: 로그가 지워졌거나 읽을 권한이 없음 */
export type RunSummaryState = 'ok' | 'missing' | 'invalid' | 'unavailable';
export interface StoredRunSummary {
  attempt: number;
  state: RunSummaryState;
  data?: RunSummaryV1;
}

export type RunSummaryFlag = 'fallback' | 'model_replaced' | 'analytics';
/** no_run: 오늘 실행 없음 / pending: 실행은 있으나 아직 읽지 않음 */
export type AutomationState = 'no_run' | 'pending' | RunSummaryState;

/** 오늘 올렸거나 올리기로 한 글. 실행 결과와 따로 본다(실행 성공 ≠ 게시 성공) */
export interface AutomationPublicationDto {
  id: number;
  title: string | null;
  state: PublicationState;
  reason: string | null;
  at: string;
  url: string | null;
}

export interface AutomationSummaryDto {
  projectId: number;
  name: string;
  repo: string;
  state: AutomationState;
  runsToday: number;
  /** 요약을 읽은 실행 가운데 가장 최근 것(오늘) */
  latest: (RunSummaryV1 & { runId: number }) | null;
  flags: { flag: RunSummaryFlag; runId: number; detail: string }[];
  /** 오늘 게시 기록. null이면 게시를 추적하지 않는 프로젝트 */
  publications: AutomationPublicationDto[] | null;
}

const FIELDS: (keyof RunSummaryV1)[] = [
  'schema_version',
  'repo',
  'workflow',
  'run_at_kst',
  'status',
  'model_requested',
  'model_actual',
  'fallback_used',
  'analytics_status',
  'error_code',
];
const MODEL = /^(?:gemini|gemma)-[a-z0-9.-]{1,50}$/;
const CODE = /^[A-Za-z][A-Za-z_]{0,39}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,49}$/;
const KST_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/;

export function validRunSummary(v: unknown, repo: string): v is RunSummaryV1 {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  const orNull = (x: unknown, re: RegExp) => x === null || (typeof x === 'string' && re.test(x));
  return (
    Object.keys(o).length === FIELDS.length &&
    FIELDS.every((k) => k in o) &&
    o.schema_version === 1 &&
    o.repo === repo &&
    typeof o.workflow === 'string' &&
    LABEL.test(o.workflow) &&
    typeof o.run_at_kst === 'string' &&
    KST_TIME.test(o.run_at_kst) &&
    !Number.isNaN(Date.parse(o.run_at_kst)) &&
    ['PASS', 'PARTIAL', 'FAIL', 'BLOCKED'].includes(o.status as string) &&
    ['ok', 'api_disabled', 'no_scope', 'none'].includes(o.analytics_status as string) &&
    typeof o.fallback_used === 'boolean' &&
    orNull(o.model_requested, MODEL) &&
    orNull(o.model_actual, MODEL) &&
    orNull(o.error_code, CODE)
  );
}

/** 로그에서 마지막 요약 줄을 찾는다. 줄 앞에는 GitHub가 붙인 시각만 있어야 한다(스크립트 원문에 적힌 글자와 구분). */
export function parseRunSummaryLog(log: string, repo: string): Omit<StoredRunSummary, 'attempt'> {
  for (let end = log.length; end > 0; ) {
    const at = log.lastIndexOf(RUN_SUMMARY_MARKER, end - 1);
    if (at < 0) break;
    const lineStart = log.lastIndexOf('\n', at) + 1;
    if (/^\uFEFF?(?:\d{4}-\d\d-\d\dT[\d:.]+Z )?$/.test(log.slice(lineStart, at))) {
      const lineEnd = log.indexOf('\n', at);
      try {
        const data: unknown = JSON.parse(log.slice(at + RUN_SUMMARY_MARKER.length, lineEnd < 0 ? undefined : lineEnd));
        return validRunSummary(data, repo) ? { state: 'ok', data } : { state: 'invalid' };
      } catch {
        return { state: 'invalid' };
      }
    }
    end = at;
  }
  return { state: 'missing' };
}

/** 버전 꼬리표(-001, -preview-09-2026)만 다르면 같은 모델. '-lite'는 다른 모델이다. */
export function sameModel(requested: string, actual: string): boolean {
  return (
    actual === requested ||
    (actual.startsWith(requested) && /^-(?:\d{3}|preview(?:-[\d-]+)?)$/.test(actual.slice(requested.length)))
  );
}

export function runSummaryFlags(s: RunSummaryV1): { flag: RunSummaryFlag; detail: string }[] {
  const out: { flag: RunSummaryFlag; detail: string }[] = [];
  const models = `${s.model_requested ?? '알 수 없음'} → ${s.model_actual ?? '답 없음'}`;
  if (s.fallback_used) out.push({ flag: 'fallback', detail: models });
  else if (s.model_requested && s.model_actual && !sameModel(s.model_requested, s.model_actual))
    out.push({ flag: 'model_replaced', detail: models });
  if (s.analytics_status === 'api_disabled') out.push({ flag: 'analytics', detail: '분석 API 꺼짐' });
  if (s.analytics_status === 'no_scope') out.push({ flag: 'analytics', detail: '성과 읽기 권한 없음' });
  return out;
}
