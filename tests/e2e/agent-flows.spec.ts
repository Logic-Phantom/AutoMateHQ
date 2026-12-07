import { expect, test, type Page } from '@playwright/test';
import { goTo, login } from './nav';

// Personal Agent(3.0-A) 흐름 — 샘플 모드(로컬 전용 D1, 외부 API 호출 없음)
async function planCommand(page: Page, command: string) {
  await page.goto('/agent');
  await page.getByLabel('Agent 명령').fill(command);
  await page.getByRole('button', { name: '계획 만들기' }).click();
  await expect(page.getByRole('heading', { name: '실행 계획 미리보기' })).toBeVisible();
}

/**
 * 같은 계획(planHash·날짜)의 진행 중 작업이 남아 있으면 서버가 새 작업을 막는다(DUPLICATE_TASK).
 * 이전 테스트 실행이 남긴 작업이 있으면 화면에서 취소해 정리한 뒤, 항상 새 작업으로 시작한다.
 * 이렇게 해야 로컬 샘플 DB를 초기화하지 않고 여러 번 돌려도 같은 결과가 나온다.
 */
async function createFreshTask(page: Page, command: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await planCommand(page, command);
    const dup = page.getByRole('link', { name: '진행 중인 작업 보기' });
    if (!(await dup.isVisible())) {
      await page.getByRole('button', { name: /^(작업 만들기|실행)/ }).click();
      return;
    }
    await dup.click();
    await expect(page).toHaveURL(/\/agent\/tasks\/\d+/);
    // 작업 화면이 다 그려진 뒤 취소한다. 실행 중이던 작업은 다음 단계 경계에서 멈추므로,
    // 취소 버튼이 사라질 때까지(=종료 상태) 새로 불러오며 필요하면 다시 누른다.
    await expect(async () => {
      await page.reload();
      await expect(page.getByRole('heading', { name: /^작업 #\d+$/ })).toBeVisible();
      const cancel = page.getByRole('button', { name: '작업 취소' });
      if ((await cancel.count()) > 0 && (await cancel.isEnabled())) {
        await cancel.click();
        await expect(cancel).toHaveCount(0, { timeout: 3_000 });
      }
      await expect(page.getByRole('button', { name: /^(작업 취소|취소 요청됨)$/ })).toHaveCount(0);
    }).toPass({ timeout: 30_000 });
  }
  throw new Error('이전 실행이 남긴 작업을 정리하지 못했습니다.');
}

test.describe('AI Agent(샘플 모드)', () => {
  test.beforeEach(async ({ page }) => login(page));

  test('메뉴에서 Agent 화면으로 이동하고 예시 명령이 보인다', async ({ page }) => {
    await goTo(page, 'AI 에이전트', '명령·작업');
    await expect(page.getByRole('heading', { name: 'AI 에이전트' })).toBeVisible();
    await expect(page.getByRole('button', { name: '오늘 전체 프로젝트 상태를 확인해 줘', exact: true })).toBeVisible();
  });

  test('읽기 전용 명령: 계획 → 승인 없이 실행 → 결과·검증 상태 표시', async ({ page }) => {
    await planCommand(page, '현재 이상 징후를 정리해 줘');
    await expect(page.getByText('모든 단계가 승인 없이 실행됩니다.')).toBeVisible();
    await page.getByRole('button', { name: /^실행/ }).click();
    await expect(page).toHaveURL(/\/agent\/tasks\/\d+/);
    await expect(page.getByText(/^(성공|부분 성공)$/).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { name: '결과 보고' })).toBeVisible();
    await expect(page.getByText('데이터로 확인됨').first()).toBeVisible();
  });

  test('제작·게시 요청은 미연결로 표시하고 실행하지 않는다', async ({ page }) => {
    await planCommand(page, '오늘 자동으로 모든 콘텐츠를 새로 제작해서 게시해 줘');
    await expect(page.getByText('실행하지 않는 요청(미연결·미지원)')).toBeVisible();
    await expect(page.getByText('승인 후 실행')).toHaveCount(0);
  });

  test('복구 계획: 승인 대기 단계의 승인 모달에 파라미터가 보이고, 거절하면 실행하지 않는다', async ({ page }) => {
    await createFreshTask(page, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    await expect(page).toHaveURL(/\/agent\/tasks\/\d+/);
    const approve = page.getByRole('button', { name: '승인하고 실행' }).first();
    await expect(approve).toBeVisible({ timeout: 30_000 });
    await approve.click();
    await expect(page.getByRole('heading', { name: '이 단계를 승인할까요?' })).toBeVisible();
    await expect(page.getByText('실행 파라미터')).toBeVisible();
    await page.getByRole('button', { name: '닫기' }).click();
    await page.getByRole('button', { name: '거절', exact: true }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: '거절' }).click();
    await expect(page.getByRole('heading', { name: '승인 기록' })).toBeVisible();
  });

  test('프로젝트 기억: 등록·수정·삭제, 비밀 값은 거부', async ({ page }) => {
    const title = `E2E 선호 ${Date.now()}`;
    await page.goto('/agent/memory');
    await page.getByRole('button', { name: '기억 추가' }).click();
    await page.getByLabel('제목').fill(title);
    await page.getByLabel('내용').fill('token=ghp_abcdefghijklmnopqrstuvwx');
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
    await page.getByLabel('내용').fill('새 유료 API는 쓰지 않는다');
    await page.getByRole('button', { name: '저장' }).click();
    const item = page.getByRole('listitem').filter({ hasText: title });
    await expect(item).toBeVisible();
    await item.getByRole('button', { name: '수정' }).click();
    await page.getByLabel('내용').fill('유료 API·유료 SaaS 금지');
    await page.getByRole('button', { name: '저장' }).click();
    await expect(item.getByText('유료 API·유료 SaaS 금지')).toBeVisible();
    page.once('dialog', (d) => void d.accept());
    await item.getByRole('button', { name: '삭제' }).click();
    await expect(page.getByText(title)).toHaveCount(0);
  });

  test('스킬 화면은 미연결 Skill과 위험 등급을 보여 준다', async ({ page }) => {
    await page.goto('/agent/skills');
    await expect(page.getByRole('heading', { name: '위험 등급별 스킬' })).toBeVisible();
    await expect(page.getByText('미연결').first()).toBeVisible();
  });

  test('모바일(375px)에서 가로 스크롤 없이 보인다', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    for (const path of ['/agent', '/agent/memory', '/agent/skills', '/']) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
});
