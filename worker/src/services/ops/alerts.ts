import {
  ANOMALY_SEVERITY_RANK,
  DEFAULT_OPS_ALERT_POLICY,
  type AnomalySeverity,
  type OpsAlertPolicy,
} from '../../../../shared/ops';
import type { AppDeps, Env } from '../../env';
import { first, type Db } from '../../lib/db';
import { getNotificationSettings, getSetting } from '../../repositories/common';
import { recordNotification, sendKakaoMessages } from '../kakao/service';
import type { AnomalyTransition } from '../anomaly/service';
import type { RecoveryTransition } from '../runbooks/service';

/**
 * AI Operations 즉시 알림(카카오). 기존 장애 알림과 같은 정책을 재사용한다.
 * - 즉시 알림 설정(instantAlertsEnabled)·쿨다운(alertCooldownMinutes)·dedupe key(fingerprint) 공유
 * - 중요도: INFO=대시보드만, WARNING=대시보드+일일 보고서, CRITICAL=즉시 알림 가능
 * - 여러 건은 한 메시지(200자 이하)로 묶는다. 상세는 HQ 화면 링크로.
 */
export interface OpsAlertEvent {
  dedupeKey: string;
  line: string;
  severity: AnomalySeverity;
  projectId: number | null;
  /** true면 쿨다운과 상관없이 같은 key는 한 번만(만료 단계 알림 등) */
  once?: boolean;
}

export const getOpsAlertPolicy = (db: Db) => getSetting<OpsAlertPolicy>(db, 'ops_alerts', DEFAULT_OPS_ALERT_POLICY);

export function shouldAlert(policy: OpsAlertPolicy, ev: Pick<OpsAlertEvent, 'severity' | 'projectId'>): boolean {
  if (!policy.opsAlertsEnabled) return false;
  if (ev.severity !== 'CRITICAL') return false; // WARNING 이하는 즉시 알림하지 않는다
  const o = ev.projectId !== null ? policy.projectOverrides[String(ev.projectId)] : undefined;
  if (o && !o.enabled) return false;
  const min = o?.minSeverity ?? policy.minSeverity;
  return ANOMALY_SEVERITY_RANK[ev.severity] >= ANOMALY_SEVERITY_RANK[min];
}

export async function dispatchOpsAlerts(env: Env, db: Db, deps: AppDeps, events: OpsAlertEvent[]): Promise<number> {
  if (!events.length) return 0;
  const settings = await getNotificationSettings(db);
  if (!settings.instantAlertsEnabled) return 0;
  const policy = await getOpsAlertPolicy(db);
  const now = deps.now();
  const cooldownFrom = new Date(now.getTime() - settings.alertCooldownMinutes * 60_000).toISOString();
  const lines: string[] = [];
  const keys: string[] = [];
  for (const ev of events) {
    if (!shouldAlert(policy, ev)) continue;
    const recent = await first<{ id: number }>(
      db,
      `SELECT id FROM notification_deliveries WHERE dedupe_key=? AND status='sent' AND created_at > ?`,
      ev.dedupeKey,
      ev.once ? '0000' : cooldownFrom,
    );
    if (recent) continue;
    lines.push(ev.line.slice(0, 70));
    keys.push(ev.dedupeKey);
  }
  if (!lines.length) return 0;
  const text = (
    `⚡ HQ 운영 알림\n` +
    lines.slice(0, 3).join('\n') +
    (lines.length > 3 ? `\n외 ${lines.length - 3}건` : '')
  ).slice(0, 200);
  const base = (env.PUBLIC_BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
  const delivery = await sendKakaoMessages(env, db, deps, [text], `${base}/anomalies`);
  for (const key of keys)
    await recordNotification(db, deps.now(), { type: 'ops_alert', dedupeKey: key, result: delivery, summary: text });
  return delivery.status === 'SENT' ? keys.length : 0;
}

export function anomalyEvents(transitions: AnomalyTransition[]): OpsAlertEvent[] {
  return transitions.flatMap((t) =>
    t.kind === 'resolved'
      ? []
      : [
          {
            dedupeKey: `anomaly:${t.anomaly.fingerprint}:${t.kind}`,
            line: `🔺 ${t.anomaly.projectName}: ${t.anomaly.title}`,
            severity: t.anomaly.severity,
            projectId: t.anomaly.projectId,
          },
        ],
  );
}

export function recoveryEvents(transitions: RecoveryTransition[]): OpsAlertEvent[] {
  // 복구 실패·미확인만 즉시 알림(심각). 복구 성공은 대시보드·일일 보고서에서 본다
  return transitions
    .filter((t) => t.outcome !== 'recovered')
    .map((t) => ({
      dedupeKey: `recovery:${t.executionId}`,
      line: `🛠 ${t.projectName ?? '전역'} 복구 ${t.outcome === 'not_recovered' ? '실패' : '미확인'}(${t.runbookKey})`,
      severity: 'CRITICAL' as const,
      projectId: t.projectId,
    }));
}

export function expiryEvents(
  expiring: { provider: string; name: string; stage: number | null; daysLeft: number | null }[],
): OpsAlertEvent[] {
  return expiring
    .filter((e) => e.stage !== null && e.stage <= 3)
    .map((e) => ({
      dedupeKey: `expiry:${e.provider}:${e.stage}`,
      line: e.stage === 0 ? `⛔ ${e.name} 만료됨` : `⏳ ${e.name} 만료 ${e.daysLeft}일 전`,
      severity: 'CRITICAL' as const,
      projectId: null,
      once: true,
    }));
}
