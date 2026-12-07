// 의도 사전. 단어를 추가해 해석 범위를 넓힐 수 있다(코드 리뷰 대상). 의도마다 쓸 수 있는 Skill은 plan-builder가 정한다.

export type IntentId =
  | 'status_overview'
  | 'project_list'
  | 'project_inspect'
  | 'incident_review'
  | 'instability'
  | 'health'
  | 'anomaly_review'
  | 'executions'
  | 'content_status'
  | 'maintenance_audit'
  | 'recovery'
  | 'unsupported'
  | 'unknown';

export interface IntentDef {
  id: IntentId;
  label: string;
  /** 이 구문이 있으면 신뢰도 0.9 */
  strong: string[];
  /** 이 단어만 있으면 0.65(여러 개면 조금씩 올림) */
  weak: string[];
}

export const INTENTS: IntentDef[] = [
  {
    id: 'recovery',
    label: '복구 가능한 장애 처리 계획',
    strong: ['복구 가능한', '복구할 수 있는', '장애 복구', '복구 계획', '처리 계획', '복구해'],
    weak: ['복구', 'runbook', '런북'],
  },
  {
    id: 'instability',
    label: '불안정 프로젝트 비교',
    strong: ['가장 불안정', '불안정했던', '불안정한 프로젝트', '위험도 비교', '가장 많이 실패', '제일 문제'],
    weak: ['불안정', '위험도'],
  },
  {
    id: 'maintenance_audit',
    label: '프로젝트 점검·개선안(Routine)',
    strong: ['코드 점검', '저장소 분석', '개선안', '개선할 부분', '코드 리뷰', '저장소 점검', 'draft pr', '개선 제안'],
    weak: ['리팩터링', '코드 품질', '개선'],
  },
  {
    id: 'content_status',
    label: '콘텐츠 제작·게시 현황',
    strong: ['콘텐츠 상태', '게시 확인', '게시 상태', '업로드 상태', '제작 및 게시', '게시 현황', '자동화 진행 상황'],
    weak: ['콘텐츠', '게시', '업로드', '유튜브', '인스타', '스레드', '페이스북', '쇼츠'],
  },
  {
    id: 'incident_review',
    label: '장애·실패 확인',
    strong: ['최근 실패', '문제 프로젝트', '장애 분석', '실패 원인', '장애 원인', '문제가 있는'],
    weak: ['장애', '실패', '오류', '에러', '문제'],
  },
  {
    id: 'anomaly_review',
    label: '이상 징후 확인',
    strong: ['이상 징후', '이상징후', 'anomaly'],
    weak: ['징후', '이상'],
  },
  {
    id: 'health',
    label: '건강 점수 조회',
    strong: ['건강 점수', '헬스 점수', 'health score'],
    weak: ['안정성', '건강'],
  },
  {
    id: 'executions',
    label: '실행 내역 조회',
    strong: ['실행 내역', '실행 이력', '최근 실행', '실행 기록', 'actions 실행'],
    weak: ['워크플로', 'workflow', '실행'],
  },
  {
    id: 'project_list',
    label: '프로젝트 목록',
    strong: ['프로젝트 목록', '등록된 프로젝트', '프로젝트 리스트'],
    weak: ['목록'],
  },
  {
    id: 'status_overview',
    label: '전체 운영 현황',
    strong: ['전체 상태', '모든 프로젝트', '오늘 현황', '전체 현황', '운영 현황', '전체 프로젝트'],
    weak: ['현황', '상태'],
  },
  {
    id: 'project_inspect',
    label: '프로젝트 상세 점검',
    strong: [],
    weak: [],
  },
];

export const INTENT_LABEL: Record<IntentId, string> = {
  ...(Object.fromEntries(INTENTS.map((i) => [i.id, i.label])) as Record<IntentId, string>),
  unsupported: '연결되지 않은 기능',
  unknown: '해석 불가',
};

/** 실행 인터페이스가 없는 요청. 감지되면 계획에 ‘미연결’로 표시하고 실행하지 않는다 */
export const UNSUPPORTED_CAPABILITIES: { capability: string; label: string; patterns: RegExp[]; reason: string }[] = [
  {
    capability: 'content.generate',
    label: '콘텐츠 새로 제작',
    patterns: [/(콘텐츠|영상|쇼츠|카드\s*뉴스|게시물|포스트|릴스).{0,20}(제작|만들|생성)/, /새로\s*제작/],
    reason:
      'HQ에는 각 프로젝트의 제작 파이프라인을 실행하는 연동 계약이 없습니다(제작은 각 프로젝트 예약 Workflow·루틴 담당).',
  },
  {
    capability: 'content.publish',
    label: '외부 게시',
    patterns: [/게시해|올려|업로드해|포스팅해|발행해/],
    reason: 'HQ에는 YouTube·Instagram·Threads·Facebook 게시 API 연동이 없습니다. HQ는 게시 결과만 추적합니다.',
  },
  {
    capability: 'mail',
    label: '메일',
    patterns: [/메일|이메일|gmail/],
    reason: '메일 연동이 없습니다.',
  },
  {
    capability: 'calendar.manage',
    label: '일정',
    patterns: [/일정\s*(잡|등록|추가|변경)|캘린더/],
    reason: '캘린더 연동이 없습니다.',
  },
  {
    capability: 'life.booking',
    label: '예약·결제·전화',
    patterns: [/결제|예매|예약해|전화해|주문해/],
    reason: '결제·예약·전화 대행은 되돌리기 어려운 작업(A4)이라 연결하지 않습니다.',
  },
  {
    capability: 'browser',
    label: '웹 검색·브라우저 작업',
    patterns: [/검색해|웹에서|브라우저|사이트에\s*들어가/],
    reason: '무료로 쓸 수 있는 브라우저 실행 인터페이스가 연결되지 않았습니다.',
  },
  {
    capability: 'destructive',
    label: '삭제·Secret·계정 변경',
    patterns: [/삭제해|지워|secret\s*(교체|변경)|토큰\s*(교체|재발급|변경)|연결\s*해제|비밀번호\s*변경/],
    reason: '데이터 삭제·Secret 교체·계정 변경·연동 해제는 A4로 Agent가 실행하지 않습니다(해당 화면에서 직접 하세요).',
  },
];

export const COMMAND_EXAMPLES = [
  '오늘 전체 프로젝트 상태를 확인해 줘',
  '최근 7일간 가장 불안정했던 프로젝트를 찾아줘',
  '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘',
  '유튜브와 인스타그램 자동화 진행 상황을 확인해 줘',
  '현재 이상 징후를 정리해 줘',
  '콘텐츠 자동화 프로젝트들의 오늘 제작 및 게시 상태를 정리해 줘',
];
