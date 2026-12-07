// Skill 허용 목록. 여기 코드로 등록된 Skill만 실행된다. DB 값·명령 문자열·외부 데이터로는 Skill을 만들거나 켤 수 없다.
import type { AgentSettingsDto, ApprovalPolicy, SkillDto, SkillState } from '../../../../../shared/agent';
import { AppError } from '../../../lib/http';
import { approvalPolicyFor } from '../policy';
import type { AnySkill, AvailabilityContext } from '../types';
import { externalOf, riskOf } from '../types';
import { incidentAnalyze, routineAudit, routineDraftPr, routinePropose, runbookExecute } from './action-skills';
import { contentStatus, publicationList, publicationVerify } from './content-skills';
import { EXTENSION_SKILLS } from './extension-skills';
import {
  anomalyInspect,
  anomalyList,
  hqStatus,
  incidentInspect,
  incidentList,
  projectExecutions,
  projectHealth,
  projectInspect,
  projectList,
  runbookRecommend,
} from './read-skills';

const SKILLS: AnySkill[] = [
  hqStatus,
  projectList,
  projectInspect,
  projectHealth,
  projectExecutions,
  anomalyList,
  anomalyInspect,
  incidentList,
  incidentInspect,
  incidentAnalyze,
  runbookRecommend,
  runbookExecute,
  routineAudit,
  routinePropose,
  routineDraftPr,
  contentStatus,
  publicationList,
  publicationVerify,
  ...EXTENSION_SKILLS,
];
const BY_ID = new Map(SKILLS.map((s) => [s.id, s]));

export function getSkill(id: string): AnySkill | null {
  return BY_ID.get(id) ?? null;
}

export function requireSkill(id: string): AnySkill {
  const s = BY_ID.get(id);
  if (!s) throw new AppError(400, 'SKILL_UNKNOWN', `등록되지 않은 Skill입니다: ${id.slice(0, 60)}`);
  return s;
}

export function allSkills(): AnySkill[] {
  return [...SKILLS];
}

/** 입력 검증(Zod). 실패하면 실행하지 않는다 */
export function validateSkillInput(id: string, input: unknown): Record<string, unknown> {
  const skill = requireSkill(id);
  const parsed = skill.inputSchema.safeParse(input);
  if (!parsed.success)
    throw new AppError(
      400,
      'SKILL_INPUT_INVALID',
      `${skill.name} 입력값이 올바르지 않습니다.`,
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  return parsed.data as Record<string, unknown>;
}

/** 출력 검증(Zod). 실패하면 결과를 저장하지 않고 실패로 처리한다 */
export function validateSkillOutput(id: string, output: unknown): Record<string, unknown> {
  const skill = requireSkill(id);
  const parsed = skill.outputSchema.safeParse(output);
  if (!parsed.success) throw new AppError(500, 'SKILL_OUTPUT_INVALID', `${skill.name} 결과 형식이 올바르지 않습니다.`);
  return parsed.data as Record<string, unknown>;
}

function inputFields(skill: AnySkill): string[] {
  const shape = (skill.inputSchema as unknown as { shape?: Record<string, unknown> }).shape;
  return shape ? Object.keys(shape) : [];
}

/** 화면 표시용 Skill 목록: 활성화 / 승인 필요 / 미연결 / 비활성화 / 실행 불가 */
export function listSkills(avail: AvailabilityContext, settings: AgentSettingsDto): SkillDto[] {
  return SKILLS.map((s) => {
    const risk = typeof s.risk === 'function' ? (s.displayRisk ?? 'A2') : riskOf(s, {});
    const approval: ApprovalPolicy = approvalPolicyFor({
      skillId: s.id,
      allowKey: s.id,
      risk,
      external: typeof s.external === 'function' ? true : s.external,
      autoAllowed: settings.autoAllowedSkills,
    });
    let state: SkillState;
    let reason: string | null;
    const a = s.availability?.(avail);
    if (!s.enabled) {
      state = 'not_connected';
      reason = s.disabledReason ?? null;
    } else if (!settings.enabled) {
      state = 'disabled';
      reason = 'Agent 기능이 꺼져 있습니다.';
    } else if (approval === 'blocked') {
      state = 'blocked';
      reason = 'A4 작업은 실행하지 않습니다.';
    } else if (a && !a.ok) {
      state = a.state ?? 'not_connected';
      reason = a.reason ?? null;
    } else {
      state = approval === 'required' ? 'approval_required' : 'enabled';
      reason =
        a?.reason ?? (typeof s.risk === 'function' ? '위험 등급은 입력(예: Runbook 위험도)에 따라 정해집니다.' : null);
    }
    return {
      id: s.id,
      name: s.name,
      description: s.description,
      group: s.group,
      risk,
      approval,
      external: externalOf(s, {}),
      readOnly: s.readOnly,
      timeoutMs: s.timeoutMs,
      maxAttempts: s.maxAttempts,
      state,
      reason,
      inputFields: inputFields(s),
    };
  });
}
