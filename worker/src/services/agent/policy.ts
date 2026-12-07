// 위험 등급 → 승인 정책. 사용자 명령·기억·외부 데이터는 이 정책을 바꿀 수 없다(설정 API의 A2 허용 목록만 예외).
import type { AgentRisk, AgentSettingsDto, ApprovalPolicy } from '../../../../shared/agent';
import { AGENT_RISK_RANK } from '../../../../shared/agent';
import type { Db } from '../../lib/db';
import { getSetting } from '../../repositories/common';

export const AGENT_SETTINGS_KEY = 'agent';
export const DEFAULT_AGENT_SETTINGS: AgentSettingsDto = { enabled: true, autoAllowedSkills: [] };

export async function getAgentSettings(db: Db): Promise<AgentSettingsDto> {
  const s = await getSetting<AgentSettingsDto>(db, AGENT_SETTINGS_KEY, DEFAULT_AGENT_SETTINGS);
  return {
    enabled: s.enabled !== false,
    autoAllowedSkills: Array.isArray(s.autoAllowedSkills) ? s.autoAllowedSkills : [],
  };
}

/**
 * A0 읽기 전용 → 승인 없음
 * A1 분석·초안 → HQ 안에서 끝나면 승인 없음, 외부 실행 한도(Claude Routine 등)를 쓰면 승인
 * A2 등록된 자동화 실행 → 사용자가 미리 허용한 Skill만 승인 없음, 나머지는 승인
 * A3 외부 변경 → 항상 작업별 승인
 * A4 되돌리기 어려움 → 차단
 */
export function approvalPolicyFor(opts: {
  skillId: string;
  allowKey: string;
  risk: AgentRisk;
  external: boolean;
  autoAllowed: string[];
}): ApprovalPolicy {
  switch (opts.risk) {
    case 'A0':
      return 'none';
    case 'A1':
      return opts.external ? 'required' : 'none';
    case 'A2':
      return opts.autoAllowed.includes(opts.allowKey) || opts.autoAllowed.includes(opts.skillId) ? 'none' : 'required';
    case 'A3':
      return 'required';
    default:
      return 'blocked';
  }
}

export const maxRisk = (risks: AgentRisk[]): AgentRisk =>
  risks.reduce<AgentRisk>((a, b) => (AGENT_RISK_RANK[b] > AGENT_RISK_RANK[a] ? b : a), 'A0');

/** 허용 목록에는 A2 Skill만 들어갈 수 있다(A3·A4는 설정으로도 자동 실행 불가) */
export function sanitizeAutoAllowed(keys: string[], isA2: (key: string) => boolean): string[] {
  return [...new Set(keys.filter(isA2))].slice(0, 20);
}
