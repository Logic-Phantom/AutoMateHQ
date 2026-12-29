import { expect, test } from '@playwright/test';
import { goTo, login } from './nav';

// AI 운영 핵심 흐름(샘플 모드: 별도 로컬 D1, 외부 API 호출 없음 = Mock 환경)
test.describe('AI 운영 흐름(샘플 모드)', () => {
  test.beforeEach(async ({ page }) => login(page));

  test('대시보드에 AI Operations 지표와 영역이 보인다', async ({ page }) => {
    await expect(page.getByRole('region', { name: '핵심 지표' })).toBeVisible();
    await expect(page.getByText('전체 건강 점수')).toBeVisible();
    await expect(page.getByRole('heading', { name: '이상 징후 모니터' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '복구 센터' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '프로젝트 건강' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '연동 상태', exact: true })).toBeVisible();
  });

  test('이상 징후 → 장애 상세 → AI 분석 → Runbook 승인 모달 → 실행 결과', async ({ page }) => {
    await goTo(page, '운영', '이상 징후');
    await expect(page.getByRole('heading', { name: '이상 징후', exact: true })).toBeVisible();
    const spike = page.getByRole('link', { name: /실행 시간이 평소의/ }).first();
    await expect(spike).toBeVisible({ timeout: 20_000 }); // 샘플 모드는 첫 조회 때 점검을 돌린다
    await spike.click();
    await expect(page.getByText('기준값과 현재값')).toBeVisible();
    // 심각 이상 징후는 이미 장애로 연결돼 있다
    await page.getByRole('link', { name: /관련 장애 #\d+/ }).click();
    await expect(page.getByText('AI 장애 분석')).toBeVisible();

    // AI 분석: 샘플 모드는 Routine을 호출하지 않으므로 규칙 기반 결과만(‘AI 분석 완료’라고 표시하지 않음)
    await page.getByRole('button', { name: /AI 분석 시작|다시 분석/ }).click();
    await expect(page.getByText('샘플 모드: Claude Routine을 호출하지 않았습니다', { exact: false })).toBeVisible();
    await expect(page.getByText('FACT · 확인된 사실').first()).toBeVisible();
    await expect(page.getByText('HYPOTHESIS · 추정 원인(확정 아님)').first()).toBeVisible();
    await expect(page.getByText('UNKNOWN · 지금 데이터로 판단할 수 없는 것').first()).toBeVisible();
    await expect(page.getByText('AI 분석 완료', { exact: true })).toHaveCount(0);

    // LOW 점검 Runbook 실행
    await page.getByRole('button', { name: '점검 실행' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '실행', exact: true }).click();
    await expect(dialog.getByText('실행 완료')).toBeVisible();
    await dialog.getByRole('button', { name: '닫기' }).click();
  });

  test('외부 실행 Runbook은 승인 모달을 거치고, 샘플 모드에서는 실제 호출 없이 거부된다', async ({ page }) => {
    await goTo(page, '운영', '장애 관리');
    const runFailed = page.getByRole('link', { name: /최근 실행 실패/ }).first();
    await expect(runFailed).toBeVisible();
    await runFailed.click();
    await page.getByRole('button', { name: '실행 승인 요청' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('외부 실행에 영향을 주는 조치입니다', { exact: false })).toBeVisible();
    await dialog.getByRole('button', { name: '승인하고 실행' }).click();
    await expect(dialog.getByText(/샘플 모드에서는 외부 실행을 하지 않습니다/)).toBeVisible();
  });

  test('프로젝트 건강 점수와 연동 관리 화면', async ({ page }) => {
    await page.getByRole('link', { name: '프로젝트' }).first().click();
    await expect(page.getByRole('columnheader', { name: '건강 점수(14일)' })).toBeVisible();
    await page.getByRole('link', { name: '[샘플] 반도체 브리핑' }).click();
    await expect(page.getByText('건강 점수(참고 지표)')).toBeVisible();
    await expect(page.getByText('실행 성공률')).toBeVisible();

    await goTo(page, '연동', '연동 관리');
    await expect(page.getByRole('heading', { name: '연동 관리' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /GitHub/ }).first()).toBeVisible();
    await expect(page.getByText('Claude Routine').first()).toBeVisible();
  });

  test('콘텐츠 게시: 예약·보고·실제 확인을 구분하고, 확인하지 못한 이유를 보여 준다', async ({ page }) => {
    await goTo(page, '운영', '콘텐츠 게시');
    await expect(page.getByRole('row', { name: /어제의 기묘한 기록.*실제 게시 확인/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /어제의 스레드 글.*게시 완료 보고됨/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /내일 예약 글.*예약됨/ })).toBeVisible();
    // 예약 시각이 지났다고 게시된 것으로 치지 않는다
    await page.getByRole('tablist', { name: '게시 상태 필터' }).getByRole('tab', { name: '게시됨' }).click();
    await expect(page.getByRole('row', { name: /오늘 예약 글/ })).toHaveCount(0);
    // 확인할 방법이 없는 글은 ‘확인 필요’에 섞이지 않고 ‘확인 불가’에만 나온다
    await page.getByRole('tablist', { name: '게시 상태 필터' }).getByRole('tab', { name: '확인 필요' }).click();
    await expect(page.getByRole('row', { name: /오늘 예약 글/ })).toHaveCount(0);
    await page.getByRole('tablist', { name: '게시 상태 필터' }).getByRole('tab', { name: '확인 불가' }).click();
    await page.getByRole('button', { name: /오늘 예약 글 단계 보기/ }).click();
    await expect(page.getByRole('dialog').getByText('직접 확인해 주세요', { exact: false })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.goto('/projects/5');
    await expect(page.getByRole('heading', { name: '게시 기록' })).toBeVisible();
    await expect(page.getByText('예약 시각 지남 · 확인 불가')).toBeVisible();
  });

  test('복구 Runbook 목록', async ({ page }) => {
    await goTo(page, '운영', '복구 Runbook');
    await expect(page.getByRole('heading', { name: '복구 Runbook' })).toBeVisible();
    await expect(page.getByText('실패 Job 재실행').first()).toBeVisible();
    await expect(page.getByText('권장 조치만').first()).toBeVisible();
  });
});

test.describe('모바일 375px', () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test('이상 징후·장애 확인이 가로 스크롤 없이 된다', async ({ page }) => {
    await login(page);
    await page.getByRole('button', { name: '메뉴 열기' }).click();
    await page.getByRole('link', { name: '이상 징후' }).first().click();
    await expect(page.getByRole('heading', { name: '이상 징후', exact: true })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
