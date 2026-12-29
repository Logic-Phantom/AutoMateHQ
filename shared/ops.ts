// AI Operations(이상 징후·AI 장애 분석·복구 Runbook·건강 점수·연동 관리) 공용 정의.
// 값 문자열은 DB에 그대로 저장되므로 바꾸지 않는다. 화면과 Worker가 같은 정의를 쓴다.
import { z } from 'zod';

// ---------------- 이상 징후 ----------------
export const ANOMALY_SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'] as const;
export type AnomalySeverity = (typeof ANOMALY_SEVERITIES)[number];
export const ANOMALY_SEVERITY_RANK: Record<AnomalySeverity, number> = { INFO: 0, WARNING: 1, CRITICAL: 2 };
export const ANOMALY_SEVERITY_LABEL: Record<AnomalySeverity, string> = {
  INFO: '참고',
  WARNING: '주의',
  CRITICAL: '심각',
};

export const ANOMALY_STATUSES = ['open', 'acknowledged', 'ignored', 'resolved'] as const;
export type AnomalyStatus = (typeof ANOMALY_STATUSES)[number];
export const ANOMALY_STATUS_LABEL: Record<AnomalyStatus, string> = {
  open: '새로 감지',
  acknowledged: '확인함',
  ignored: '무시',
  resolved: '해결됨',
};

export const ANOMALY_TYPES = [
  'DURATION_SPIKE',
  'DURATION_TREND',
  'FAILURE_BURST',
  'FAILURE_RATE_SPIKE',
  'SCHEDULE_DELAY',
  'REPEATED_MISS',
  'PUBLICATION_GAP',
  'PUBLICATION_STUCK',
  'PUBLICATION_NO_URL',
  'PUBLICATION_LATENCY',
  'PUBLICATION_OVERDUE',
  'PUBLICATION_NOT_FOUND',
  'HEARTBEAT_LATE',
  'HEARTBEAT_STUCK',
  'PARTIAL_STREAK',
] as const;
export type AnomalyType = (typeof ANOMALY_TYPES)[number];
export const ANOMALY_TYPE_LABEL: Record<AnomalyType, string> = {
  DURATION_SPIKE: '실행 시간 급증',
  DURATION_TREND: '실행 시간 증가 추세',
  FAILURE_BURST: '반복 실패',
  FAILURE_RATE_SPIKE: '실패율 급증',
  SCHEDULE_DELAY: '예약 실행 지연 반복',
  REPEATED_MISS: '예약 실행 누락 반복',
  PUBLICATION_GAP: '실행 성공·게시 미확인',
  PUBLICATION_STUCK: '게시 상태 장시간 미확정',
  PUBLICATION_NO_URL: '게시 URL 미확보',
  PUBLICATION_LATENCY: '생성→게시 소요 증가',
  PUBLICATION_OVERDUE: '예약 게시 결과 미확인',
  PUBLICATION_NOT_FOUND: '게시물이 플랫폼에서 안 보임',
  HEARTBEAT_LATE: 'Heartbeat 수신 지연',
  HEARTBEAT_STUCK: '시작 후 완료 미수신',
  PARTIAL_STREAK: '성공했지만 일부 실패 반복',
};
/** 이상 징후 그룹(화면 필터·문서용) */
export const ANOMALY_GROUP: Record<AnomalyType, 'duration' | 'failure' | 'schedule' | 'publication' | 'heartbeat'> = {
  DURATION_SPIKE: 'duration',
  DURATION_TREND: 'duration',
  FAILURE_BURST: 'failure',
  FAILURE_RATE_SPIKE: 'failure',
  SCHEDULE_DELAY: 'schedule',
  REPEATED_MISS: 'schedule',
  PUBLICATION_GAP: 'publication',
  PUBLICATION_STUCK: 'publication',
  PUBLICATION_NO_URL: 'publication',
  PUBLICATION_LATENCY: 'publication',
  PUBLICATION_OVERDUE: 'publication',
  PUBLICATION_NOT_FOUND: 'publication',
  HEARTBEAT_LATE: 'heartbeat',
  HEARTBEAT_STUCK: 'heartbeat',
  PARTIAL_STREAK: 'failure',
};
/** 이상 징후에서 만든 장애의 category 접두사. 기존 프로젝트 상태 판정(classifier)에는 반영하지 않는다. */
export const ANOMALY_INCIDENT_PREFIX = 'ANOMALY_';

// ---------------- AI 분석 ----------------
export const ANALYSIS_STATUSES = [
  'collecting',
  'rule_done',
  'ai_requested',
  'ai_completed',
  'ai_failed',
  'ai_no_reply',
  'failed',
] as const;
export type AnalysisStatus = (typeof ANALYSIS_STATUSES)[number];
export const ANALYSIS_STATUS_LABEL: Record<AnalysisStatus, string> = {
  collecting: '데이터 수집 중',
  rule_done: '규칙 기반 분석 완료(AI 아님)',
  ai_requested: 'AI 분석 요청됨(결과 대기)',
  ai_completed: 'AI 분석 완료',
  ai_failed: 'AI 분석 실패',
  ai_no_reply: 'AI 결과 미회신',
  failed: '분석 실패',
};
export const ANALYSIS_INFLIGHT: AnalysisStatus[] = ['collecting', 'ai_requested'];
/** Routine 결과 회신을 기다리는 최대 시간. 지나면 ai_no_reply로 바꿔 재요청할 수 있게 한다. */
export const ANALYSIS_REPLY_TIMEOUT_HOURS = 6;

export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];
export const CONFIDENCE_LABEL: Record<Confidence, string> = { high: '높음', medium: '보통', low: '낮음' };

// ---------------- 복구 Runbook ----------------
export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
export const RISK_LABEL: Record<RiskLevel, string> = {
  LOW: '낮음(조회·점검)',
  MEDIUM: '보통(외부 실행)',
  HIGH: '높음(설정·외부 변경)',
};

/** 실행기가 코드에 있는 내부 Action Type만 허용한다. LLM이 만든 명령·URL은 어떤 경우에도 실행하지 않는다. */
export const RUNBOOK_ACTION_TYPES = [
  'github.rerun_failed_jobs',
  'github.rerun_all',
  'github.workflow_dispatch',
  'github.test_and_sync',
  'heartbeat.status_check',
  'kakao.token_status_check',
  'routine.reply_status_check',
  'publication.status_review',
  'analysis.duration_review',
  'analysis.error_review',
  'manual.github_token_rotation',
] as const;
export type RunbookActionType = (typeof RUNBOOK_ACTION_TYPES)[number];

export interface RunbookDefinition {
  key: string;
  name: string;
  description: string;
  /** 적용 장애 유형(incidents.category) */
  incidentCategories: string[];
  /** 적용 이상 징후 유형 */
  anomalyTypes: AnomalyType[];
  actionType: RunbookActionType;
  risk: RiskLevel;
  /** 현재 코드에 실행기가 구현되어 있는가. false면 실행 버튼 없이 권장 조치로만 보여 준다. */
  executable: boolean;
  /** 외부 변경이 없는 LOW 조치만 정책에 따라 자동 실행할 수 있다 */
  autoEligible: boolean;
  /** 실행에 필요한 것 */
  requires: ('github' | 'failed_github_run' | 'project')[];
  conditions: string;
  verification: string;
  notImplementedReason?: string;
}

export const RUNBOOKS: RunbookDefinition[] = [
  {
    key: 'rerun-failed-jobs',
    name: '실패 Job 재실행',
    description: '실패한 GitHub Actions run의 실패 job만 다시 실행합니다(기존 승인 기반 재실행과 같은 절차).',
    incidentCategories: ['RUN_FAILED'],
    anomalyTypes: ['FAILURE_BURST'],
    actionType: 'github.rerun_failed_jobs',
    risk: 'MEDIUM',
    executable: true,
    autoEligible: false,
    requires: ['github', 'failed_github_run'],
    conditions: '대상 run이 HQ 기록과 GitHub 모두에서 실패 상태이고, 실행 중·성공이 아니며, 5분 내 같은 요청이 없을 것',
    verification:
      '다음 동기화에서 같은 run의 새 시도(run_attempt)가 성공하면 복구, 실패하면 미복구, 6시간 안에 결과가 없으면 미확인',
  },
  {
    key: 'rerun-workflow',
    name: 'Workflow 전체 재실행',
    description: '실패한 run의 모든 job을 다시 실행합니다. 게시·업로드 단계가 있으면 중복 게시 위험이 있습니다.',
    incidentCategories: ['RUN_FAILED'],
    anomalyTypes: [],
    actionType: 'github.rerun_all',
    risk: 'MEDIUM',
    executable: true,
    autoEligible: false,
    requires: ['github', 'failed_github_run'],
    conditions: '실패 Job 재실행과 같음. 업로드/게시 파이프라인은 실제 게시 여부를 먼저 확인',
    verification: '실패 Job 재실행과 같음',
  },
  {
    key: 'dispatch-workflow',
    name: 'Workflow 수동 실행',
    description: '예약 실행이 시작되지 않았을 때 workflow_dispatch로 수동 실행합니다.',
    incidentCategories: ['MISSED_RUN'],
    anomalyTypes: ['REPEATED_MISS', 'SCHEDULE_DELAY'],
    actionType: 'github.workflow_dispatch',
    risk: 'MEDIUM',
    executable: false,
    autoEligible: false,
    requires: ['github', 'project'],
    conditions: '워크플로에 workflow_dispatch 트리거가 있어야 함',
    verification: '다음 동기화에서 새 실행이 성공하면 복구',
    notImplementedReason:
      '추후 구현 대상: HQ에 workflow_dispatch 호출기가 없고, 워크플로마다 입력값·트리거 지원 여부가 달라 확인 없이 실행하지 않습니다. GitHub Actions 화면에서 직접 실행하세요.',
  },
  {
    key: 'github-sync-check',
    name: 'GitHub 연결 테스트 및 동기화',
    description:
      '저장소 접근·워크플로 상태(비활성/삭제)를 확인하고 최근 실행 기록을 즉시 동기화합니다. 외부 변경 없음.',
    incidentCategories: ['COLLECTION_ERROR', 'INTEGRATION_AUTH', 'MISSED_RUN'],
    anomalyTypes: ['REPEATED_MISS'],
    actionType: 'github.test_and_sync',
    risk: 'LOW',
    executable: true,
    autoEligible: true,
    requires: ['github', 'project'],
    conditions: 'GitHub 토큰 연결, 저장소가 등록된 프로젝트',
    verification: '수집 오류가 사라지고 관련 장애가 다음 판정에서 해결되면 복구',
  },
  {
    key: 'heartbeat-check',
    name: 'Heartbeat 연결 상태 확인',
    description: '활성 키 여부, 마지막 수신 시각, 평균 수신 간격, 최근 실패 보고를 점검합니다. 외부 호출 없음.',
    incidentCategories: ['SIGNATURE_MISMATCH', 'MISSED_RUN', 'LONG_RUNNING'],
    anomalyTypes: ['HEARTBEAT_LATE', 'HEARTBEAT_STUCK'],
    actionType: 'heartbeat.status_check',
    risk: 'LOW',
    executable: true,
    autoEligible: true,
    requires: ['project'],
    conditions: '항상 실행 가능(조회 전용)',
    verification: '점검 결과만 남김(복구 판정 대상 아님)',
  },
  {
    key: 'kakao-check',
    name: '카카오 OAuth·토큰 만료 확인',
    description:
      '카카오 연결 상태, refresh token 만료 예정일, 마지막 갱신·발송 결과를 점검합니다. 메시지를 보내지 않습니다.',
    incidentCategories: ['INTEGRATION_AUTH'],
    anomalyTypes: [],
    actionType: 'kakao.token_status_check',
    risk: 'LOW',
    executable: true,
    autoEligible: true,
    requires: [],
    conditions: '항상 실행 가능(조회 전용)',
    verification: '점검 결과만 남김. 재연결은 알림 화면에서 사용자가 직접',
  },
  {
    key: 'routine-check',
    name: 'Routine 실행·결과 회신 상태 확인',
    description: 'Claude Routine 연결, 최근 호출, 결과 회신 대기 작업을 점검합니다. Routine을 호출하지 않습니다.',
    incidentCategories: [],
    anomalyTypes: [],
    actionType: 'routine.reply_status_check',
    risk: 'LOW',
    executable: true,
    autoEligible: true,
    requires: [],
    conditions: '항상 실행 가능(조회 전용)',
    verification: '점검 결과만 남김',
  },
  {
    key: 'publication-review',
    name: '게시 상태 점검(HQ 기록 기준)',
    description:
      '최근 게시 단계·URL·확인 출처와 확인되지 않은 이유를 점검합니다. 글을 다시 올리지 않습니다.',
    incidentCategories: ['PUBLICATION_FAILED'],
    anomalyTypes: [
      'PUBLICATION_GAP',
      'PUBLICATION_STUCK',
      'PUBLICATION_NO_URL',
      'PUBLICATION_LATENCY',
      'PUBLICATION_OVERDUE',
      'PUBLICATION_NOT_FOUND',
    ],
    actionType: 'publication.status_review',
    risk: 'LOW',
    executable: true,
    autoEligible: true,
    requires: ['project'],
    conditions: '항상 실행 가능(조회 전용)',
    verification: '점검 결과만 남김. 실제 게시 여부는 플랫폼에서 확인',
  },
  {
    key: 'duration-review',
    name: '최근 실행 시간 분석',
    description: '워크플로별 최근 실행 시간을 중앙값·P90과 비교하고 가장 느린 실행을 보여 줍니다.',
    incidentCategories: ['LONG_RUNNING'],
    anomalyTypes: ['DURATION_SPIKE', 'DURATION_TREND'],
    actionType: 'analysis.duration_review',
    risk: 'LOW',
    executable: true,
    autoEligible: true,
    requires: ['project'],
    conditions: '항상 실행 가능(조회 전용)',
    verification: '점검 결과만 남김',
  },
  {
    key: 'error-review',
    name: '실행 로그 및 응답 상태 확인',
    description:
      '최근 실패 실행의 오류 코드와, 가능하면 GitHub의 실패 job·step 이름을 모아 보여 줍니다(로그 원문은 받지 않음).',
    incidentCategories: ['RUN_FAILED', 'PUBLICATION_FAILED'],
    anomalyTypes: ['FAILURE_BURST', 'FAILURE_RATE_SPIKE'],
    actionType: 'analysis.error_review',
    risk: 'LOW',
    executable: true,
    autoEligible: true,
    requires: ['project'],
    conditions: '항상 실행 가능. GitHub 미연결이면 HQ 기록만 사용',
    verification: '점검 결과만 남김',
  },
  {
    key: 'github-token-rotation',
    name: 'GitHub 토큰 재발급·교체',
    description: '토큰 만료·권한 오류 시 GitHub에서 새 Fine-grained 토큰을 발급해 연동 설정에 저장합니다.',
    incidentCategories: ['INTEGRATION_AUTH'],
    anomalyTypes: [],
    actionType: 'manual.github_token_rotation',
    risk: 'HIGH',
    executable: false,
    autoEligible: false,
    requires: ['github'],
    conditions: '사용자가 GitHub에서 직접 토큰을 발급해야 함',
    verification: '연동 설정의 GitHub 테스트가 정상이면 복구',
    notImplementedReason:
      '토큰 변경은 HQ·AI가 대신하지 않습니다(조치 계획만 제공). 연동 설정 화면에서 직접 교체하세요.',
  },
];

export const RUNBOOK_BY_KEY = new Map(RUNBOOKS.map((r) => [r.key, r]));

/** 장애 category·이상 징후 유형에 맞는 Runbook(실행 가능한 것 우선, 위험 낮은 것 우선) */
export function runbooksFor(opts: {
  incidentCategory?: string | null;
  anomalyType?: string | null;
}): RunbookDefinition[] {
  const anomalyType =
    opts.anomalyType ??
    (opts.incidentCategory?.startsWith(ANOMALY_INCIDENT_PREFIX)
      ? opts.incidentCategory.slice(ANOMALY_INCIDENT_PREFIX.length)
      : null);
  const rank = { LOW: 0, MEDIUM: 1, HIGH: 2 } as const;
  return RUNBOOKS.filter(
    (r) =>
      (opts.incidentCategory && r.incidentCategories.includes(opts.incidentCategory)) ||
      (anomalyType && (r.anomalyTypes as string[]).includes(anomalyType)),
  ).sort((a, b) => Number(b.executable) - Number(a.executable) || rank[a.risk] - rank[b.risk]);
}

export const EXECUTION_STATUS_LABEL: Record<string, string> = {
  requested: '요청 접수',
  running: '실행 중',
  succeeded: '실행 완료',
  failed: '실행 실패',
  rejected: '사전 검증 거부',
};
export const VERIFICATION_STATUS_LABEL: Record<string, string> = {
  not_applicable: '점검(복구 판정 없음)',
  pending: '결과 확인 중',
  recovered: '복구 성공',
  not_recovered: '복구 실패',
  unverified: '복구 미확인',
};
/** 외부 실행 후 복구 여부를 확인하는 최대 대기 시간 */
export const RECOVERY_VERIFY_HOURS = 6;

// ---------------- 건강 점수 ----------------
export const HEALTH_PERIODS = [7, 14, 30] as const;
export type HealthPeriod = (typeof HEALTH_PERIODS)[number];
export const HEALTH_GRADES = ['EXCELLENT', 'GOOD', 'NORMAL', 'WARNING', 'CRITICAL'] as const;
export type HealthGrade = (typeof HEALTH_GRADES)[number];
export const HEALTH_GRADE_LABEL: Record<HealthGrade, string> = {
  EXCELLENT: '매우 좋음',
  GOOD: '좋음',
  NORMAL: '보통',
  WARNING: '주의',
  CRITICAL: '위험',
};
export function gradeOf(score: number): HealthGrade {
  if (score >= 90) return 'EXCELLENT';
  if (score >= 80) return 'GOOD';
  if (score >= 70) return 'NORMAL';
  if (score >= 50) return 'WARNING';
  return 'CRITICAL';
}
export const HEALTH_COMPONENTS = [
  'success_rate',
  'schedule_adherence',
  'deliverable_completion',
  'incident_frequency',
  'integration_freshness',
] as const;
export type HealthComponentKey = (typeof HEALTH_COMPONENTS)[number];
export const HEALTH_WEIGHTS: Record<HealthComponentKey, number> = {
  success_rate: 30,
  schedule_adherence: 25,
  deliverable_completion: 25,
  incident_frequency: 10,
  integration_freshness: 10,
};
export const HEALTH_COMPONENT_LABEL: Record<HealthComponentKey, string> = {
  success_rate: '실행 성공률',
  schedule_adherence: '예약 시간 준수율',
  deliverable_completion: '실제 결과물 완료율',
  incident_frequency: '반복 장애 빈도',
  integration_freshness: '연동 상태·데이터 신선도',
};
/** 이 가중치 이상 평가 가능해야 숫자를 보여 준다 */
export const HEALTH_MIN_EVALUABLE_WEIGHT = 40;
/** 하루 사이 이만큼 떨어지면 ‘급락’ */
export const HEALTH_DROP_ALERT_POINTS = 15;

// ---------------- 연동 상태 ----------------
export const INTEGRATION_HEALTH_STATES = [
  'CONNECTED',
  'EXPIRING',
  'EXPIRED',
  'DISCONNECTED',
  'ERROR',
  'UNKNOWN',
] as const;
export type IntegrationHealthState = (typeof INTEGRATION_HEALTH_STATES)[number];
export const INTEGRATION_HEALTH_LABEL: Record<IntegrationHealthState, string> = {
  CONNECTED: '정상',
  EXPIRING: '만료 임박',
  EXPIRED: '만료',
  DISCONNECTED: '미연결',
  ERROR: '오류',
  UNKNOWN: '확인 불가',
};
/** 만료 알림 단계(일) */
export const EXPIRY_STAGES = [30, 14, 7, 3, 1] as const;

// ---------------- 알림 정책 ----------------
export interface OpsAlertPolicy {
  /** CRITICAL 이상 징후·복구 결과·만료 임박 즉시 알림 */
  opsAlertsEnabled: boolean;
  /** 이 등급 이상만 즉시 알림(기본 CRITICAL) */
  minSeverity: AnomalySeverity;
  /** 프로젝트별 덮어쓰기: { [projectId]: { enabled, minSeverity } } */
  projectOverrides: Record<string, { enabled: boolean; minSeverity?: AnomalySeverity }>;
}
export const DEFAULT_OPS_ALERT_POLICY: OpsAlertPolicy = {
  opsAlertsEnabled: true,
  minSeverity: 'CRITICAL',
  projectOverrides: {},
};

export interface RunbookSettings {
  /** LOW 위험(조회·점검) Runbook을 이상 징후·분석 시 자동 실행할지 */
  autoExecuteLowRisk: boolean;
}
export const DEFAULT_RUNBOOK_SETTINGS: RunbookSettings = { autoExecuteLowRisk: false };

// ---------------- API 입력 스키마 ----------------
export const anomalyActionSchema = z.object({ note: z.string().trim().max(500).optional() });

export const aiAnalysisRequestSchema = z.object({
  /** false면 규칙 기반 분석만(외부 호출 없음) */
  useRoutine: z.boolean().default(true),
  instructions: z.string().trim().max(1000).optional(),
});

export const runbookExecuteSchema = z.object({
  projectId: z.number().int().positive().optional(),
  incidentId: z.number().int().positive().optional(),
  anomalyId: z.number().int().positive().optional(),
  analysisId: z.number().int().positive().optional(),
  runId: z.number().int().positive().optional(),
  idempotencyKey: z.string().min(8).max(100),
  /** MEDIUM 이상은 승인 모달에서 보내는 확인 문구가 필요하다 */
  confirm: z.literal('EXECUTE').optional(),
});

export const runbookSettingsSchema = z.object({ autoExecuteLowRisk: z.boolean() });

export const githubExpirySchema = z.object({
  /** YYYY-MM-DD. null이면 사용자 입력 값 삭제 */
  expiresAt: z.string().date().nullable(),
});

export const opsAlertPolicySchema = z.object({
  opsAlertsEnabled: z.boolean().optional(),
  minSeverity: z.enum(ANOMALY_SEVERITIES).optional(),
  projectOverrides: z
    .record(
      z.string().regex(/^\d+$/),
      z.object({ enabled: z.boolean(), minSeverity: z.enum(ANOMALY_SEVERITIES).optional() }),
    )
    .refine((m) => Object.keys(m).length <= 200, '프로젝트는 200개 이하')
    .optional(),
});

/** Routine이 결과 회신에 담는 구조화 분석(선택). HQ가 검증·마스킹 후 저장한다. */
export const routineAnalysisSchema = z.object({
  summary: z.string().trim().max(2000).optional(),
  facts: z.array(z.string().trim().max(500)).max(30).optional(),
  hypotheses: z
    .array(
      z.object({
        title: z.string().trim().max(300),
        confidence: z.enum(CONFIDENCE_LEVELS).default('low'),
        evidence: z.array(z.string().trim().max(300)).max(10).default([]),
      }),
    )
    .max(10)
    .optional(),
  unknowns: z.array(z.string().trim().max(300)).max(20).optional(),
  recommendations: z.array(z.string().trim().max(300)).max(20).optional(),
  /** 권장 Runbook key. HQ에 등록된 key만 받아들이고 나머지는 버린다 */
  runbooks: z.array(z.string().trim().max(60)).max(5).optional(),
});
export type RoutineAnalysis = z.infer<typeof routineAnalysisSchema>;
