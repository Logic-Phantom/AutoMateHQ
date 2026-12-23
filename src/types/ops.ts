// AI Operations API 응답 타입(worker/src/routes/ops.ts·services와 맞춘다)
import type { AutomationSummaryDto } from '@shared/run-summary';
import type {
  AnomalySeverity,
  AnomalyStatus,
  AnomalyType,
  AnalysisStatus,
  Confidence,
  HealthComponentKey,
  HealthGrade,
  IntegrationHealthState,
  RunbookDefinition,
} from '@shared/ops';

export interface AnomalyDto {
  id: number;
  projectId: number;
  projectName: string | null;
  fingerprint: string;
  type: AnomalyType;
  severity: AnomalySeverity;
  status: AnomalyStatus;
  title: string;
  evidence: Record<string, unknown>;
  baselineValue: number | null;
  currentValue: number | null;
  unit: string;
  recommendedAction: string;
  firstDetectedAt: string;
  lastDetectedAt: string;
  occurrenceCount: number;
  incidentId: number | null;
  statusNote: string | null;
  statusChangedAt: string | null;
  resolvedAt: string | null;
}

export interface AnomalyDetailDto {
  anomaly: AnomalyDto;
  observations: {
    severity: string;
    baselineValue: number | null;
    currentValue: number | null;
    signalKey: string;
    detectedAt: string;
  }[];
  history: AnomalyDto[];
  incident: { id: number; title: string; status: string; severity: string } | null;
  runbooks: RunbookDefinition[];
  rule: string | null;
}

export interface Hypothesis {
  title: string;
  confidence: Confidence;
  evidence: string[];
}
export interface AnalysisBody {
  summary?: string;
  facts: string[];
  hypotheses: Hypothesis[];
  unknowns: string[];
  recommendations: string[];
  runbooks?: string[];
}

export interface AnalysisDto {
  id: number;
  incidentId: number;
  projectId: number | null;
  provider: 'rule_based' | 'claude_routine';
  status: AnalysisStatus;
  maintenanceJobId: number | null;
  routineSessionUrl: string | null;
  summary: string;
  rule: AnalysisBody;
  ai: AnalysisBody | null;
  relatedRuns: {
    id: number;
    status: string;
    workflow: string | null;
    startedAt: string | null;
    durationSeconds: number | null;
    errorCode: string | null;
    error: string | null;
  }[];
  similarIncidents: {
    id: number;
    title: string;
    status: string;
    firstSeenAt: string;
    resolvedAt: string | null;
    projectName: string | null;
    sameProject: boolean;
    analysisSummary: string | null;
  }[];
  recommendedRunbooks: string[];
  dataAccess: { source: string; status: 'ok' | 'unavailable' | 'error' | 'empty'; detail: string }[];
  errorMessage: string | null;
  requestedAt: string;
  completedAt: string | null;
  actor: string;
}

export interface ExecutionDto {
  id: number;
  runbookKey: string;
  runbookName: string;
  actionType: string;
  risk: string;
  projectId: number | null;
  projectName: string | null;
  incidentId: number | null;
  targetRunId: number | null;
  trigger: string;
  status: string;
  verificationStatus: string;
  approval: Record<string, unknown>;
  preState: Record<string, unknown>;
  result: {
    summary?: string;
    findings?: { title: string; severity: string; detail?: string }[];
    verification?: { outcome: string; detail: string; at: string };
  };
  failureReason: string | null;
  verifyDeadlineAt: string | null;
  verifiedAt: string | null;
  actor: string;
  createdAt: string;
}

export interface RunbookCatalogItem extends RunbookDefinition {
  autoExecution: boolean;
  applicableProjects: { id: number; name: string }[];
  stats: {
    total: number;
    succeeded: number;
    failed: number;
    rejected: number;
    recovered: number;
    notRecovered: number;
    lastAt: string | null;
  };
}

export interface HealthComponentDto {
  key: HealthComponentKey;
  label: string;
  weight: number;
  points: number | null;
  ratio: number | null;
  basis: string;
  deductions: string[];
}
export interface ProjectHealthDto {
  projectId: number;
  name: string;
  periodDays: number;
  computedAt: string;
  score: number | null;
  grade: HealthGrade | null;
  evaluableWeight: number;
  dataSufficient: boolean;
  insufficientReason: string | null;
  components: HealthComponentDto[];
  recommendations: string[];
  previousScore: number | null;
  previousDate: string | null;
  change: number | null;
}
export interface HealthSummaryDto {
  average: number | null;
  scoredProjects: number;
  totalProjects: number;
  distribution: Record<string, number>;
  dropping: {
    projectId: number;
    name: string;
    score: number | null;
    grade: HealthGrade | null;
    change: number | null;
  }[];
  mostStable: {
    projectId: number;
    name: string;
    score: number | null;
    grade: HealthGrade | null;
    change: number | null;
  }[];
  needsAttention: {
    projectId: number;
    name: string;
    score: number | null;
    grade: HealthGrade | null;
    change: number | null;
  }[];
}

export interface ExpiryDto {
  expiresAt: string | null;
  source: string | null;
  daysLeft: number | null;
  stage: number | null;
}

export interface IntegrationOverviewDto {
  generatedAt: string;
  github: {
    state: IntegrationHealthState;
    rawStatus: string;
    lastVerifiedAt: string | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    expiry: ExpiryDto;
    manualExpiresAt: string | null;
    details: Record<string, unknown>;
    repositories: {
      projectId: number;
      name: string;
      repo: string;
      access: 'ok' | 'denied' | 'error' | 'unknown';
      lastSyncedAt: string | null;
      errorCode: string | null;
    }[];
    notes: string[];
  };
  kakao: {
    state: IntegrationHealthState;
    rawStatus: string;
    lastVerifiedAt: string | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    expiry: ExpiryDto;
    details: Record<string, unknown>;
    notes: string[];
  };
  routine: {
    state: IntegrationHealthState;
    routines: {
      id: number;
      name: string;
      purpose: string | null;
      routineIdHint: string | null;
      tokenHint: string | null;
      state: IntegrationHealthState;
      rawStatus: string;
      lastVerifiedAt: string | null;
      lastErrorMessage: string | null;
      lastFireAt: string | null;
      lastReplyAt: string | null;
      awaitingReply: number;
      overdueReply: number;
    }[];
    notes: string[];
  };
  heartbeat: {
    projects: {
      projectId: number;
      name: string;
      keyActive: boolean;
      keyHint: string | null;
      lastReceivedAt: string | null;
      averageIntervalHours: number | null;
      failures14d: number;
      signatureMismatches14d: number;
      state: IntegrationHealthState;
    }[];
  };
  webhook: {
    state: IntegrationHealthState;
    secretConfigured: boolean;
    lastReceivedAt: string | null;
    last7d: { valid: number; invalidSignature: number; duplicate: number; failed: number };
    notes: string[];
  };
  expiring: ({ provider: string; name: string } & ExpiryDto)[];
}

export interface OpsSummaryDto {
  generatedAt: string;
  kpi: {
    healthAverage: number | null;
    newAnomalies24h: number;
    openAnomalies: number;
    criticalAnomalies: number;
    openIncidents: number;
    analysesInFlight: number;
    recoveryAwaiting: number;
    recoveryVerifying: number;
    recoverySuccessRate: number | null;
    recoveryDecided: number;
    expiringIntegrations: number;
  };
  anomalyTrend: { date: string; INFO: number; WARNING: number; CRITICAL: number }[];
  anomalies: {
    id: number;
    projectId: number;
    projectName: string;
    severity: AnomalySeverity;
    title: string;
    type: AnomalyType;
    lastDetectedAt: string;
    status: string;
  }[];
  riskyProjects: { projectId: number; name: string; critical: number; warning: number }[];
  analyses: {
    id: number;
    incidentId: number;
    incidentTitle: string | null;
    status: AnalysisStatus;
    provider: string;
    summary: string;
    requestedAt: string;
    completedAt: string | null;
  }[];
  recovery: {
    incidentId: number;
    title: string;
    severity: string;
    projectId: number | null;
    projectName: string | null;
    runbookKey: string | null;
    runbookName: string | null;
    state: 'awaiting_approval' | 'verifying';
    lastSeenAt: string;
  }[];
  health: {
    summary: HealthSummaryDto;
    projects: {
      projectId: number;
      name: string;
      score: number | null;
      grade: HealthGrade | null;
      change: number | null;
      insufficientReason: string | null;
    }[];
  };
  integrations: {
    states: { provider: string; name: string; state: IntegrationHealthState }[];
    expiring: ({ provider: string; name: string } & ExpiryDto)[];
  };
  automations: AutomationSummaryDto[];
}
