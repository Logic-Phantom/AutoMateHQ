import {
  ANOMALY_INCIDENT_PREFIX,
  ANOMALY_SEVERITY_RANK,
  type AnomalySeverity,
  type AnomalyStatus,
  type AnomalyType,
} from '../../../../shared/ops';
import { all, first, parseJson, run, stmt, type Db, type DbStatement } from '../../lib/db';
import { conflict, notFound } from '../../lib/http';
import { audit } from '../../repositories/common';
import { redact } from '../../security/redact';
import { raiseIncident, resolveByFingerprint } from '../incidents/engine';
import { loadDatasets } from '../ops/dataset';
import { detectAnomalies, fingerprintForAnomaly, type BaselineStatus, type DetectedAnomaly } from './detector';

export interface AnomalyRow {
  id: number;
  project_id: number;
  fingerprint: string;
  anomaly_type: AnomalyType;
  severity: AnomalySeverity;
  status: AnomalyStatus;
  title: string;
  evidence_json: string;
  baseline_value: number | null;
  current_value: number | null;
  unit: string;
  recommended_action: string;
  signal_key: string;
  first_detected_at: string;
  last_detected_at: string;
  occurrence_count: number;
  incident_id: number | null;
  last_notified_at: string | null;
  status_note: string | null;
  status_changed_at: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  project_name?: string;
}

export function toAnomalyDto(a: AnomalyRow) {
  return {
    id: a.id,
    projectId: a.project_id,
    projectName: a.project_name ?? null,
    fingerprint: a.fingerprint,
    type: a.anomaly_type,
    severity: a.severity,
    status: a.status,
    title: a.title,
    evidence: parseJson<Record<string, unknown>>(a.evidence_json, {}),
    baselineValue: a.baseline_value,
    currentValue: a.current_value,
    unit: a.unit,
    recommendedAction: a.recommended_action,
    firstDetectedAt: a.first_detected_at,
    lastDetectedAt: a.last_detected_at,
    occurrenceCount: a.occurrence_count,
    incidentId: a.incident_id,
    statusNote: a.status_note,
    statusChangedAt: a.status_changed_at,
    resolvedAt: a.resolved_at,
  };
}
export type AnomalyDto = ReturnType<typeof toAnomalyDto>;

export type AnomalyTransition =
  | { kind: 'opened'; anomaly: DetectedAnomaly & { projectId: number; fingerprint: string; projectName: string } }
  | { kind: 'escalated'; anomaly: DetectedAnomaly & { projectId: number; fingerprint: string; projectName: string } }
  | { kind: 'resolved'; fingerprint: string; projectId: number; title: string };

const ACTIVE = `('open','acknowledged','ignored')`;

export interface ScanResult {
  projects: number;
  detected: number;
  opened: number;
  resolved: number;
  incidentsCreated: number[];
  transitions: AnomalyTransition[];
  baselines: { projectId: number; name: string; baseline: BaselineStatus }[];
}

/**
 * 활성 프로젝트를 규칙 기반으로 점검하고 이상 징후를 맞춘다(새로 열기·갱신·자동 해결).
 * 쓰기는 batch로 모아 한 번에 실행한다. 심각(CRITICAL) 이상 징후만 장애로 등록한다(경고 이하는 사용자가 승격).
 */
export async function scanAnomalies(db: Db, now: Date, opts: { projectId?: number } = {}): Promise<ScanResult> {
  const iso = now.toISOString();
  const datasets = await loadDatasets(db, now, { days: 30, projectId: opts.projectId });
  const active = await all<AnomalyRow>(
    db,
    `SELECT * FROM anomalies WHERE status IN ${ACTIVE} AND (? IS NULL OR project_id = ?)`,
    opts.projectId ?? null,
    opts.projectId ?? null,
  );
  const activeByFp = new Map(active.map((a) => [a.fingerprint, a]));
  const writes: DbStatement[] = [];
  const transitions: AnomalyTransition[] = [];
  const baselines: ScanResult['baselines'] = [];
  const seen = new Set<string>();
  const deescalated: string[] = [];
  const scannedProjects = new Set<number>();
  let detected = 0;

  for (const ds of datasets) {
    scannedProjects.add(ds.project.id);
    const { anomalies, baseline } = detectAnomalies({
      project: {
        id: ds.project.id,
        createdAt: ds.project.created_at,
        schedule: ds.schedule,
        usesGithub: ds.usesGithub,
        hasHeartbeatSource: ds.hasHeartbeatSource,
        lastSyncedAt: ds.project.last_synced_at,
        lastSyncErrorCode: ds.project.last_sync_error_code,
        commitWatch: ds.project.monitoring_mode === 'github_commits',
        priority: ds.project.priority,
      },
      runs: ds.runs,
      publications: ds.publications,
      now,
    });
    baselines.push({ projectId: ds.project.id, name: ds.project.name, baseline });
    for (const a of anomalies) {
      detected++;
      const fp = fingerprintForAnomaly(ds.project.id, a.type, a.scope);
      seen.add(fp);
      const evidence = JSON.stringify(a.evidence).slice(0, 4000);
      const title = redact(a.title, 200);
      const existing = activeByFp.get(fp);
      const meta = { ...a, projectId: ds.project.id, fingerprint: fp, projectName: ds.project.name };
      if (!existing) {
        writes.push(
          stmt(
            db,
            `INSERT INTO anomalies (project_id, fingerprint, anomaly_type, severity, status, title, evidence_json, baseline_value, current_value,
               unit, recommended_action, signal_key, first_detected_at, last_detected_at, occurrence_count, created_at, updated_at)
             VALUES (?,?,?,?,'open',?,?,?,?,?,?,?,?,?,1,?,?)
             ON CONFLICT(fingerprint) WHERE status IN ('open','acknowledged','ignored') DO NOTHING`,
            ds.project.id,
            fp,
            a.type,
            a.severity,
            title,
            evidence,
            a.baseline,
            a.current,
            a.unit,
            a.recommendedAction,
            a.signalKey,
            iso,
            iso,
            iso,
            iso,
          ),
          observationStmt(db, fp, a, iso),
        );
        transitions.push({ kind: 'opened', anomaly: meta });
        continue;
      }
      const newSignal = a.signalKey !== existing.signal_key;
      writes.push(
        stmt(
          db,
          `UPDATE anomalies SET severity=?, title=?, evidence_json=?, baseline_value=?, current_value=?, unit=?, recommended_action=?,
             signal_key=?, last_detected_at=?, occurrence_count = occurrence_count + ?, updated_at=? WHERE id=?`,
          a.severity,
          title,
          evidence,
          a.baseline,
          a.current,
          a.unit,
          a.recommendedAction,
          a.signalKey,
          iso,
          newSignal ? 1 : 0,
          iso,
          existing.id,
        ),
      );
      if (newSignal) writes.push(observationStmt(db, fp, a, iso));
      // 심각에서 내려오면 그때 자동 등록한 장애는 닫는다(장애는 심각만 등록). 다시 심각해지면 linkIncident가 새로 연다
      if (existing.severity === 'CRITICAL' && a.severity !== 'CRITICAL' && existing.incident_id) deescalated.push(fp);
      // 무시한 이상 징후는 알림·장애 등록을 다시 하지 않는다
      if (
        existing.status !== 'ignored' &&
        ANOMALY_SEVERITY_RANK[a.severity] > ANOMALY_SEVERITY_RANK[existing.severity]
      ) {
        transitions.push({ kind: 'escalated', anomaly: meta });
      }
    }
  }

  // 더 이상 감지되지 않는 것은 자동 해결(이력은 남긴다). 비활성·삭제된 프로젝트의 것도 정리한다
  let resolved = 0;
  for (const a of active) {
    // 이번 점검에서 다시 감지됐으면 유지. 비활성·삭제 프로젝트(scannedProjects에 없음)는 감지되지 않으므로 해결된다
    if (seen.has(a.fingerprint)) continue;
    const note = scannedProjects.has(a.project_id)
      ? '자동 해결: 더 이상 감지되지 않음'
      : '자동 해결: 프로젝트 비활성/삭제';
    writes.push(
      stmt(
        db,
        `UPDATE anomalies SET status='resolved', resolved_at=?, status_changed_at=?, status_note=COALESCE(status_note, ?), updated_at=? WHERE id=?`,
        iso,
        iso,
        note,
        iso,
        a.id,
      ),
    );
    transitions.push({ kind: 'resolved', fingerprint: a.fingerprint, projectId: a.project_id, title: a.title });
    resolved++;
  }
  for (let i = 0; i < writes.length; i += 80) await db.batch(writes.slice(i, i + 80));

  // 해결된 이상 징후에서 만든 장애도 닫는다(같은 fingerprint)
  for (const t of transitions) if (t.kind === 'resolved') await resolveByFingerprint(db, t.fingerprint, now);
  for (const fp of deescalated) await resolveByFingerprint(db, fp, now);

  // 심각 이상 징후 → 장애 등록(fingerprint로 중복 방지)
  const incidentsCreated: number[] = [];
  for (const t of transitions) {
    if (t.kind === 'resolved' || t.anomaly.severity !== 'CRITICAL') continue;
    const id = await linkIncident(db, t.anomaly.fingerprint, now, 'scheduler');
    if (id) incidentsCreated.push(id);
  }
  return {
    projects: datasets.length,
    detected,
    opened: transitions.filter((t) => t.kind === 'opened').length,
    resolved,
    incidentsCreated,
    transitions,
    baselines,
  };
}

function observationStmt(db: Db, fp: string, a: DetectedAnomaly, iso: string) {
  return stmt(
    db,
    `INSERT INTO anomaly_observations (anomaly_id, severity, baseline_value, current_value, signal_key, detected_at)
     SELECT id, ?, ?, ?, ?, ? FROM anomalies WHERE fingerprint = ? AND status IN ('open','acknowledged','ignored')`,
    a.severity,
    a.baseline,
    a.current,
    a.signalKey,
    iso,
    fp,
  );
}

/** 이상 징후를 장애로 등록하고 연결한다. 이미 연결돼 있으면 그 장애 ID를 돌려준다. 새로 만든 경우에만 ID 반환. */
export async function linkIncident(db: Db, fingerprint: string, now: Date, actor: string): Promise<number | null> {
  const a = await first<AnomalyRow>(
    db,
    `SELECT * FROM anomalies WHERE fingerprint=? AND status IN ${ACTIVE}`,
    fingerprint,
  );
  if (!a) return null;
  if (a.incident_id) {
    const inc = await first<{ status: string }>(db, `SELECT status FROM incidents WHERE id=?`, a.incident_id);
    if (inc && inc.status !== 'resolved') return null;
  }
  // 스케줄러와 수동 점검이 겹쳐도 장애가 두 번 만들어지지 않는다(부분 unique index). 충돌하면 이미 있는 장애를 연결한다
  const res = await raiseIncident(
    db,
    {
      projectId: a.project_id,
      fingerprint: a.fingerprint,
      severity: a.severity === 'CRITICAL' ? 'high' : 'medium',
      category: `${ANOMALY_INCIDENT_PREFIX}${a.anomaly_type}`,
      title: `[이상 징후] ${a.title}`.slice(0, 200),
      description: `${a.title}\n권장 조치: ${a.recommended_action}`,
      metadata: { anomalyId: a.id, anomalyType: a.anomaly_type },
    },
    now,
  ).catch(async (e) => {
    if (!/UNIQUE/i.test(String((e as Error)?.message))) throw e;
    const cur = await first<{ id: number }>(
      db,
      `SELECT id FROM incidents WHERE fingerprint=? AND status IN ('open','acknowledged')`,
      a.fingerprint,
    );
    if (!cur) throw e;
    return { created: false, id: cur.id };
  });
  await run(db, `UPDATE anomalies SET incident_id=?, updated_at=? WHERE id=?`, res.id, now.toISOString(), a.id);
  await audit(db, now, actor, 'anomaly.incident_linked', 'anomaly', a.id, { incidentId: res.id, created: res.created });
  return res.created ? res.id : null;
}

export async function listAnomalies(
  db: Db,
  q: { status?: string; severity?: string; projectId?: number; from?: string; to?: string; type?: string },
) {
  const statuses = q.status === 'all' ? null : q.status ? q.status.split(',') : ['open', 'acknowledged'];
  const rows = await all<AnomalyRow>(
    db,
    `SELECT a.*, p.name AS project_name FROM anomalies a JOIN projects p ON p.id = a.project_id
     WHERE (? IS NULL OR a.severity = ?) AND (? IS NULL OR a.project_id = ?) AND (? IS NULL OR a.last_detected_at >= ?)
       AND (? IS NULL OR a.last_detected_at <= ?) AND (? IS NULL OR a.anomaly_type = ?)
     ORDER BY CASE a.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 WHEN 'ignored' THEN 2 ELSE 3 END,
       CASE a.severity WHEN 'CRITICAL' THEN 0 WHEN 'WARNING' THEN 1 ELSE 2 END, a.last_detected_at DESC LIMIT 300`,
    q.severity ?? null,
    q.severity ?? null,
    q.projectId ?? null,
    q.projectId ?? null,
    q.from ?? null,
    q.from ?? null,
    q.to ?? null,
    q.to ?? null,
    q.type ?? null,
    q.type ?? null,
  );
  return rows.filter((r) => !statuses || statuses.includes(r.status)).map(toAnomalyDto);
}

export async function getAnomaly(db: Db, id: number) {
  const row = await first<AnomalyRow>(
    db,
    `SELECT a.*, p.name AS project_name FROM anomalies a JOIN projects p ON p.id = a.project_id WHERE a.id = ?`,
    id,
  );
  if (!row) throw notFound('이상 징후가 없습니다.');
  const observations = await all<{
    severity: string;
    baseline_value: number | null;
    current_value: number | null;
    signal_key: string;
    detected_at: string;
  }>(
    db,
    `SELECT severity, baseline_value, current_value, signal_key, detected_at FROM anomaly_observations WHERE anomaly_id=? ORDER BY id DESC LIMIT 50`,
    id,
  );
  // 같은 유형의 과거 기록(이미 해결된 것 포함)
  const history = await all<AnomalyRow>(
    db,
    `SELECT * FROM anomalies WHERE project_id=? AND anomaly_type=? AND id != ? ORDER BY id DESC LIMIT 10`,
    row.project_id,
    row.anomaly_type,
    id,
  );
  const incident = row.incident_id
    ? await first<{ id: number; title: string; status: string; severity: string }>(
        db,
        `SELECT id, title, status, severity FROM incidents WHERE id=?`,
        row.incident_id,
      )
    : null;
  return {
    anomaly: toAnomalyDto(row),
    observations: observations.map((o) => ({
      severity: o.severity,
      baselineValue: o.baseline_value,
      currentValue: o.current_value,
      signalKey: o.signal_key,
      detectedAt: o.detected_at,
    })),
    history: history.map(toAnomalyDto),
    incident,
  };
}

/** 확인·무시·해결. 감지 데이터는 지우지 않고 상태만 바꾼다. */
export async function transitionAnomaly(
  db: Db,
  now: Date,
  id: number,
  to: 'acknowledged' | 'ignored' | 'resolved' | 'open',
  note: string | undefined,
  actor: string,
) {
  const row = await first<AnomalyRow>(db, `SELECT * FROM anomalies WHERE id=?`, id);
  if (!row) throw notFound('이상 징후가 없습니다.');
  if (row.status === 'resolved') throw conflict('이미 해결된 이상 징후입니다.');
  if (row.status === to) throw conflict('이미 같은 상태입니다.');
  const iso = now.toISOString();
  await run(
    db,
    `UPDATE anomalies SET status=?, status_note=?, status_changed_at=?, resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE resolved_at END, updated_at=? WHERE id=?`,
    to,
    note ? redact(note, 500) : null,
    iso,
    to,
    iso,
    iso,
    id,
  );
  await audit(db, now, actor, `anomaly.${to}`, 'anomaly', id, { note: note ?? '', from: row.status });
  return { id, status: to };
}
