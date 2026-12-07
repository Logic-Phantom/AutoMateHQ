// 장기 기억(Project Memory). 벡터 DB·임베딩 없이 D1 인덱스(분류·프로젝트·기간)와 키워드로 찾는다.
// - 사용자가 직접 저장한 기억은 confirmed, Agent가 제안한 기억은 suggested(사용자가 확인해야 confirmed)
// - 기억은 계획 화면에 ‘참고’로만 보이고 Skill 권한·승인 정책을 바꾸지 못한다
// - 비밀 값·인증 정보·개인정보로 보이는 내용은 저장을 거부한다
import { MEMORY_CATEGORIES, type MemoryCategory, type MemoryDto } from '../../../../shared/agent';
import { all, first, parseJson, run, type Db } from '../../lib/db';
import { AppError, badRequest, notFound } from '../../lib/http';
import { audit } from '../../repositories/common';
import type { InsightSuggestion } from './summarize';

const SECRET_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /github_pat_[A-Za-z0-9_]{10,}|gh[pousr]_[A-Za-z0-9]{10,}/, label: 'GitHub 토큰' },
  { re: /sk-[A-Za-z0-9_-]{10,}|sk-ant-[A-Za-z0-9_-]{6,}/, label: 'API 키' },
  { re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i, label: '인증 헤더' },
  { re: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./, label: 'JWT 토큰' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: '개인 키' },
  {
    re: /\b(password|passwd|비밀번호|패스워드|api[_\s-]?key|secret|토큰|token|쿠키|cookie|인증\s*코드|otp)\s*[:=]\s*\S+/i,
    label: '비밀 값',
  },
  { re: /\b\d{6}\s*-\s*[1-4]\d{6}\b/, label: '주민등록번호' },
  { re: /\b(?:\d{4}[-\s]?){3}\d{4}\b/, label: '카드 번호' },
  { re: /\b01[016789][-\s]?\d{3,4}[-\s]?\d{4}\b/, label: '전화번호' },
  { re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, label: '이메일 주소' },
  { re: /\b[A-Za-z0-9+/_-]{40,}={0,2}\b/, label: '긴 무작위 문자열(키·토큰 의심)' },
];

/** 비밀 값·개인정보로 보이면 그 종류를 돌려준다 */
export function detectSensitive(text: string): string | null {
  for (const p of SECRET_PATTERNS) if (p.re.test(text)) return p.label;
  return null;
}

interface MemoryRow {
  id: number;
  category: MemoryCategory;
  project_id: number | null;
  project_name?: string | null;
  title: string;
  content: string;
  source: MemoryDto['source'];
  source_ref: string | null;
  confidence: MemoryDto['confidence'];
  evidence_json: string;
  status: MemoryDto['status'];
  created_at: string;
  updated_at: string;
}

function toDto(m: MemoryRow): MemoryDto {
  return {
    id: m.id,
    category: m.category,
    projectId: m.project_id,
    projectName: m.project_name ?? null,
    title: m.title,
    content: m.content,
    source: m.source,
    sourceRef: m.source_ref,
    confidence: m.confidence,
    evidence: parseJson<string[]>(m.evidence_json, []),
    status: m.status,
    createdAt: m.created_at,
    updatedAt: m.updated_at,
  };
}

function guard(...texts: (string | undefined | null)[]) {
  for (const t of texts) {
    if (!t) continue;
    const hit = detectSensitive(t);
    if (hit)
      throw new AppError(
        422,
        'SENSITIVE_CONTENT',
        `${hit}로 보이는 내용은 기억에 저장하지 않습니다. 해당 부분을 지우고 다시 저장하세요.`,
      );
  }
}

async function ensureProject(db: Db, projectId: number | null | undefined) {
  if (projectId === null || projectId === undefined) return;
  const p = await first<{ id: number }>(db, `SELECT id FROM projects WHERE id=? AND deleted_at IS NULL`, projectId);
  if (!p) throw badRequest('등록되지 않은 프로젝트입니다.');
}

export async function listMemories(
  db: Db,
  q: { category?: string; projectId?: number; q?: string; status?: string; source?: string; limit?: number },
): Promise<MemoryDto[]> {
  if (q.category && !(MEMORY_CATEGORIES as readonly string[]).includes(q.category))
    throw badRequest('분류 값이 올바르지 않습니다.');
  const kw = q.q?.trim().slice(0, 40) ?? '';
  const rows = await all<MemoryRow>(
    db,
    `SELECT m.*, p.name AS project_name FROM agent_memories m LEFT JOIN projects p ON p.id = m.project_id
     WHERE m.deleted_at IS NULL AND (? IS NULL OR m.category = ?) AND (? IS NULL OR m.project_id = ?) AND (? IS NULL OR m.status = ?)
       AND (? IS NULL OR m.source = ?)
       AND (? = '' OR instr(lower(m.title), lower(?)) > 0 OR instr(lower(m.content), lower(?)) > 0)
     ORDER BY m.updated_at DESC LIMIT ?`,
    q.category ?? null,
    q.category ?? null,
    q.projectId ?? null,
    q.projectId ?? null,
    q.status ?? null,
    q.status ?? null,
    q.source ?? null,
    q.source ?? null,
    kw,
    kw,
    kw,
    Math.min(q.limit ?? 100, 200),
  );
  return rows.map(toDto);
}

export async function getMemory(db: Db, id: number): Promise<MemoryDto> {
  const row = await first<MemoryRow>(
    db,
    `SELECT m.*, p.name AS project_name FROM agent_memories m LEFT JOIN projects p ON p.id = m.project_id WHERE m.id=? AND m.deleted_at IS NULL`,
    id,
  );
  if (!row) throw notFound('기억이 없습니다.');
  return toDto(row);
}

/** 사용자가 직접 저장 → confirmed */
export async function createMemory(
  db: Db,
  now: Date,
  input: { category: MemoryCategory; projectId?: number | null; title: string; content: string; evidence?: string[] },
  actor: string,
): Promise<MemoryDto> {
  guard(input.title, input.content, ...(input.evidence ?? []));
  if (input.category === 'PROJECT_RULE' && !input.projectId)
    throw badRequest('프로젝트 규칙은 프로젝트를 골라야 합니다.');
  await ensureProject(db, input.projectId);
  const iso = now.toISOString();
  const res = await run(
    db,
    `INSERT INTO agent_memories (category, project_id, title, content, source, source_ref, confidence, evidence_json, status, created_at, updated_at)
     VALUES (?,?,?,?,'user',NULL,'confirmed',?,'active',?,?)`,
    input.category,
    input.projectId ?? null,
    input.title,
    input.content,
    JSON.stringify(input.evidence ?? []),
    iso,
    iso,
  );
  await audit(db, now, actor, 'agent.memory.create', 'agent_memory', res.meta.last_row_id, {
    category: input.category,
    projectId: input.projectId ?? null,
  });
  return getMemory(db, res.meta.last_row_id);
}

export async function updateMemory(
  db: Db,
  now: Date,
  id: number,
  patch: {
    title?: string;
    content?: string;
    status?: 'active' | 'inactive';
    confidence?: 'confirmed' | 'suggested';
    projectId?: number | null;
  },
  actor: string,
): Promise<MemoryDto> {
  const cur = await getMemory(db, id);
  guard(patch.title, patch.content);
  if (patch.projectId !== undefined) await ensureProject(db, patch.projectId);
  await run(
    db,
    `UPDATE agent_memories SET title=?, content=?, status=?, confidence=?, project_id=?, updated_at=? WHERE id=? AND deleted_at IS NULL`,
    patch.title ?? cur.title,
    patch.content ?? cur.content,
    patch.status ?? cur.status,
    patch.confidence ?? cur.confidence,
    patch.projectId === undefined ? cur.projectId : patch.projectId,
    now.toISOString(),
    id,
  );
  await audit(db, now, actor, 'agent.memory.update', 'agent_memory', id, {
    fields: Object.keys(patch).join(','),
    confirmed: patch.confidence === 'confirmed',
  });
  return getMemory(db, id);
}

/** 기존 soft delete 원칙: 행은 남기고 deleted_at만 기록 */
export async function deleteMemory(db: Db, now: Date, id: number, actor: string): Promise<void> {
  const res = await run(
    db,
    `UPDATE agent_memories SET deleted_at=?, status='inactive', updated_at=? WHERE id=? AND deleted_at IS NULL`,
    now.toISOString(),
    now.toISOString(),
    id,
  );
  if (res.meta.changes === 0) throw notFound('기억이 없습니다.');
  await audit(db, now, actor, 'agent.memory.delete', 'agent_memory', id, {});
}

/**
 * 작업 결과에서 나온 개선 정보를 ‘제안’으로 저장한다(근거 포함, suggested). 같은 dedupe key가 있으면 근거만 갱신한다.
 * 추측이 아니라 실제 집계 수치만 근거로 쓴다(summarize.ts).
 */
export async function suggestInsights(
  db: Db,
  now: Date,
  taskId: number,
  insights: InsightSuggestion[],
): Promise<number> {
  let n = 0;
  const iso = now.toISOString();
  for (const i of insights.slice(0, 3)) {
    if (detectSensitive(`${i.title} ${i.content}`)) continue;
    const res = await run(
      db,
      `INSERT INTO agent_memories (category, project_id, title, content, source, source_ref, confidence, evidence_json, status, dedupe_key, created_at, updated_at)
       VALUES ('LEARNED_INSIGHT',?,?,?,'agent',?,'suggested',?,'active',?,?,?)
       ON CONFLICT(dedupe_key) WHERE dedupe_key IS NOT NULL AND deleted_at IS NULL
       DO UPDATE SET content=excluded.content, evidence_json=excluded.evidence_json, source_ref=excluded.source_ref, updated_at=excluded.updated_at`,
      i.projectId,
      i.title,
      i.content,
      `task:${taskId}`,
      JSON.stringify(i.evidence),
      i.dedupeKey,
      iso,
      iso,
    );
    n += res.meta.changes;
  }
  return n;
}
