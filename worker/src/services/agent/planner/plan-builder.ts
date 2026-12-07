// 해석 결과 + HQ 현재 상태 → 실행 계획. 계획은 등록 Skill과 D1에 등록된 프로젝트·장애 ID로만 만든다.
import { MAINTENANCE_MODE_RANK, type MaintenanceMode } from '../../../../../shared/constants';
import { runbooksFor } from '../../../../../shared/ops';
import {
  AGENT_LIMITS,
  type AgentSettingsDto,
  type MemoryCategory,
  type PlanDto,
  type PlanStepDto,
  type UnsupportedItemDto,
} from '../../../../../shared/agent';
import { all, parseJson, type Db } from '../../../lib/db';
import { listIntegrations } from '../../../repositories/integrations';
import { paramsHash, canonicalJson } from '../budget';
import { approvalPolicyFor, maxRisk } from '../policy';
import { getSkill, validateSkillInput } from '../skills/registry';
import { CONTENT_CATEGORIES } from '../skills/common';
import { externalOf, riskOf, type AvailabilityContext } from '../types';
import { sha256Hex } from '../../../security/crypto';
import { COMMAND_EXAMPLES, INTENT_LABEL, type IntentId } from './intents';
import type { CatalogProject, ParsedCommand } from './command-parser';

export interface PlanProject extends CatalogProject {
  isActive: boolean;
  hasRepo: boolean;
  maintenanceEnabled: boolean;
  maintenanceMode: MaintenanceMode;
}

export interface PlanContext {
  projects: PlanProject[];
  openIncidents: { id: number; projectId: number | null; category: string; title: string }[];
  avail: AvailabilityContext;
  settings: AgentSettingsDto;
  memories: { id: number; category: MemoryCategory; title: string; projectId: number | null }[];
}

/** 계획에 필요한 HQ 상태를 고정 개수(4개) 쿼리로 읽는다 */
export async function loadPlanContext(db: Db, demo: boolean, settings: AgentSettingsDto): Promise<PlanContext> {
  const [projects, incidents, routines, github, memories] = await Promise.all([
    all<{
      id: number;
      name: string;
      project_key: string;
      repo_name: string | null;
      repo_owner: string | null;
      category: string;
      is_active: number;
      maintenance_enabled: number;
      maintenance_mode: MaintenanceMode;
    }>(
      db,
      `SELECT id, name, project_key, repo_name, repo_owner, category, is_active, maintenance_enabled, maintenance_mode FROM projects WHERE deleted_at IS NULL ORDER BY name`,
    ),
    all<{ id: number; project_id: number | null; category: string; title: string }>(
      db,
      `SELECT id, project_id, category, title FROM incidents WHERE status IN ('open','acknowledged') ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, last_seen_at DESC LIMIT 50`,
    ),
    listIntegrations(db, 'claude_routine'),
    all<{ status: string }>(db, `SELECT status FROM integrations WHERE provider='github' ORDER BY id DESC LIMIT 1`),
    all<{ id: number; category: MemoryCategory; title: string; project_id: number | null }>(
      db,
      `SELECT id, category, title, project_id FROM agent_memories WHERE deleted_at IS NULL AND status='active' AND confidence='confirmed'
       AND category IN ('USER_PREFERENCE','PROJECT_RULE') ORDER BY updated_at DESC LIMIT 30`,
    ),
  ]);
  return {
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      projectKey: p.project_key,
      repoName: p.repo_name,
      category: p.category,
      isActive: p.is_active === 1,
      hasRepo: Boolean(p.repo_owner),
      maintenanceEnabled: p.maintenance_enabled === 1,
      maintenanceMode: p.maintenance_mode,
    })),
    openIncidents: incidents.map((i) => ({ id: i.id, projectId: i.project_id, category: i.category, title: i.title })),
    avail: {
      demo,
      githubConnected: github[0]?.status === 'connected',
      routinePurposes: routines
        .filter((r) => r.status === 'connected' && r.encrypted_credentials)
        .map((r) => parseJson<{ purpose?: string }>(r.metadata_json, {}).purpose ?? '')
        .filter(Boolean),
    },
    settings,
    memories: memories.map((m) => ({ id: m.id, category: m.category, title: m.title, projectId: m.project_id })),
  };
}

interface DraftStep {
  skillId: string;
  title: string;
  projectId: number | null;
  input: Record<string, unknown>;
}

const STEP_TITLES: Record<string, string> = {
  'hq.status': '프로젝트 판정 다시 계산(저장 없음)',
  'project.list': '등록 프로젝트 조회',
  'project.health': '건강 점수 조회',
  'project.executions': '실행 내역 집계',
  'anomaly.list': '미해결 이상 징후 조회',
  'incident.list': '미해결 장애 조회',
  'runbook.recommend': '장애별 Runbook 권장 조치 찾기',
  'content.status': '콘텐츠 제작·게시 상태 확인',
  'publication.verify': '게시 확인 수준(검증/보고/미확인) 분류',
  'publication.list': '게시 추적 기록 조회',
};

const toPeriod = (d: number | null, fallback: 1 | 7 | 14 | 30): 1 | 7 | 14 | 30 => (d ?? fallback) as 1 | 7 | 14 | 30;
const healthPeriod = (d: number | null): 7 | 14 | 30 => (d === null || d <= 7 ? 7 : d <= 14 ? 14 : 30);

export async function buildPlan(
  parsed: ParsedCommand,
  ctx: PlanContext,
  opts: { projectIds?: number[]; duplicateTaskId?: number | null; provider?: string } = {},
): Promise<PlanDto> {
  const byId = new Map(ctx.projects.map((p) => [p.id, p]));
  // 화면에서 고른 프로젝트가 있으면 그것을, 없으면 명령에서 찾은 프로젝트를 쓴다(등록된 것만)
  const explicit = (opts.projectIds ?? []).filter((id) => byId.has(id));
  const targetIds = explicit.length ? explicit : parsed.projects.map((p) => p.id);
  const scope: Record<string, unknown> = targetIds.length
    ? { projectIds: targetIds }
    : parsed.categories.length
      ? { categories: parsed.categories }
      : {};
  const steps: DraftStep[] = [];
  const unsupported: UnsupportedItemDto[] = [];
  const add = (skillId: string, input: Record<string, unknown>, title?: string, projectId: number | null = null) =>
    steps.push({ skillId, input, title: title ?? STEP_TITLES[skillId] ?? skillId, projectId });
  const name = (id: number | null) => (id === null ? null : (byId.get(id)?.name ?? null));

  const intents: IntentId[] = [parsed.intent, ...parsed.secondaryIntents].slice(0, 3);
  for (const intent of intents) {
    switch (intent) {
      case 'status_overview':
        add('hq.status', scope);
        add('project.executions', { ...scope, days: toPeriod(parsed.periodDays, 1) });
        add('anomaly.list', scope);
        add('incident.list', scope);
        break;
      case 'project_list':
        add('project.list', scope);
        break;
      case 'project_inspect':
        for (const id of targetIds.slice(0, 10)) add('project.inspect', { projectId: id }, `${name(id)} 상세 조회`, id);
        if (targetIds.length)
          add('project.executions', { projectIds: targetIds, days: toPeriod(parsed.periodDays, 7) });
        else add('hq.status', scope);
        break;
      case 'incident_review':
        add('incident.list', scope);
        add('anomaly.list', scope);
        add('project.executions', { ...scope, days: toPeriod(parsed.periodDays, 7) });
        for (const id of parsed.incidentIds.slice(0, 5)) {
          add('incident.inspect', { incidentId: id }, `장애 #${id} 상세 조회`);
          if (/분석/.test(parsed.normalized))
            add(
              'incident.analyze',
              { incidentId: id, useRoutine: parsed.useRoutine },
              `장애 #${id} ${parsed.useRoutine ? 'AI(Routine) ' : '규칙 기반 '}분석`,
            );
        }
        break;
      case 'instability':
        add('project.health', { ...scope, days: healthPeriod(parsed.periodDays) });
        add('project.executions', { ...scope, days: toPeriod(parsed.periodDays, 7) });
        add('anomaly.list', scope);
        add('incident.list', scope);
        break;
      case 'health':
        add('project.health', { ...scope, days: healthPeriod(parsed.periodDays ?? 14) });
        break;
      case 'anomaly_review':
        add('anomaly.list', scope);
        for (const id of parsed.anomalyIds.slice(0, 5))
          add('anomaly.inspect', { anomalyId: id }, `이상 징후 #${id} 상세 조회`);
        break;
      case 'executions':
        add('project.executions', { ...scope, days: toPeriod(parsed.periodDays, 7) });
        break;
      case 'content_status': {
        const cScope = Object.keys(scope).length ? scope : { categories: [...CONTENT_CATEGORIES] };
        add('content.status', cScope);
        add('publication.verify', { ...cScope, days: toPeriod(parsed.periodDays, 1) });
        break;
      }
      case 'maintenance_audit': {
        const mode: MaintenanceMode = parsed.maintenanceMode ?? 'AUDIT';
        const skillId =
          mode === 'DRAFT_PR' ? 'routine.draft_pr' : mode === 'PROPOSE' ? 'routine.propose' : 'routine.audit';
        if (!targetIds.length) {
          unsupported.push({
            capability: skillId,
            label: '대상 프로젝트 필요',
            projectId: null,
            projectName: null,
            reason: '점검(Routine)은 프로젝트마다 실행 한도를 쓰므로 대상 프로젝트를 명령에 적거나 화면에서 고르세요.',
          });
          break;
        }
        for (const id of targetIds.slice(0, 5)) {
          const p = byId.get(id)!;
          add('project.inspect', { projectId: id }, `${p.name} 상세 조회`, id);
          const reason = !p.isActive
            ? '비활성 프로젝트입니다.'
            : !p.hasRepo
              ? 'GitHub 저장소가 연결되지 않은 프로젝트입니다.'
              : !p.maintenanceEnabled
                ? '이 프로젝트는 AI 유지보수가 꺼져 있습니다(프로젝트 설정의 유지보수 허용 범위).'
                : MAINTENANCE_MODE_RANK[mode] > MAINTENANCE_MODE_RANK[p.maintenanceMode]
                  ? `이 프로젝트의 유지보수 허용 범위(${p.maintenanceMode})가 ${mode}보다 낮습니다.`
                  : null;
          if (reason)
            unsupported.push({
              capability: skillId,
              label: 'Routine 점검',
              projectId: id,
              projectName: p.name,
              reason,
            });
          else
            add(
              skillId,
              { projectId: id },
              `${p.name} ${mode === 'AUDIT' ? '읽기 전용 점검' : mode === 'PROPOSE' ? '개선안 제안' : 'Draft PR'}(Routine)`,
              id,
            );
        }
        break;
      }
      case 'recovery': {
        add('incident.list', scope);
        add('runbook.recommend', scope);
        const inScope = ctx.openIncidents.filter(
          (i) =>
            (!targetIds.length || (i.projectId !== null && targetIds.includes(i.projectId))) &&
            (!parsed.categories.length ||
              (i.projectId !== null && parsed.categories.includes((byId.get(i.projectId)?.category ?? '') as never))),
        );
        let planned = 0;
        for (const inc of inScope) {
          if (planned >= 5) break;
          // 장애마다: LOW 점검 1개(데이터 변경 없음, 자동) + MEDIUM 복구 1개(외부 실행, 승인 대기). HIGH는 계획만(실행 안 함)
          const defs = runbooksFor({ incidentCategory: inc.category });
          const picks = [
            defs.find((r) => r.executable && r.risk === 'LOW'),
            defs.find((r) => r.executable && r.risk === 'MEDIUM'),
          ].filter((r): r is NonNullable<typeof r> => Boolean(r));
          if (!picks.length) {
            unsupported.push({
              capability: 'runbook.execute',
              label: `장애 #${inc.id} 자동 복구`,
              projectId: inc.projectId,
              projectName: name(inc.projectId),
              reason: '이 장애 유형에 실행 가능한 Runbook이 없습니다(권장 조치만 제공).',
            });
            continue;
          }
          for (const rb of picks)
            add(
              'runbook.execute',
              { runbookKey: rb.key, incidentId: inc.id, ...(inc.projectId ? { projectId: inc.projectId } : {}) },
              `장애 #${inc.id} ${rb.name}`,
              inc.projectId,
            );
          planned++;
        }
        break;
      }
      default:
        break;
    }
  }

  // ---- 요청했지만 연결되지 않은 기능 ----
  for (const u of parsed.unsupported) {
    if (u.capability.startsWith('content.')) {
      const contentProjects = ctx.projects.filter(
        (p) =>
          p.isActive &&
          (targetIds.length
            ? targetIds.includes(p.id)
            : parsed.categories.length
              ? parsed.categories.includes(p.category as never)
              : (CONTENT_CATEGORIES as readonly string[]).includes(p.category)),
      );
      if (!contentProjects.length)
        unsupported.push({
          capability: u.capability,
          label: u.label,
          projectId: null,
          projectName: null,
          reason: u.reason,
        });
      for (const p of contentProjects)
        unsupported.push({
          capability: u.capability,
          label: u.label,
          projectId: p.id,
          projectName: p.name,
          reason: u.reason,
        });
    } else
      unsupported.push({
        capability: u.capability,
        label: u.label,
        projectId: null,
        projectName: null,
        reason: u.reason,
      });
  }

  // ---- 중복 제거 + 검증 + 위험·승인 ----
  const seen = new Set<string>();
  const out: PlanStepDto[] = [];
  for (const s of steps) {
    const skill = getSkill(s.skillId);
    if (!skill || !skill.enabled) continue;
    const input = validateSkillInput(s.skillId, s.input);
    const key = `${s.skillId}|${canonicalJson(input)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const avail = skill.availability?.(ctx.avail);
    if (avail && !avail.ok) {
      unsupported.push({
        capability: s.skillId,
        label: skill.name,
        projectId: s.projectId,
        projectName: name(s.projectId),
        reason: avail.reason ?? '연결되지 않았습니다.',
      });
      continue;
    }
    const risk = riskOf(skill, input);
    const approval = approvalPolicyFor({
      skillId: skill.id,
      allowKey: skill.allowKey?.(input) ?? skill.id,
      risk,
      external: externalOf(skill, input),
      autoAllowed: ctx.settings.autoAllowedSkills,
    });
    if (approval === 'blocked') {
      unsupported.push({
        capability: s.skillId,
        label: skill.name,
        projectId: s.projectId,
        projectName: name(s.projectId),
        reason: 'A4(되돌리기 어려운 작업)는 실행하지 않습니다.',
      });
      continue;
    }
    out.push({
      order: out.length + 1,
      skillId: skill.id,
      skillName: skill.name,
      title: s.title,
      description: skill.description,
      projectId: s.projectId,
      projectName: name(s.projectId),
      input,
      paramsHash: await paramsHash(skill.id, input),
      risk,
      readOnly: skill.readOnly,
      approval,
    });
    if (out.length >= AGENT_LIMITS.maxStepsPerTask) break;
  }

  const lowConfidence = parsed.confidence < AGENT_LIMITS.minConfidence;
  const blockedReason = !ctx.settings.enabled
    ? 'Agent 기능이 꺼져 있습니다(Skill 관리 화면에서 켤 수 있음).'
    : parsed.intent === 'unknown' || lowConfidence
      ? '명령을 확실하게 해석하지 못해 실행하지 않습니다. 아래 예시처럼 대상과 할 일을 적어 주세요.'
      : out.length === 0
        ? '요청한 작업을 실행할 수 있는 연결된 Skill이 없습니다.'
        : null;
  const projectIds = [
    ...new Set([...targetIds, ...out.map((s) => s.projectId).filter((x): x is number => x !== null)]),
  ];
  const approvalSteps = out.filter((s) => s.approval === 'required').length;
  const intentLabel = INTENT_LABEL[parsed.intent];
  const targetLabel = targetIds.length
    ? targetIds.map((id) => name(id)).join(', ')
    : parsed.categories.length
      ? `분류 ${parsed.categories.join(', ')}`
      : '등록된 전체 프로젝트';
  const memories = ctx.memories
    .filter((m) => m.category === 'USER_PREFERENCE' || (m.projectId !== null && projectIds.includes(m.projectId)))
    .slice(0, 10);
  const planHash = await sha256Hex(
    canonicalJson({
      intent: parsed.intent,
      steps: out.map((s) => [s.skillId, s.input, s.risk, s.approval]),
      unsupported: unsupported.map((u) => [u.capability, u.projectId]),
    }),
  );
  return {
    command: parsed.original,
    normalized: parsed.normalized,
    intent: parsed.intent,
    intentLabel,
    confidence: Math.round(parsed.confidence * 100) / 100,
    provider: opts.provider ?? 'deterministic',
    summary: blockedReason
      ? blockedReason
      : `${intentLabel} · 대상: ${targetLabel} · 단계 ${out.length}개${approvalSteps ? ` (승인 필요 ${approvalSteps}개)` : ''}${unsupported.length ? ` · 미지원 ${unsupported.length}건` : ''}`,
    executable: blockedReason === null,
    blockedReason,
    projects: projectIds.map((id) => ({ id, name: name(id) ?? `#${id}` })),
    steps: out,
    unsupported,
    risk: maxRisk(out.map((s) => s.risk)),
    readOnly: out.every((s) => s.readOnly),
    approvalSteps,
    duplicateTaskId: opts.duplicateTaskId ?? null,
    memories,
    suggestions: blockedReason ? COMMAND_EXAMPLES : [],
    planHash,
  };
}
