import type { Db, DbRunResult, DbStatement } from '../../lib/db';
import { sha256Hex } from '../../security/crypto';

/**
 * D1 무료 플랜은 Worker 호출 1회당 쿼리 50개까지다(db.batch()는 1개로 센다 — 공식 문서 D1 Limits).
 * Agent는 이 래퍼로 자기 쿼리를 세고, 예산이 모자라면 남은 Step을 다음 호출(다음 요청·다음 tick)로 넘긴다.
 */
export class QueryBudget {
  used = 0;
  constructor(readonly limit: number) {}
  remaining(): number {
    return this.limit - this.used;
  }
  wrap(db: Db): Db {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- 래퍼 안에서 카운터를 공유한다
    const budget = this;
    const wrapStmt = (s: DbStatement): DbStatement => ({
      bind: (...values: unknown[]) => wrapStmt(s.bind(...values)),
      first: <T>() => {
        budget.used++;
        return s.first<T>();
      },
      all: <T>() => {
        budget.used++;
        return s.all<T>();
      },
      run: (): Promise<DbRunResult> => {
        budget.used++;
        return s.run();
      },
      // 원본 statement(batch에 넘길 때 필요)
      ...({ __raw: s } as object),
    });
    return {
      prepare: (sql: string) => wrapStmt(db.prepare(sql)),
      batch: (statements: DbStatement[]) => {
        budget.used++;
        return db.batch(statements.map((s) => (s as unknown as { __raw?: DbStatement }).__raw ?? s));
      },
    };
  }
}

/** 키 순서를 고정한 JSON(해시 입력용) */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const obj = v as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

/** 승인 대상 고정용 해시: Skill ID + 검증된 입력 */
export const paramsHash = (skillId: string, input: unknown) => sha256Hex(`${skillId}|${canonicalJson(input)}`);
