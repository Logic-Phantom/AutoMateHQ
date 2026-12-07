import type { z } from 'zod';
import type { AgentRisk, VerificationStatus } from '../../../../shared/agent';
import type { AppDeps, Env } from '../../env';
import type { Db } from '../../lib/db';

/** Skill 실행 문맥. db는 쿼리 수를 세는 래퍼다(호출당 D1 쿼리 한도 보호). */
export interface SkillContext {
  env: Env;
  db: Db;
  deps: AppDeps;
  now: Date;
  tz: string;
  actor: string;
  taskId: number;
  stepId: number;
  /** 외부 변경 Step의 idempotency key(기존 서비스에 그대로 넘긴다) */
  effectKey: string | null;
  demo: boolean;
}

export interface Verification {
  status: VerificationStatus;
  note: string;
  /** 외부 작업 결과를 나중에 다시 확인해야 하는가(VERIFYING) */
  pending?: boolean;
}

export interface SkillResult<O> {
  output: O;
  /** 기존 도메인 기록(유지보수 작업·Runbook 실행·AI 분석)과의 연결 */
  linked?: { type: 'maintenance_job' | 'runbook_execution' | 'ai_analysis'; id: number } | null;
}

export interface Availability {
  ok: boolean;
  state?: 'not_connected' | 'disabled';
  reason?: string;
}

/** Skill 사용 가능 여부 판단에 쓰는 연동 상태(조회 1~2회로 미리 모아 둔다) */
export interface AvailabilityContext {
  demo: boolean;
  githubConnected: boolean;
  routinePurposes: string[];
}

export interface SkillDefinition<I = Record<string, unknown>, O = Record<string, unknown>> {
  id: string;
  name: string;
  description: string;
  group: 'hq' | 'project' | 'incident' | 'recovery' | 'maintenance' | 'content' | 'extension';
  /** 입력에 따라 위험 등급이 달라질 수 있다(예: Runbook 위험도) */
  risk: AgentRisk | ((input: I) => AgentRisk);
  /** risk가 입력에 따라 달라질 때 목록 화면에 보일 대표 등급 */
  displayRisk?: AgentRisk;
  /** HQ 밖의 상태를 바꾸거나 외부 실행 한도(Claude Routine 등)를 소모하는가 */
  external: boolean | ((input: I) => boolean);
  /** HQ·외부 상태를 바꾸지 않는가 */
  readOnly: boolean;
  /** 개발자가 코드로 연결한 실행기가 있는가. false면 계획에 넣지 않고 ‘미연결’로 안내한다 */
  enabled: boolean;
  disabledReason?: string;
  projectScoped: boolean;
  inputSchema: z.ZodType<I>;
  outputSchema: z.ZodType<O>;
  timeoutMs: number;
  /** 최대 시도 횟수. 외부 변경 Skill은 1(자동 재시도 없음) */
  maxAttempts: number;
  /** 같은 idempotency key로 다시 호출해도 기존 서비스가 중복 실행하지 않는가(중단 후 복구 시 재호출 허용) */
  idempotentByKey?: boolean;
  /** 이 Step이 쓸 D1 쿼리 수 상한 추정(예산 계산용) */
  queryCost: number;
  availability?: (ctx: AvailabilityContext) => Availability;
  /** 외부 변경 중복 방지 키(같은 날·같은 대상·같은 조치). 읽기 Skill은 null */
  effectKey?: (input: I, localDate: string) => string | null;
  /** 사전 허용 목록에 쓰는 키(기본 skill id) */
  allowKey?: (input: I) => string;
  /** 승인 후 실행 직전 상태 재확인. 실패 사유를 돌려주면 실행하지 않는다 */
  precheck?: (ctx: SkillContext, input: I) => Promise<string | null>;
  execute: (ctx: SkillContext, input: I) => Promise<SkillResult<O>>;
  verify: (ctx: SkillContext, input: I, result: SkillResult<O>) => Verification | Promise<Verification>;
  /** VERIFYING 상태에서 연결된 기록을 다시 읽어 확인한다(외부 재실행 없음) */
  reverify?: (ctx: SkillContext, linked: { type: string; id: number }) => Promise<Verification>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 레지스트리는 서로 다른 입력·출력 타입의 Skill을 함께 담는다
export type AnySkill = SkillDefinition<any, any>;

export function riskOf(skill: AnySkill, input: unknown): AgentRisk {
  return typeof skill.risk === 'function' ? skill.risk(input) : skill.risk;
}

export function externalOf(skill: AnySkill, input: unknown): boolean {
  return typeof skill.external === 'function' ? skill.external(input) : skill.external;
}
