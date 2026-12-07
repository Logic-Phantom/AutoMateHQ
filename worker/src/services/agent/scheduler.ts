import { AGENT_LIMITS } from '../../../../shared/agent';
import type { AppDeps, Env } from '../../env';
import { processAgentQueue } from './executor';

/**
 * 기존 SchedulerAlarm tick의 마지막 독립 단계. 기존 알람 시각·잠금·단계 순서는 바꾸지 않는다.
 * - 호출당 D1 쿼리 50개 한도(Workers Free) 안에 머물도록 기존 단계가 가벼운 :10·:40 tick에서만 처리한다.
 *   측정값(테스트 하네스): 기존 단계만 :10·:40 ≈ 16쿼리, :20/:50(이상 징후) ≈ 20, :30(건강 점수) ≈ 32, :00 ≈ 50 이상
 * - tick당 Task 1개·Step 2개·쿼리 최대 24개(앞 단계 사용량을 빼고 남은 몫만). 앞 단계가 무거웠으면 건너뛴다. 남은 일은 D1에 남아 다음 tick 또는 화면 요청이 이어서 처리한다
 * - 샘플 모드에는 알람이 없으므로 화면의 ‘이어서 실행’ 요청이 처리한다
 */
export function agentSlot(scheduledTime: number): boolean {
  const m = new Date(scheduledTime).getUTCMinutes();
  return (m >= 10 && m < 20) || (m >= 40 && m < 50);
}

/** 호출당 D1 쿼리 한도(Workers Free 50)와 tick 마무리(잠금 해제 등) 여유분 */
const INVOCATION_QUERY_LIMIT = 50;
const TICK_RESERVE = 6;
/** 이보다 적게 남으면 Step 하나도 안전하게 끝낼 수 없으므로 이번 tick은 건너뛴다 */
const MIN_AGENT_BUDGET = 16;

export function agentTickBudget(usedByEarlierSteps: number): number {
  return Math.min(AGENT_LIMITS.queryBudgetPerTick, INVOCATION_QUERY_LIMIT - TICK_RESERVE - usedByEarlierSteps);
}

export async function runAgentStep(env: Env, deps: AppDeps, scheduledTime: number, usedByEarlierSteps = 0) {
  if (!agentSlot(scheduledTime)) return { skipped: 'slot' };
  const queryBudget = agentTickBudget(usedByEarlierSteps);
  if (queryBudget < MIN_AGENT_BUDGET) return { skipped: 'query-budget', usedByEarlierSteps };
  return processAgentQueue(env, deps, { maxSteps: AGENT_LIMITS.stepsPerTick, queryBudget });
}
