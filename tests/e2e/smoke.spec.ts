import { expect, test, type Page } from '@playwright/test';

/** Minimal view of the debug handle `main.ts` exposes on `window`. */
interface ArenaWindow {
  couchArena: {
    world: { paused: boolean };
    mode?: {
      player?: { stats: { thrown: number; blocked: number } };
      cpu?: { stats: { thrown: number } };
      ai?: { stepX: number };
    };
  };
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

test('menu → single-player fight with synthetic keyboard input', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = trackErrors(page);
  await page.goto('/?webgl&input=synthetic&quality=low&maxfps=4');
  await expect(page.getByTestId('menu-fight')).toBeVisible({ timeout: 90_000 });
  const difficulty = page.getByRole('combobox', { name: 'Difficulty' });
  await expect(difficulty).toHaveValue('contender');
  await expect(difficulty.locator('option')).toHaveText([/^Easy/, /^Normal/, /^Hard/, /^Legend/]);
  const pauseWorld = (paused: boolean) =>
    page.evaluate((value) => {
      (window as unknown as ArenaWindow).couchArena.world.paused = value;
    }, paused);
  await pauseWorld(true);
  await page.getByTestId('menu-fight').click();
  const tape = page.getByRole('region', { name: 'Tale of the tape' });
  await expect(tape).toContainText('Iron Ivan');
  await pauseWorld(false);
  await expect(tape).toBeHidden({ timeout: 60_000 });
  await expect(page.locator('.hud .time')).not.toHaveText('1:30', { timeout: 60_000 });
  const models = await page.evaluate(() =>
    performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname),
  );
  for (const fighter of ['BoxerA', 'BoxerB']) {
    const root = `/models/fighters/${fighter}/`;
    expect(models).toContain(`${root}fighter.gltf`);
    expect(models).toContain(`${root}fighter.bin`);
    expect(models.some((model) => model.startsWith(`${root}textures/low/`))).toBe(true);
    expect(models.some((model) => model.startsWith(`${root}textures/high/`))).toBe(false);
  }
  const thrown = () =>
    page.evaluate(() => (window as unknown as ArenaWindow).couchArena.mode?.player?.stats.thrown ?? 0);
  const keys = ['a', 's', 'q', 'x', 'ArrowLeft', 'w', 'z'];
  for (let i = 0; i < 40 && (await thrown()) === 0; i++) {
    await page.keyboard.press(keys[i % keys.length]!);
    await page.waitForTimeout(600);
  }
  expect(await thrown()).toBeGreaterThan(0);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const mode = (window as unknown as ArenaWindow).couchArena.mode;
          return Boolean(mode?.cpu?.stats.thrown && mode.ai?.stepX && mode.player?.stats.blocked);
        }),
      { timeout: 55_000 },
    )
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('menu-fight')).toBeVisible();
  expect(errors).toEqual([]);
});

test('fake camera: MediaPipe detects the boxer in the recorded clip', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = trackErrors(page);
  await page.goto('/?webgl&quality=low&maxfps=4');
  await expect(page.getByTestId('menu-camera-setup')).toBeVisible({ timeout: 90_000 });
  await page.getByTestId('menu-camera-setup').click();
  await expect(page.getByText(/Upper body visible|Show head, shoulders/)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText(/Upper body visible/)).toBeVisible({ timeout: 90_000 });
  const capture = await page.locator('#cam').evaluateHandle((video: HTMLVideoElement) => {
    return (video.srcObject as MediaStream).getVideoTracks()[0]!;
  });
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByTestId('menu-fight')).toBeVisible();
  expect(await capture.evaluate((track) => track.readyState)).toBe('ended');
  expect(await page.locator('#cam').evaluate((video: HTMLVideoElement) => video.srcObject)).toBeNull();
  expect(page.workers()).toHaveLength(0);
  expect(errors).toEqual([]);
});
