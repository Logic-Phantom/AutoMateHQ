import { expect, type Page } from '@playwright/test';

/** 로그인(샘플 모드 비밀번호 demo) 후 운영 개요가 보일 때까지 기다린다 */
export async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel('비밀번호').fill('demo');
  await page.getByRole('button', { name: '로그인' }).click();
  // 첫 로그인은 로컬 Worker·D1이 데워지는 중이라 여러 워커가 동시에 들어오면 개요 로딩이 5초를 넘기기도 한다.
  await expect(page.getByRole('heading', { name: '운영 현황' })).toBeVisible({ timeout: 20_000 });
}

/** 상단 주 메뉴(3.1): 섹션 드롭다운을 열고 하위 화면으로 이동한다 */
export async function goTo(page: Page, section: string, item: string) {
  const nav = page.getByRole('navigation', { name: '주 메뉴' });
  await nav.getByRole('button', { name: section, exact: true }).click();
  await nav.getByRole('link', { name: new RegExp(`^${item}`) }).click();
}
