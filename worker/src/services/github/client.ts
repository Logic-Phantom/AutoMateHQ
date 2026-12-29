import type { ApiErrorCode } from '../../../../shared/constants';
import type { FetchFn } from '../../env';
import { redact } from '../../security/redact';

/**
 * GitHub REST API 최소 클라이언트.
 * 문서: https://docs.github.com/en/rest/actions/workflow-runs
 * 오류는 401/403/404/rate limit/5xx/네트워크로 구분해 돌려준다.
 */
export const GITHUB_API = 'https://api.github.com';
export const GITHUB_API_VERSION = '2022-11-28';
const LOG_TAIL_BYTES = 300_000;

export class GithubApiError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    public readonly httpStatus: number | null,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export function classifyGithubError(status: number, headers: Headers, bodyText: string): GithubApiError {
  const msg = redact(safeMessage(bodyText));
  if (status === 401) return new GithubApiError('AUTH_INVALID', 401, `GitHub 인증 오류(401): 토큰이 만료되었거나 잘못되었습니다. ${msg}`);
  if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(bodyText)))) {
    const reset = Number(headers.get('x-ratelimit-reset') ?? 0);
    const retryAfter = Number(headers.get('retry-after') ?? 0) || (reset ? Math.max(0, reset - Math.floor(Date.now() / 1000)) : 60);
    return new GithubApiError('RATE_LIMITED', status, `GitHub 호출 제한에 걸렸습니다. 약 ${retryAfter}초 후 재시도`, retryAfter);
  }
  if (status === 403) return new GithubApiError('PERMISSION_DENIED', 403, `GitHub 권한 부족(403): 토큰 권한·저장소 범위를 확인하세요. ${msg}`);
  if (status === 404) return new GithubApiError('NOT_FOUND', 404, `대상 없음(404): 저장소/실행이 없거나 토큰이 접근할 수 없습니다.`);
  if (status === 422) return new GithubApiError('VALIDATION_FAILED', 422, `GitHub 요청 거부(422): ${msg}`);
  if (status >= 500) return new GithubApiError('UPSTREAM_ERROR', status, `GitHub 서버 오류(${status})`);
  return new GithubApiError('UPSTREAM_ERROR', status, `GitHub 오류(${status}): ${msg}`);
}

function safeMessage(bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as { message?: string };
    return parsed.message ?? '';
  } catch {
    return '';
  }
}

export interface WorkflowRunApi {
  id: number;
  name: string | null;
  path?: string;
  event: string;
  status: string | null; // queued/in_progress/completed/waiting/requested/pending
  conclusion: string | null; // success/failure/cancelled/skipped/timed_out/action_required/neutral/startup_failure/stale
  head_branch: string | null;
  head_sha: string;
  html_url: string;
  run_attempt?: number;
  run_started_at?: string;
  created_at: string;
  updated_at: string;
  workflow_id: number;
}

export interface CommitApi {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    author: { name: string; date: string } | null;
    committer: { name: string; date: string } | null;
  };
}

export interface WorkflowApi {
  id: number;
  name: string;
  path: string;
  state: string; // active / disabled_manually / disabled_inactivity / deleted
}

export class GithubClient {
  /** 마지막 응답의 `github-authentication-token-expiration` 헤더(만료일이 있는 PAT만 내려옴). 토큰 만료 관리에 쓴다. */
  lastTokenExpiration: string | null = null;
  constructor(
    private readonly token: string,
    private readonly fetchFn: FetchFn,
  ) {}

  private async request<T>(method: string, path: string, body?: unknown, accept = 'application/vnd.github+json'): Promise<{ data: T; status: number; headers: Headers }> {
    let res: Response;
    try {
      res = await this.fetchFn(`${GITHUB_API}${path}`, {
        method,
        headers: {
          Accept: accept,
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
          'User-Agent': 'AI-Automation-HQ',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new GithubApiError('NETWORK_ERROR', null, `GitHub 연결 실패: ${redact((err as Error).message ?? '')}`);
    }
    this.lastTokenExpiration = res.headers.get('github-authentication-token-expiration') ?? this.lastTokenExpiration;
    const text = await res.text();
    if (!res.ok) throw classifyGithubError(res.status, res.headers, text);
    return { data: (text ? JSON.parse(text) : {}) as T, status: res.status, headers: res.headers };
  }

  async getAuthenticatedUser() {
    return (await this.request<{ login: string }>('GET', '/user')).data;
  }

  async getRepo(owner: string, repo: string) {
    return (
      await this.request<{ full_name: string; default_branch: string; private: boolean; html_url: string; archived: boolean }>(
        'GET',
        `/repos/${enc(owner)}/${enc(repo)}`,
      )
    ).data;
  }

  async listWorkflows(owner: string, repo: string) {
    return (await this.request<{ workflows: WorkflowApi[] }>('GET', `/repos/${enc(owner)}/${enc(repo)}/actions/workflows?per_page=100`))
      .data.workflows;
  }

  /** workflowFile 지정 시 해당 워크플로만 조회한다. */
  async listRuns(owner: string, repo: string, opts: { workflowFile?: string | null; event?: string; perPage?: number } = {}) {
    const qs = new URLSearchParams({ per_page: String(opts.perPage ?? 15) });
    if (opts.event) qs.set('event', opts.event);
    const base = opts.workflowFile
      ? `/repos/${enc(owner)}/${enc(repo)}/actions/workflows/${enc(opts.workflowFile)}/runs`
      : `/repos/${enc(owner)}/${enc(repo)}/actions/runs`;
    return (await this.request<{ workflow_runs: WorkflowRunApi[] }>('GET', `${base}?${qs}`)).data.workflow_runs;
  }

  /** 브랜치의 최근 커밋(최신순). since는 ISO 시각. */
  /** run의 job·step 상태(로그 원문이 아닌 메타데이터만). 실패한 단계 이름을 찾는 데 쓴다. */
  async listJobs(owner: string, repo: string, runId: number | string) {
    return (
      await this.request<{
        jobs: { id: number; name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null; html_url: string; steps?: { name: string; status: string; conclusion: string | null; number: number }[] }[];
      }>('GET', `/repos/${enc(owner)}/${enc(repo)}/actions/runs/${enc(String(runId))}/jobs?per_page=30`)
    ).data.jobs;
  }

  /**
   * job 로그의 끝부분. GitHub가 짧게 쓰는 저장소 주소로 넘겨주며, 그 주소에는 토큰을 보내지 않는다.
   * 보통 100KB 이하라 통째로 받고, 크면 끝의 LOG_TAIL_BYTES만 다시 받는다.
   */
  async getJobLogTail(owner: string, repo: string, jobId: number): Promise<string> {
    const get = async (url: string, headers: Record<string, string>) => {
      try {
        return await this.fetchFn(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
      } catch (err) {
        throw new GithubApiError('NETWORK_ERROR', null, `GitHub 연결 실패: ${redact((err as Error).message ?? '')}`);
      }
    };
    const res = await get(`${GITHUB_API}/repos/${enc(owner)}/${enc(repo)}/actions/jobs/${jobId}/logs`, {
      Authorization: `Bearer ${this.token}`,
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      'User-Agent': 'AI-Automation-HQ',
    });
    const location = res.headers.get('location');
    if (res.status !== 302 || !location?.startsWith('https://'))
      throw classifyGithubError(res.status, res.headers, res.ok ? '' : await res.text());
    let log = await get(location, {});
    const size = Number(log.headers.get('content-length') ?? 0);
    if (log.ok && size > LOG_TAIL_BYTES) {
      await log.body?.cancel();
      log = await get(location, { Range: `bytes=${size - LOG_TAIL_BYTES}-` });
      if (log.ok && log.status !== 206) throw new GithubApiError('UPSTREAM_ERROR', log.status, 'GitHub 로그 일부 받기 실패');
    }
    if (!log.ok) throw new GithubApiError('UPSTREAM_ERROR', log.status, `GitHub 로그 저장소 오류(${log.status})`);
    return log.text();
  }

  async listCommits(owner: string, repo: string, opts: { branch?: string | null; since?: string; perPage?: number } = {}) {
    const qs = new URLSearchParams({ per_page: String(opts.perPage ?? 30) });
    if (opts.branch) qs.set('sha', opts.branch);
    if (opts.since) qs.set('since', opts.since);
    return (await this.request<CommitApi[]>('GET', `/repos/${enc(owner)}/${enc(repo)}/commits?${qs}`)).data;
  }

  /** 저장소의 JSON 파일 하나를 읽는다. */
  async getJsonFile(owner: string, repo: string, path: string, ref: string): Promise<unknown> {
    const url = `/repos/${enc(owner)}/${enc(repo)}/contents/${enc(path)}?ref=${enc(ref)}`;
    return (await this.request<unknown>('GET', url, undefined, 'application/vnd.github.raw+json')).data;
  }

  /**
   * 저장소의 텍스트 파일 하나를 읽는다. 지난번 etag를 주면 바뀌지 않았을 때 본문 없이 null을 돌려준다
   * (GitHub 304 응답은 호출 한도에서 빠지고, 읽기·해석·DB 쓰기도 건너뛸 수 있다).
   */
  async getTextFile(
    owner: string,
    repo: string,
    file: { path: string; ref: string },
    opts: { etag?: string | null; maxBytes: number },
  ): Promise<{ text: string; etag: string | null } | null> {
    const path = file.path.split('/').map(enc).join('/');
    let res: Response;
    try {
      res = await this.fetchFn(`${GITHUB_API}/repos/${enc(owner)}/${enc(repo)}/contents/${path}?ref=${enc(file.ref)}`, {
        headers: {
          Accept: 'application/vnd.github.raw+json',
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
          'User-Agent': 'AI-Automation-HQ',
          ...(opts.etag ? { 'If-None-Match': opts.etag } : {}),
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new GithubApiError('NETWORK_ERROR', null, `GitHub 연결 실패: ${redact((err as Error).message ?? '')}`);
    }
    if (res.status === 304) return null;
    if (!res.ok) throw classifyGithubError(res.status, res.headers, await res.text());
    const tooLarge = () => new GithubApiError('VALIDATION_FAILED', res.status, `파일이 너무 큽니다(${opts.maxBytes}바이트 초과).`);
    if (Number(res.headers.get('content-length') ?? 0) > opts.maxBytes) {
      await res.body?.cancel();
      throw tooLarge();
    }
    const text = await res.text();
    if (text.length > opts.maxBytes) throw tooLarge();
    return { text, etag: res.headers.get('etag') };
  }

  async getRun(owner: string, repo: string, runId: number | string) {
    return (await this.request<WorkflowRunApi>('GET', `/repos/${enc(owner)}/${enc(repo)}/actions/runs/${enc(String(runId))}`)).data;
  }

  /** 실패한 job만 재실행(201) 또는 전체 재실행(201). Actions write 권한 필요. */
  async rerun(owner: string, repo: string, runId: number | string, failedJobsOnly: boolean) {
    const suffix = failedJobsOnly ? 'rerun-failed-jobs' : 'rerun';
    const res = await this.request<unknown>('POST', `/repos/${enc(owner)}/${enc(repo)}/actions/runs/${enc(String(runId))}/${suffix}`, {});
    return res.status;
  }

  async rateLimit() {
    return (await this.request<{ resources: { core: { limit: number; remaining: number; reset: number } } }>('GET', '/rate_limit')).data
      .resources.core;
  }
}

function enc(v: string): string {
  return encodeURIComponent(v);
}

/** GitHub status/conclusion → HQ run 상태 */
export function normalizeRunStatus(status: string | null, conclusion: string | null): string {
  if (status !== 'completed') {
    if (status === 'in_progress') return 'running';
    return 'queued';
  }
  switch (conclusion) {
    case 'success':
      return 'success';
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return 'failure';
    case 'cancelled':
      return 'cancelled';
    case 'skipped':
    case 'neutral':
    case 'stale':
      return 'skipped';
    case 'action_required':
      return 'queued';
    default:
      return 'unknown';
  }
}
