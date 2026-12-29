// 규칙 기반 한국어 명령 해석기(유료 LLM 없음). 순수 함수: 입력은 명령 문자열과 D1에서 읽은 프로젝트 목록뿐이다.
// 명령은 사용자 입력이므로 여기서 나온 값은 ‘어떤 등록 Skill을 어떤 등록 프로젝트에 쓸지’만 정한다.
import type { ProjectCategory } from '../../../../../shared/constants';
import { INTENTS, type IntentId, UNSUPPORTED_CAPABILITIES } from './intents';

export interface CatalogProject {
  id: number;
  name: string;
  projectKey: string;
  repoName: string | null;
  category: string;
}

export interface ParsedCommand {
  original: string;
  normalized: string;
  intent: IntentId;
  /** 함께 감지된 의도(복합 명령) */
  secondaryIntents: IntentId[];
  confidence: number;
  matchedKeywords: string[];
  scope: 'all' | 'projects' | 'categories' | 'unspecified';
  projects: { id: number; name: string; matchedBy: string }[];
  categories: ProjectCategory[];
  periodDays: 1 | 7 | 14 | 30 | null;
  incidentIds: number[];
  anomalyIds: number[];
  wantsExecution: boolean;
  unsupported: { capability: string; label: string; reason: string }[];
  maintenanceMode: 'AUDIT' | 'PROPOSE' | 'DRAFT_PR' | null;
  useRoutine: boolean;
}

/** 비교용: 소문자·공백·구두점 제거 */
export const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/\[샘플\]/g, '')
    .replace(/[\s\-_.,!?·'"“”‘’()[\]{}:;/\\]+/g, '');

export function normalizeCommand(s: string): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, 500);
}

const CATEGORY_WORDS: { words: string[]; categories: ProjectCategory[] }[] = [
  { words: ['유튜브', 'youtube', '쇼츠', 'shorts'], categories: ['youtube'] },
  { words: ['인스타그램', '인스타', 'instagram'], categories: ['instagram'] },
  { words: ['스레드', 'threads'], categories: ['threads'] },
  { words: ['페이스북', 'facebook'], categories: ['facebook'] },
  { words: ['틱톡', 'tiktok'], categories: ['tiktok'] },
  { words: ['브리핑'], categories: ['briefing'] },
  {
    words: ['콘텐츠자동화', '콘텐츠프로젝트', '모든콘텐츠', '콘텐츠전부', 'sns자동화'],
    categories: ['youtube', 'instagram', 'threads', 'facebook', 'tiktok'],
  },
];

const ALL_WORDS = ['전체', '모든', '모두', '전부'];

function parsePeriod(text: string): 1 | 7 | 14 | 30 | null {
  const m = text.match(/(\d{1,2})\s*일/);
  if (m) {
    const n = Number(m[1]);
    if (n <= 1) return 1;
    if (n <= 7) return 7;
    if (n <= 14) return 14;
    return 30;
  }
  if (/이번\s*주|일주일|한\s*주|지난\s*주|최근\s*주/.test(text)) return 7;
  if (/2주|이주일/.test(text)) return 14;
  if (/한\s*달|30일|이번\s*달|최근\s*달/.test(text)) return 30;
  if (/오늘|금일/.test(text)) return 1;
  return null;
}

function parseIds(text: string, words: string): number[] {
  const re = new RegExp(`(?:${words})\\s*#?\\s*(\\d{1,7})\\s*(?:번)?`, 'gi');
  return [...text.matchAll(re)].map((m) => Number(m[1])).filter((n) => n > 0);
}

/** 프로젝트 이름·키·저장소 이름을 별칭으로 쓴다. 2글자 미만 별칭은 오탐이 많아 쓰지 않는다 */
export function projectAliases(p: CatalogProject): string[] {
  const out = new Set<string>();
  for (const a of [p.name, p.projectKey, p.repoName ?? '']) {
    const s = squash(a);
    if (s.length >= 2) out.add(s);
  }
  return [...out];
}

export function parseCommand(command: string, catalog: CatalogProject[]): ParsedCommand {
  const normalized = normalizeCommand(command);
  const text = normalized.toLowerCase();
  const flat = squash(normalized);

  // ---- 의도 점수: 강한 구문 > 단어. 가장 높은 점수가 주 의도, 나머지는 보조 ----
  const scores = new Map<IntentId, { score: number; words: string[] }>();
  for (const intent of INTENTS) {
    let score = 0;
    const words: string[] = [];
    for (const k of intent.strong) {
      if (flat.includes(squash(k))) {
        score = Math.max(score, 0.9);
        words.push(k);
      }
    }
    for (const k of intent.weak) {
      if (flat.includes(squash(k))) {
        score = Math.max(score, score >= 0.6 ? Math.min(0.95, score + 0.05) : 0.65);
        words.push(k);
      }
    }
    if (score > 0) scores.set(intent.id, { score, words });
  }

  // ---- 대상 ----
  const projects: ParsedCommand['projects'] = [];
  for (const p of catalog) {
    const hit = projectAliases(p).find((a) => flat.includes(a));
    if (hit) projects.push({ id: p.id, name: p.name, matchedBy: hit });
  }
  const categories = new Set<ProjectCategory>();
  for (const c of CATEGORY_WORDS)
    if (c.words.some((w) => flat.includes(squash(w)))) c.categories.forEach((x) => categories.add(x));
  const all = ALL_WORDS.some((w) => text.includes(w)) && /프로젝트|상태|현황|콘텐츠|자동화|점검|확인/.test(text);

  // ---- 지원하지 않는 기능 ----
  const unsupported: ParsedCommand['unsupported'] = [];
  for (const u of UNSUPPORTED_CAPABILITIES) {
    if (u.patterns.some((re) => re.test(text)))
      unsupported.push({ capability: u.capability, label: u.label, reason: u.reason });
  }

  let ranked = [...scores.entries()].sort((a, b) => b[1].score - a[1].score);
  // 제작·게시 요청만 있으면(지원 안 됨) 현황 확인 의도로 대신 계획한다
  if (ranked.length === 0 && unsupported.some((u) => u.capability.startsWith('content.'))) {
    ranked = [['content_status', { score: 0.7, words: ['(제작·게시 요청 → 현황 확인)'] }]];
  }
  // 범위만 있고(“전체 프로젝트 확인”) 의도 단어가 약하면 전체 현황으로 본다
  if (ranked.length === 0 && (all || projects.length > 0) && /확인|봐|알려|어때|어떻|체크|점검/.test(text)) {
    ranked = [
      [projects.length > 0 && !all ? 'project_inspect' : 'status_overview', { score: 0.65, words: ['(대상+확인)'] }],
    ];
  }

  const top = ranked[0];
  const intent: IntentId = top ? top[0] : unsupported.length ? 'unsupported' : 'unknown';
  const confidence = top ? top[1].score : unsupported.length ? 0.8 : 0.2;

  const maintenanceMode = /\bpr\b|풀\s*리퀘|draft\s*pr|드래프트/.test(text)
    ? 'DRAFT_PR'
    : /제안\s*모드|propose/.test(text)
      ? 'PROPOSE'
      : intent === 'maintenance_audit' || ranked.some(([i]) => i === 'maintenance_audit')
        ? 'AUDIT'
        : null;

  return {
    original: command,
    normalized,
    intent,
    secondaryIntents: ranked.slice(1).map(([i]) => i),
    confidence,
    matchedKeywords: ranked.flatMap(([, v]) => v.words).slice(0, 10),
    scope: projects.length > 0 ? 'projects' : categories.size > 0 ? 'categories' : all ? 'all' : 'unspecified',
    projects,
    categories: [...categories],
    periodDays: parsePeriod(text),
    incidentIds: parseIds(text, '장애|incident|인시던트'),
    anomalyIds: parseIds(text, '이상\\s*징후|anomaly'),
    wantsExecution: /실행해|복구해|처리해|재실행|돌려|진행해|만들어|올려|게시해/.test(text),
    unsupported,
    maintenanceMode,
    useRoutine: /ai\s*분석|routine|루틴|claude|자세히\s*분석|상세\s*분석/.test(text),
  };
}
