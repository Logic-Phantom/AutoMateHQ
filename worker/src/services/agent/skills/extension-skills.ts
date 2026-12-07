// 실행 인터페이스가 아직 없는 Skill. 확장 지점만 남기고 비활성화한다.
// 실행기를 붙이려면: 1) 공식 연동 계약 확인 2) execute/verify 구현 3) enabled=true 4) 위험 등급·승인 정책 재검토 5) 테스트.
// 비활성 Skill은 계획에 들어가지 않고, 실행기에 도달해도 예외를 던진다(가짜 성공 없음).
import { z } from 'zod';
import { AppError } from '../../../lib/http';
import type { AgentRisk } from '../../../../../shared/agent';
import type { SkillDefinition } from '../types';

function notConnected(
  id: string,
  name: string,
  risk: AgentRisk,
  reason: string,
  group: SkillDefinition['group'] = 'extension',
): SkillDefinition {
  return {
    id,
    name,
    description: reason,
    group,
    risk,
    external: true,
    readOnly: risk === 'A0',
    enabled: false,
    disabledReason: reason,
    projectScoped: false,
    inputSchema: z.looseObject({}),
    outputSchema: z.looseObject({}),
    timeoutMs: 1_000,
    maxAttempts: 1,
    queryCost: 0,
    async execute() {
      throw new AppError(409, 'SKILL_NOT_CONNECTED', reason);
    },
    verify: () => ({ status: 'FAILED', note: reason }),
  };
}

export const EXTENSION_SKILLS: SkillDefinition[] = [
  notConnected(
    'content.generate',
    '콘텐츠 제작',
    'A3',
    'HQ에는 각 프로젝트의 제작 파이프라인을 실행하는 계약이 없습니다. 제작은 각 프로젝트의 예약 Workflow·루틴이 담당합니다(workflow_dispatch 실행기 미구현).',
    'content',
  ),
  notConnected(
    'content.publish',
    '콘텐츠 게시',
    'A3',
    'HQ에는 YouTube·Instagram·Threads·Facebook 게시 API 연동이 없습니다. 게시는 각 프로젝트 파이프라인이 하고, HQ는 결과만 추적합니다.',
    'content',
  ),
  notConnected(
    'publication.analytics',
    '게시 성과 분석',
    'A0',
    '플랫폼 공식 통계 API가 연결되지 않았습니다.',
    'content',
  ),
  notConnected(
    'browser.search',
    '웹 검색',
    'A0',
    '무료로 쓸 수 있는 검색·브라우저 실행 인터페이스가 연결되지 않았습니다(Browser Rendering 등 유료 가능성 있는 서비스 미사용).',
  ),
  notConnected('browser.execute', '브라우저 작업', 'A3', '브라우저 자동화 실행기가 없습니다.'),
  notConnected('mail.search', '메일 검색', 'A0', '메일 연동이 없습니다.'),
  notConnected('mail.draft', '메일 초안', 'A1', '메일 연동이 없습니다.'),
  notConnected('calendar.manage', '일정 관리', 'A3', '캘린더 연동이 없습니다.'),
  notConnected(
    'life.booking',
    '예약·결제 대행',
    'A4',
    '결제·예약은 되돌리기 어려운 작업이라 연결하지 않습니다(A4 차단).',
  ),
];
