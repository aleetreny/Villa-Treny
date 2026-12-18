import { expect, test } from '@playwright/test';
import { publicDay } from '../../workers/habitat-runtime/src/debate/daily';
import { completedConversation } from '../../workers/habitat-runtime/test/fixtures/daily';
import { TODAY, labRoutes } from './lab-fixture';

test('homepage shows the latest complete debate with an honest status ribbon when today is held', async ({ page }) => {
  const heldToday = publicDay({
    ...completedConversation('2026-12-18'),
    status: 'held',
    phase: 'conversation',
    heldReason: 'attempt_limit',
    posts: completedConversation('2026-12-18').posts.slice(0, 1),
    summary: null,
  }, 0);
  const completeYesterday = publicDay(completedConversation('2026-12-17'), 3);

  await page.route('**/__habitat/v1/lab**', route => route.fulfill({ status: 404, json: { error: 'not_found' } }));
  await page.route('**/__habitat/v1/debates**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/recommendation')) return route.fulfill({ json: { recommended: false, recommendations: 3 } });
    if (path.endsWith('/jury-vote')) return route.fulfill({ json: { myPick: null, counts: { A: 0, B: 0, C: 0, D: 0, E: 0, F: 0 }, total: 0 } });
    if (path.endsWith('/2026-12-18')) return route.fulfill({ json: heldToday });
    if (path.endsWith('/2026-12-17')) return route.fulfill({ json: completeYesterday });
    return route.fulfill({
      json: {
        entries: [heldToday, completeYesterday].map(({ posts, ...card }) => ({ ...card, postCount: posts.length })),
        nextCursor: null,
        schedule: { hourUtc: 9, enabled: true, model: 'gemini-3.5-flash-lite' },
      },
    });
  });

  await page.goto('/');
  await expect(page.locator('.forum-today-ribbon')).toBeVisible();
  await expect(page.locator('.forum-today-ribbon')).toContainText('18 December 2026');
  await expect(page.locator('.forum-post')).toHaveCount(9);
  await expect(page.locator('.forum-recent .forum-recent-status')).toHaveCount(1);
  await page.locator('.forum-today-ribbon a').click();
  await expect(page).toHaveURL(/\/debates\/2026-12-18$/);
  await expect(page.locator('.forum-post')).toHaveCount(1);
});

test('step-through mode highlights speaker and reply target around the table', async ({ page }) => {
  await labRoutes(page);
  await page.goto('/');
  const toggle = page.getByRole('button', { name: 'Step through' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.forum-stepper')).toBeVisible();
  await expect(page.locator('.forum-stepper-meta strong')).toHaveText('Turn 1 of 9');
  await expect(page.locator('.forum-stepper .is-speaker')).toHaveCount(1);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.locator('.forum-stepper-meta strong')).toHaveText('Turn 2 of 9');
  await expect(page.locator('.forum-stepper .is-target')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.forum-stepper-meta strong')).toHaveText('Turn 3 of 9');
  await page.getByRole('button', { name: 'Show all' }).click();
  await expect(page.locator('.forum-stepper')).toHaveCount(0);
});

test('living habitat reflects stored debate lines and walk companions with GET-only requests', async ({ page }) => {
  const { methods } = await labRoutes(page);
  await page.goto('/rooms?room=common');
  await expect(page.locator('.room-view__world.is-ready')).toBeVisible();
  await expect(page.locator('.forum-room-roster > div')).toHaveCount(6);
  await expect(page.locator('.forum-roster-quote').first()).toBeVisible();
  await expect(page.locator('.forum-roster-walk').first()).toContainText('Walking with');
  await expect(page.locator('.forum-room-voices')).toBeVisible();
  expect(methods.every(m => m === 'GET')).toBe(true);
});

test('multi-model Lab stratifies models, renders Plackett-Luce, Quadrant, Drift, Coin spectrum, and Human Jury comparison', async ({ page }) => {
  const { methods } = await labRoutes(page, { multiModel: true });

  // 1. Overview: lightweight teaser on /, multi-model switcher & comparison on /lab
  await page.goto('/lab');
  await expect(page.locator('.lab-finding')).toHaveCount(4);
  await expect(page.locator('.lab-model-switch')).toBeVisible();
  await expect(page.locator('.lab-model-switch button')).toHaveCount(2);
  await expect(page.locator('.lab-deep-card')).toHaveCount(4);
  await expect(page.locator('.lab-quadrant')).toBeVisible();
  await expect(page.locator('.lab-drift')).toBeVisible();
  await expect(page.locator('.lab-deep table')).toContainText('Qwen 3 30B');
  // Opt-in sound toggle defaults to off
  const soundBtn = page.locator('.lab-sound-toggle');
  await expect(soundBtn).toHaveAttribute('aria-pressed', 'false');
  await soundBtn.click();
  await expect(soundBtn).toHaveAttribute('aria-pressed', 'true');
  await soundBtn.click();
  await expect(soundBtn).toHaveAttribute('aria-pressed', 'false');

  // Switch model stratum without pooling
  await page.locator('.lab-model-switch button').nth(1).click();
  await expect(page.locator('.lab-model-switch button').nth(1)).toHaveAttribute('aria-pressed', 'true');

  // 2. Verdict: Plackett-Luce controlled model & ForestPlot
  await page.goto('/lab/verdict');
  await expect(page.getByRole('heading', { name: /Controlled ranking model/ })).toBeVisible();
  await expect(page.locator('.lab-forest')).toBeVisible();

  // 3. Coin: per-resident persona spectrum & chi-square
  await page.goto('/lab/coin');
  await expect(page.getByRole('heading', { name: 'By resident persona' })).toBeVisible();
  await expect(page.locator('.lab-rates li')).toHaveCount(6);

  // 4. Companions: asymmetries callout
  await page.goto('/lab/companions');
  await expect(page.getByRole('heading', { name: /Asymmetries/ })).toBeVisible();
  await expect(page.locator('.lab-asymmetry-list li')).not.toHaveCount(0);

  // 5. Mystery: difficulty badge & ECE
  await page.goto('/lab/mystery');
  await expect(page.locator('.lab-badge-diff')).toBeVisible();
  await expect(page.locator('.lab-stats')).toContainText('ECE');
  expect(methods.every(m => m === 'GET')).toBe(true);

  // 6. Human Readers vs AI Jury comparison on /
  await page.goto('/');
  const verdictSection = page.locator('#verdict');
  await verdictSection.getByRole('button', { name: 'Cato' }).click();
  await expect(verdictSection.locator('.lab-human-bar')).toBeVisible();
  await expect(verdictSection.locator('.lab-human-bar')).toContainText('1 anonymous vote');

  // 7. Zero horizontal overflow at mobile 390px and narrow 320px across upgraded views
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of ['/', '/lab', '/lab/verdict', '/lab/coin', '/lab/companions', '/lab/mystery', '/rooms']) {
      await page.goto(path);
      await expect(page.locator('main h1').first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} @ ${width}px`).toBe(true);
    }
  }
  expect(TODAY).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});
