import { ANALYSIS_REPLY_TIMEOUT_HOURS, EXPIRY_STAGES, type IntegrationHealthState } from '../../../../shared/ops';
import type { Env } from '../../env';
import { all, first, parseJson, type Db } from '../../lib/db';
import { getSetting } from '../../repositories/common';
import { listIntegrations, readCredentials, type IntegrationRow } from '../../repositories/integrations';
import type { KakaoTokens } from '../kakao/service';

/**
 * 통합 연동 상태·만료 관리.
 * - 만료일은 실제 근거(API 응답 헤더·저장된 토큰 응답·사용자 입력)가 있을 때만 쓴다. 날짜를 지어내지 않는다.
 * - 마지막 응답이 오래됐다는 이유만으로 ‘만료’라고 판단하지 않는다(별도 경고로만 표시).
 * - 비밀 값 원문은 절대 돌려주지 않는다(앞자리 힌트·존재 여부만).
 */

export interface ExpiryInfo {
  expiresAt: string | null;
  source: 'github_header' | 'manual' | 'kakao_token_response' | null;
  daysLeft: number | null;
  /** 30/14/7/3/1일 전 단계, 0 = 만료, null = 정보 없음 또는 30일 초과 */
  stage: number | null;
}

export function expiryInfo(expiresAt: string | null, source: ExpiryInfo['source'], now: Date): ExpiryInfo {
  if (!expiresAt || Number.isNaN(new Date(expiresAt).getTime()))
    return { expiresAt: null, source: null, daysLeft: null, stage: null };
  const ms = new Date(expiresAt).getTime() - now.getTime();
  const daysLeft = Math.floor(ms / 86_400_000);
  let stage: number | null = null;
  if (ms <= 0) stage = 0;
  else for (const s of EXPIRY_STAGES) if (daysLeft < s) stage = s;
  return { expiresAt, source, daysLeft, stage };
}

/** 저장된 상태 + 만료 정보로 화면 상태를 정한다. */
export function decideIntegrationState(input: {
  status: string | null;
  expiry: ExpiryInfo;
  verifiedAt: string | null;
}): IntegrationHealthState {
  if (!input.status || input.status === 'not_connected') return 'DISCONNECTED';
  if (input.status === 'error' || input.status === 'reauth_required') return 'ERROR';
  if (input.expiry.stage === 0) return 'EXPIRED';
  if (input.expiry.stage !== null) return 'EXPIRING';
  if (input.status === 'connected') return input.verifiedAt ? 'CONNECTED' : 'UNKNOWN';
  return 'UNKNOWN';
}

/** GitHub 응답 헤더 `github-authentication-token-expiration` 값(예: "2027-02-13 00:00:00 UTC", "2027-02-13 09:00:00 +0900") */
export function parseGithubExpiry(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = header.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*(UTC|Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return null;
  const tz =
    !m[3] || m[3] === 'UTC' || m[3] === 'Z' ? 'Z' : m[3].length === 5 ? `${m[3].slice(0, 3)}:${m[3].slice(3)}` : m[3];
  const d = new Date(`${m[1]}T${m[2]}${tz}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export interface ManualIntegrationSettings {
  githubTokenExpiresAt: string | null;
  updatedAt: string | null;
}
export const MANUAL_INTEGRATION_KEY = 'integration_manual';
export const getManualIntegration = (db: Db) =>
  getSetting<ManualIntegrationSettings>(db, MANUAL_INTEGRATION_KEY, { githubTokenExpiresAt: null, updatedAt: null });

const mask = (v: unknown, keep = 6) => (typeof v === 'string' && v ? `${v.slice(0, keep)}…` : null);
const meta = (r: IntegrationRow | undefined) => (r ? parseJson<Record<string, unknown>>(r.metadata_json, {}) : {});

export async function integrationOverview(env: Env, db: Db, now: Date) {
  const iso = now.toISOString();
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const twoWeeksAgo = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const replyCutoff = new Date(now.getTime() - ANALYSIS_REPLY_TIMEOUT_HOURS * 3_600_000).toISOString();
  const [
    integrations,
    manual,
    projects,
    routineJobs,
    webhookStats,
    webhookLast,
    heartbeats,
    hbKeys,
    hbIncidents,
    lastSent,
  ] = await Promise.all([
    listIntegrations(db),
    getManualIntegration(db),
    all<{
      id: number;
      name: string;
      repo_owner: string | null;
      repo_name: string | null;
      last_synced_at: string | null;
      last_sync_error_code: string | null;
      is_active: number;
    }>(
      db,
      `SELECT id, name, repo_owner, repo_name, last_synced_at, last_sync_error_code, is_active FROM projects WHERE deleted_at IS NULL ORDER BY name`,
    ),
    all<{
      integration_id: number | null;
      status: string;
      started_at: string | null;
      completed_at: string | null;
      callback_token_hash: string | null;
    }>(
      db,
      `SELECT integration_id, status, started_at, completed_at, callback_token_hash FROM maintenance_jobs WHERE analysis_kind='claude_routine' AND created_at >= ? ORDER BY id DESC LIMIT 200`,
      new Date(now.getTime() - 30 * 86_400_000).toISOString(),
    ),
    all<{ signature_valid: number; processing_status: string; n: number }>(
      db,
      `SELECT signature_valid, processing_status, COUNT(*) AS n FROM webhook_deliveries WHERE received_at >= ? GROUP BY signature_valid, processing_status`,
      weekAgo,
    ),
    first<{ received_at: string }>(
      db,
      `SELECT received_at FROM webhook_deliveries WHERE signature_valid = 1 ORDER BY received_at DESC LIMIT 1`,
    ),
    all<{ project_id: number; status: string; started_at: string | null }>(
      db,
      `SELECT project_id, status, started_at FROM runs WHERE source_type='heartbeat' AND COALESCE(started_at, created_at) >= ? ORDER BY started_at DESC LIMIT 2000`,
      twoWeeksAgo,
    ),
    all<{ project_id: number; secret_hint: string; created_at: string }>(
      db,
      `SELECT project_id, secret_hint, created_at FROM project_secrets WHERE kind='heartbeat' AND revoked_at IS NULL`,
    ),
    all<{ project_id: number; n: number }>(
      db,
      `SELECT project_id, COUNT(*) AS n FROM incidents WHERE category='SIGNATURE_MISMATCH' AND last_seen_at >= ? GROUP BY project_id`,
      twoWeeksAgo,
    ),
    first<{ sent_at: string | null; status: string; notification_type: string }>(
      db,
      `SELECT sent_at, status, notification_type FROM notification_deliveries WHERE channel='kakao' AND status='sent' ORDER BY id DESC LIMIT 1`,
    ),
  ]);

  // ---- GitHub ----
  const gh = integrations.find((i) => i.provider === 'github');
  const gm = meta(gh);
  const headerExpiry = typeof gm.tokenExpiresAt === 'string' ? gm.tokenExpiresAt : null;
  const ghExpiry = headerExpiry
    ? expiryInfo(headerExpiry, 'github_header', now)
    : manual.githubTokenExpiresAt
      ? expiryInfo(new Date(`${manual.githubTokenExpiresAt}T23:59:59+09:00`).toISOString(), 'manual', now)
      : expiryInfo(null, null, now);
  const repoProjects = projects.filter((p) => p.repo_owner);
  const github = {
    provider: 'github',
    name: 'GitHub',
    state: decideIntegrationState({
      status: gh?.status ?? null,
      expiry: ghExpiry,
      verifiedAt: gh?.last_verified_at ?? null,
    }),
    rawStatus: gh?.status ?? 'not_connected',
    lastVerifiedAt: gh?.last_verified_at ?? null,
    lastErrorCode: gh?.last_error_code ?? null,
    lastErrorMessage: gh?.last_error_message_safe ?? null,
    expiry: ghExpiry,
    manualExpiresAt: manual.githubTokenExpiresAt,
    details: {
      login: gm.login ?? null,
      tokenType: gm.tokenType ?? null,
      tokenHint: typeof gm.tokenHint === 'string' ? gm.tokenHint : null,
      rateLimit: gm.rateLimit ?? null,
      rateLimitRemaining: gm.rateLimitRemaining ?? null,
      rateLimitResetAt: gm.rateLimitResetAt ?? null,
      lastApiOkAt: gm.lastApiOkAt ?? gh?.last_verified_at ?? null,
      permissions: '토큰 권한은 GitHub API로 조회되지 않습니다. 실패 시 401/403 오류 코드로 판단합니다.',
    },
    repositories: repoProjects.map((p) => ({
      projectId: p.id,
      name: p.name,
      repo: `${p.repo_owner}/${p.repo_name}`,
      access: !p.last_synced_at
        ? 'unknown'
        : p.last_sync_error_code === 'NOT_FOUND' ||
            p.last_sync_error_code === 'PERMISSION_DENIED' ||
            p.last_sync_error_code === 'AUTH_INVALID'
          ? 'denied'
          : p.last_sync_error_code
            ? 'error'
            : 'ok',
      lastSyncedAt: p.last_synced_at,
      errorCode: p.last_sync_error_code,
    })),
    notes: [] as string[],
  };
  if (gh?.last_verified_at && now.getTime() - new Date(gh.last_verified_at).getTime() > 7 * 86_400_000) {
    github.notes.push('마지막 연결 확인이 7일 이상 지났습니다(만료로 판단하지 않음). 연결 테스트로 확인하세요.');
  }
  if (!ghExpiry.expiresAt && gh?.status === 'connected')
    github.notes.push('만료일 정보가 없습니다. 연결 테스트를 실행하거나 만료일을 직접 입력하세요.');

  // ---- Kakao ----
  const kk = integrations.find((i) => i.provider === 'kakao');
  const km = meta(kk);
  let accessExpiresAt: string | null = null;
  if (kk?.encrypted_credentials && env.HQ_ENCRYPTION_KEY) {
    const tokens = await readCredentials<KakaoTokens>(env, kk).catch(() => null);
    accessExpiresAt = tokens?.accessExpiresAt ?? null; // 만료 시각만 꺼낸다(토큰 값은 버림)
  }
  const kExpiry = expiryInfo(
    typeof km.refreshExpiresAt === 'string' ? km.refreshExpiresAt : null,
    'kakao_token_response',
    now,
  );
  const kakao = {
    provider: 'kakao',
    name: '카카오톡',
    state: decideIntegrationState({
      status: kk?.status ?? null,
      expiry: kExpiry,
      verifiedAt: kk?.last_verified_at ?? null,
    }),
    rawStatus: kk?.status ?? 'not_connected',
    lastVerifiedAt: kk?.last_verified_at ?? null,
    lastErrorCode: kk?.last_error_code ?? null,
    lastErrorMessage: kk?.last_error_message_safe ?? null,
    expiry: kExpiry,
    details: {
      appConfigured: Boolean(env.KAKAO_REST_API_KEY),
      accessTokenExpiresAt: accessExpiresAt,
      accessTokenState: accessExpiresAt
        ? new Date(accessExpiresAt).getTime() > now.getTime()
          ? 'valid'
          : 'expired_auto_refresh'
        : 'unknown',
      lastRefreshAt: km.lastRefreshAt ?? null,
      refreshRotatedAt: km.refreshRotatedAt ?? null,
      lastSentAt: lastSent?.sent_at ?? null,
      reconnectRequired: kk?.status === 'reauth_required',
    },
    notes: [] as string[],
  };
  if (kExpiry.stage !== null && kExpiry.stage > 0)
    kakao.notes.push(
      '정기 보고서가 매일 발송되면 refresh token이 자동으로 연장될 수 있습니다(만료 1개월 미만일 때 새 값 수신).',
    );
  if (accessExpiresAt && new Date(accessExpiresAt).getTime() <= now.getTime())
    kakao.notes.push('Access Token은 만료됐지만 다음 발송 때 refresh token으로 자동 갱신됩니다(만료 아님).');

  // ---- Claude Routine ----
  const routines = integrations
    .filter((i) => i.provider === 'claude_routine')
    .map((r) => {
      const m = meta(r);
      const jobs = routineJobs.filter((j) => j.integration_id === r.id);
      const lastFire = jobs.find((j) => j.started_at)?.started_at ?? null;
      const lastReply =
        jobs
          .filter((j) => j.completed_at && ['completed', 'needs_review', 'failed'].includes(j.status))
          .map((j) => j.completed_at!)
          .sort()
          .pop() ?? null;
      const waiting = jobs.filter((j) => ['started', 'running'].includes(j.status) && j.callback_token_hash);
      const overdue = waiting.filter((j) => (j.started_at ?? iso) < replyCutoff);
      return {
        id: r.id,
        name: r.display_name,
        purpose: m.purpose ?? null,
        routineIdHint: mask(m.routineId, 10),
        tokenHint: typeof m.tokenHint === 'string' ? m.tokenHint : null,
        state: decideIntegrationState({
          status: r.status,
          expiry: expiryInfo(null, null, now),
          verifiedAt: r.last_verified_at,
        }),
        rawStatus: r.status,
        lastVerifiedAt: r.last_verified_at,
        lastErrorMessage: r.last_error_message_safe,
        lastFireAt: lastFire,
        lastReplyAt: lastReply,
        awaitingReply: waiting.length,
        overdueReply: overdue.length,
      };
    });
  const routine = {
    provider: 'claude_routine',
    name: 'Claude Routine',
    state: (routines.length === 0
      ? 'DISCONNECTED'
      : routines.some((r) => r.state === 'ERROR')
        ? 'ERROR'
        : routines.some((r) => r.state === 'CONNECTED')
          ? 'CONNECTED'
          : 'UNKNOWN') as IntegrationHealthState,
    routines,
    notes: routines.some((r) => r.overdueReply > 0)
      ? [
          `${ANALYSIS_REPLY_TIMEOUT_HOURS}시간 넘게 결과 회신이 없는 작업이 있습니다. Routine 환경의 허용 도메인·세션 상태를 확인하세요.`,
        ]
      : [],
  };

  // ---- Heartbeat ----
  const hbBy = new Map<number, { status: string; started_at: string | null }[]>();
  for (const h of heartbeats) hbBy.set(h.project_id, [...(hbBy.get(h.project_id) ?? []), h]);
  const keyBy = new Map(hbKeys.map((k) => [k.project_id, k]));
  const mismatchBy = new Map(hbIncidents.map((i) => [i.project_id, i.n]));
  const hbProjects = projects.filter((p) => keyBy.has(p.id) || hbBy.has(p.id));
  const heartbeat = {
    provider: 'heartbeat',
    name: 'Heartbeat',
    projects: hbProjects.map((p) => {
      const list = hbBy.get(p.id) ?? [];
      const starts = list
        .map((h) => h.started_at)
        .filter((x): x is string => Boolean(x))
        .map((x) => new Date(x).getTime())
        .sort((a, b) => a - b);
      const gaps = starts.slice(1).map((s, i) => s - starts[i]!);
      const avgHours = gaps.length
        ? Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length / 3_600_000) * 10) / 10
        : null;
      const key = keyBy.get(p.id);
      const last = starts.length ? new Date(starts[starts.length - 1]!).toISOString() : null;
      return {
        projectId: p.id,
        name: p.name,
        keyActive: Boolean(key),
        keyHint: key ? `${key.secret_hint}…` : null,
        lastReceivedAt: last,
        averageIntervalHours: avgHours,
        failures14d: list.filter((h) => h.status === 'failure').length,
        signatureMismatches14d: mismatchBy.get(p.id) ?? 0,
        state: (!key
          ? 'DISCONNECTED'
          : (mismatchBy.get(p.id) ?? 0) > 0
            ? 'ERROR'
            : last
              ? 'CONNECTED'
              : 'UNKNOWN') as IntegrationHealthState,
      };
    }),
  };

  // ---- Webhook ----
  const sum = (pred: (r: { signature_valid: number; processing_status: string }) => boolean) =>
    webhookStats.filter(pred).reduce((s, r) => s + r.n, 0);
  const webhook = {
    provider: 'webhook',
    name: 'GitHub Webhook',
    state: (!env.GITHUB_WEBHOOK_SECRET
      ? 'DISCONNECTED'
      : sum((r) => r.signature_valid === 0) > 0
        ? 'ERROR'
        : webhookLast
          ? 'CONNECTED'
          : 'UNKNOWN') as IntegrationHealthState,
    secretConfigured: Boolean(env.GITHUB_WEBHOOK_SECRET),
    lastReceivedAt: webhookLast?.received_at ?? null,
    last7d: {
      valid: sum((r) => r.signature_valid === 1),
      invalidSignature: sum((r) => r.signature_valid === 0),
      duplicate: sum((r) => r.processing_status === 'duplicate'),
      failed: sum((r) => r.processing_status === 'failed'),
    },
    notes: env.GITHUB_WEBHOOK_SECRET ? [] : ['Webhook 미설정 — 10분 polling으로 동작합니다(선택 기능).'],
  };

  const expiring = [
    ...(ghExpiry.stage !== null ? [{ provider: 'github', name: 'GitHub 토큰', ...ghExpiry }] : []),
    ...(kExpiry.stage !== null ? [{ provider: 'kakao', name: '카카오 refresh token', ...kExpiry }] : []),
  ];
  return { generatedAt: iso, github, kakao, routine, heartbeat, webhook, expiring };
}
