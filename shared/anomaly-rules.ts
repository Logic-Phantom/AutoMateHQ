/**
 * 이상 징후 판정 기준 중 화면에서도 쓰는 부분(서버 판정기와 대시보드 왓이프 시뮬레이터가 같은 규칙을 쓴다).
 * 기준값을 바꾸면 서버 판정과 대시보드의 '현재 기준' 표시가 함께 바뀐다.
 */

/** 실행 시간 판정에 필요한 이전 표본 수 */
export const MIN_DURATION_SAMPLES = 5;
/** 이전 표본 중앙값의 이 배수 이상이면 실행 시간 급증(주의) */
export const DURATION_SPIKE_RATIO = 2;
/** 이 배수 이상이고 절대 증가량도 크면 심각 */
export const DURATION_CRITICAL_RATIO = 4;
/** ‘할 일 없음’으로 바로 끝난 실행과 실제로 작업한 실행을 나누는 최소 차이 */
export const WORK_RUN_DELTA_SECONDS = 120;
/**
 * 이보다 적게 늘어난 것은 이상으로 보지 않는다. 몇십 초 만에 끝나는 실행이 많은 워크플로는 3분짜리 정상 작업도 몇 배가 된다
 * (2026-12-23 IssueFlow: 실제로 글을 만든 3분 17초 실행이 ‘평소의 3.8배’로 올라옴).
 */
export const MIN_DURATION_DELTA_SECONDS = 300;
/** 전체 중앙값의 이 배수 이상(+WORK_RUN_DELTA_SECONDS)이면 ‘할 일 없음’이 아니라 실제로 작업한 실행으로 본다 */
export const WORK_RUN_RATIO = 4;
/** 실제 작업 실행이 전체의 이 비율 이상일 때만 따로 비교한다(드문 이상치 몇 건이 기준이 되지 않게) */
export const WORK_RUN_MIN_SHARE = 0.1;

export interface DurationSpikeRule {
  ratio: number;
  minDeltaSeconds: number;
  minSamples: number;
}

export const DEFAULT_DURATION_SPIKE_RULE: DurationSpikeRule = {
  ratio: DURATION_SPIKE_RATIO,
  minDeltaSeconds: MIN_DURATION_DELTA_SECONDS,
  minSamples: MIN_DURATION_SAMPLES,
};

function sorted(values: number[]) {
  return [...values].sort((a, b) => a - b);
}

export function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = sorted(values);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** 최근접 순위 방식 분위수(p: 0~1) */
export function percentileOf(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = sorted(values);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
}

/**
 * 비교 기준으로 쓸 표본. ‘이미 처리함’으로 몇십 초 만에 끝나는 실행이 대부분인 워크플로는 중앙값이 실제 작업 시간을 나타내지 못한다.
 * 실제로 작업한 긴 실행이 충분히 쌓여 있으면 그 실행만 돌려주고, 아니면 전체를 그대로 돌려준다.
 * 2026-12-22 TechLog: 하루 4회 중 3회는 15초 만에 건너뛰어, 19분짜리 정상 작성(평소 2~30분)이 ‘61.8배 심각’으로 알림이 나갔다.
 */
export function comparableDurations(values: number[]): number[] {
  const med = medianOf(values);
  if (med === null || med <= 0) return values;
  const work = values.filter((v) => v >= med * WORK_RUN_RATIO && v - med >= WORK_RUN_DELTA_SECONDS);
  return work.length >= MIN_DURATION_SAMPLES && work.length >= values.length * WORK_RUN_MIN_SHARE ? work : values;
}

/**
 * 실행 시간 급증 규칙: 이전 표본(comparableDurations) 중앙값의 ratio배 이상 + 중앙값보다 minDeltaSeconds 이상 길고 + 이전 P95 초과.
 * 표본이 minSamples보다 적거나 중앙값이 0이면 판정하지 않는다(null).
 */
export function durationSpike(prior: number[], current: number, rule: DurationSpikeRule = DEFAULT_DURATION_SPIKE_RULE) {
  if (prior.length < rule.minSamples) return null;
  const base = comparableDurations(prior);
  const median = medianOf(base)!;
  const p95 = percentileOf(base, 0.95)!;
  const ratio = median > 0 ? current / median : 0;
  const hit = median > 0 && ratio >= rule.ratio && current - median >= rule.minDeltaSeconds && current > p95;
  return { hit, ratio, median, p95, samples: base.length };
}

export interface ReplayRun {
  key: string;
  startedAt: string;
  seconds: number;
}

/**
 * 과거 실행을 시간순으로 다시 돌려, 각 실행 시점에 규칙을 적용했다면 급증으로 판정됐을지 표시한다(왓이프용 근사).
 * 서버는 30일 표본을 쓰지만 여기서는 넘겨준 실행만 표본으로 쓴다. 반환: 판정된 실행의 인덱스 집합(입력 순서 기준).
 */
export function replayDurationSpikes(runs: ReplayRun[], rule: DurationSpikeRule): Set<number> {
  const order = runs.map((r, i) => ({ r, i })).sort((a, b) => a.r.startedAt.localeCompare(b.r.startedAt));
  const history = new Map<string, number[]>();
  const hits = new Set<number>();
  for (const { r, i } of order) {
    const prior = history.get(r.key) ?? [];
    if (durationSpike(prior, r.seconds, rule)?.hit) hits.add(i);
    history.set(r.key, [...prior, r.seconds]);
  }
  return hits;
}
