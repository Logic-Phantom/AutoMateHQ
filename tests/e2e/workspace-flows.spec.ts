import { expect, test } from '@playwright/test';
import { goTo, login } from './nav';

// 3.1 워크스페이스 인터랙션(샘플 모드, 외부 API 호출 없음)
test.describe('3.1 인터랙션', () => {
  test.beforeEach(async ({ page }) => login(page));

  test('모든 상단 메뉴로 이동할 수 있다', async ({ page }) => {
    const targets: [string, string, RegExp][] = [
      ['AI 에이전트', '프로젝트 기억', /\/agent\/memory$/],
      ['AI 에이전트', '스킬·설정', /\/agent\/skills$/],
      ['운영', '실행 이력', /\/runs/],
      ['운영', '이상 징후', /\/anomalies$/],
      ['운영', '장애 관리', /\/incidents$/],
      ['운영', '복구 Runbook', /\/runbooks$/],
      ['운영', 'AI 유지보수', /\/maintenance$/],
      ['운영', '콘텐츠 게시', /\/publications$/],
      ['운영', '비용·사용량', /\/usage$/],
      ['운영', '알림', /\/notifications$/],
      ['연동', '연동 관리', /\/integrations$/],
      ['연동', '연동 설정', /\/settings$/],
    ];
    for (const [section, item, url] of targets) {
      await goTo(page, section, item);
      await expect(page).toHaveURL(url);
    }
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '프로젝트' }).click();
    await expect(page).toHaveURL(/\/projects$/);
  });

  test('커맨드 팔레트(Ctrl+K)로 화면을 검색해 이동한다', async ({ page }) => {
    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox', { name: '화면·프로젝트·동작 검색' });
    await expect(input).toBeVisible();
    await input.fill('이상');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/anomalies$/);
  });

  test('기간 전환은 URL에 남고 표 보기로 전환된다', async ({ page }) => {
    await page.getByRole('tab', { name: '7D' }).click();
    await expect(page).toHaveURL(/period=7d/);
    await expect(page.getByRole('img', { name: /최근 7일 실행 결과/ })).toBeVisible();
    await page.getByRole('button', { name: '표' }).click();
    await expect(page.getByRole('table', { name: /최근 7일 실행 결과 표/ })).toBeVisible();
    await page.getByRole('tab', { name: '24H' }).click();
    await expect(page).toHaveURL(/period=24h/);
  });

  test('프로젝트 행을 누르면 Inspector가 열리고 Esc로 닫힌다', async ({ page }) => {
    await page.getByRole('button', { name: /상세 열기$/ }).first().click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByRole('heading', { name: '최근 실행' })).toBeVisible();
    await expect(drawer.getByRole('link', { name: /상세·수정/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
  });

  test('운영 모자이크를 드래그해 범위를 고르면 해당 구간 실행 이력으로 이동한다', async ({ page }) => {
    // 조각이 모이는 등장 모션이 끝난 뒤의 위치로 드래그하도록 모션 감소를 켠다
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    const cells = page.getByRole('gridcell');
    await expect(cells.first()).toBeVisible();
    await cells.first().scrollIntoViewIfNeeded();
    const a = await cells.nth(0).boundingBox();
    const b = await cells.nth(4).boundingBox();
    await page.mouse.move(a!.x + 4, a!.y + 4);
    await page.mouse.down();
    await page.mouse.move(b!.x + 4, b!.y + 4, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByText('선택 구간')).toBeVisible();
    await page.getByRole('button', { name: /실행 이력 보기/ }).click();
    await expect(page).toHaveURL(/\/runs\?.*from=/);
  });

  test('테마를 다크로 고정하면 html에 data-theme가 붙고 새로고침 후에도 유지된다', async ({ page }) => {
    await page.getByRole('button', { name: '테마 설정' }).click();
    await page.getByRole('menuitemradio', { name: '다크' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: '테마 설정' }).click();
    await page.getByRole('menuitemradio', { name: '시스템 설정' }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  });

  test('에이전트: 입력 중 추천 명령이 보이고 Ctrl+Enter로 계획을 만든다', async ({ page }) => {
    await page.goto('/agent');
    const box = page.getByLabel('Agent 명령');
    await box.fill('이상 징후');
    await expect(page.getByRole('listbox', { name: '추천 명령' })).toBeVisible();
    await box.fill('현재 이상 징후를 정리해 줘');
    await box.press('Control+Enter');
    await expect(page.getByRole('heading', { name: '실행 계획 미리보기' })).toBeVisible();
    await page.getByRole('button', { name: /^단계 1 상세/ }).click();
    await expect(page.getByText('계획됨(아직 실행 전)')).toBeVisible();
  });

  test('장애 미리보기 Drawer와 Runbook 목록·상세가 동작한다', async ({ page }) => {
    await page.goto('/incidents');
    await page.getByRole('button', { name: /미리보기$/ }).first().click();
    await expect(page.getByRole('dialog').getByRole('link', { name: '상세·AI 분석' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.goto('/runbooks');
    const options = page.getByRole('listbox', { name: 'Runbook' }).getByRole('option');
    await expect(options.first()).toBeVisible();
    await options.nth(1).getByRole('button').click();
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('복구 확인 방법')).toBeVisible();
    await page.getByRole('tab', { name: '높음' }).click();
    await expect(page.getByText('설정·외부 변경이 필요합니다', { exact: false })).toBeVisible();
  });

  test('연동 상태 요약에서 각 연동 카드로 이동한다', async ({ page }) => {
    await page.goto('/integrations');
    const rail = page.getByRole('navigation', { name: '연동 상태 요약' });
    await expect(rail.getByRole('link')).toHaveCount(5);
    await rail.getByRole('link', { name: /Claude Routine/ }).click();
    await expect(page).toHaveURL(/#int-routine$/);
  });

  test('모바일(375px) 개요·실행 이력은 가로 스크롤이 없다', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    for (const path of ['/', '/runs', '/projects', '/incidents', '/integrations', '/runbooks', '/maintenance', '/publications', '/usage', '/notifications']) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, path).toBeLessThanOrEqual(1);
    }
  });
});
