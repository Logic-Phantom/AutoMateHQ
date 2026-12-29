import { z } from 'zod';
import { CATEGORIES } from '../../../../../shared/constants';
import type { Verification } from '../types';

/** 여러 Skill이 같이 쓰는 입력 조각 */
export const projectScope = {
  projectIds: z.array(z.number().int().positive()).max(30).optional(),
  categories: z.array(z.enum(CATEGORIES)).max(8).optional(),
};
export const periodDays = z.union([z.literal(1), z.literal(7), z.literal(14), z.literal(30)]);

export const item = z.looseObject({});
export const items = z.array(item);

/** 조회형 Skill: HQ D1의 실제 기록을 읽었으므로 ‘데이터로 확인됨’. 표본이 없으면 그렇다고 적는다 */
export function readVerification(count: number, what: string): Verification {
  return count > 0
    ? { status: 'VERIFIED_COMPLETED', note: `HQ에 기록된 ${what} ${count}건을 조회했습니다.` }
    : { status: 'VERIFIED_COMPLETED', note: `조건에 맞는 ${what}이(가) 없습니다(조회는 정상).` };
}

export function inScope(
  p: { id: number; category: string },
  scope: { projectIds?: number[]; categories?: string[] },
): boolean {
  if (scope.projectIds?.length && !scope.projectIds.includes(p.id)) return false;
  if (scope.categories?.length && !scope.categories.includes(p.category)) return false;
  return true;
}

export const CONTENT_CATEGORIES = ['youtube', 'instagram', 'threads', 'facebook', 'tiktok'] as const;
