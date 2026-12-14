import { test, expect } from '@playwright/test';

test('same hit, alternate inks and interactive practice', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.goto('/?webgl');
  await expect(page.locator('#load')).toBeHidden({ timeout: 90000 });
  console.log(
    await page.locator('#ring').evaluate((el) => {
      const gl = (el as HTMLCanvasElement).getContext('webgl2')!;
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    }),
  );
  const scrub = async (seconds: number) => {
    await page.getByRole('slider').fill(String(seconds));
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  };
  const capture = async (name: string) => page.screenshot({ path: info.outputPath(name + '.png') });
  const burst = () =>
    page.locator('#art').evaluate((el) => {
      const canvas = el as HTMLCanvasElement;
      return canvas
        .getContext('2d')!
        .getImageData(0, 0, canvas.width, canvas.height)
        .data.some((v) => v !== 0);
    });
  await scrub(0.25);
  await capture('comic');
  await scrub(1.45);
  await expect.poll(burst).toBe(true);
  await capture('hit');
  await page.getByRole('button', { name: 'Current' }).click();
  await expect.poll(burst).toBe(false);
  await expect(page.getByRole('slider')).toHaveValue('1.45');
  await capture('current-hit');
  await scrub(0.25);
  await capture('current');
  await page.getByRole('button', { name: 'Comic' }).click();
  await page.getByRole('button', { name: 'Try punches' }).press('Space');
  await expect(page.getByRole('slider')).toBeHidden();
  await page.keyboard.press('q');
  await expect.poll(burst, { intervals: [30] }).toBe(true);
  await page.getByRole('button', { name: 'Back to clip' }).click();
  await expect(page.getByRole('slider')).toHaveValue('0.25');
  await page.setViewportSize({ width: 390, height: 844 });
  await scrub(9.1);
  await expect(page.getByRole('button', { name: 'Try punches' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Toggle half speed' })).toBeInViewport({ ratio: 1 });
  await capture('portrait');
  await page.getByRole('button', { name: 'Toggle half speed' }).click();
  await expect(page.locator('#speed')).toHaveText('0.5×');
  await page.getByRole('button', { name: 'Restart' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect
    .poll(() => page.getByRole('slider').evaluate((el) => (el as HTMLInputElement).valueAsNumber))
    .toBeLessThan(9);
  expect(errors).toEqual([]);
});

test('comic bout: counter, guard, pause, decision, rematch and return to clip', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const value = (id: string) => page.locator(id).evaluate((el) => (el as HTMLProgressElement).value);
  await page.goto('/?webgl&bout');
  await expect(button('Start bout')).toBeVisible({ timeout: 90000 });
  await expect(page.locator('#styles')).toBeHidden();
  await page.screenshot({ path: info.outputPath('ready.png') });
  await button('Start bout').click();
  await expect(page.locator('#clock')).toHaveText('0:29', { timeout: 15000 });
  await page.keyboard.press('q');
  await expect.poll(() => value('#energy')).toBeLessThan(100);
  await expect.poll(() => value('#blue')).toBeLessThan(100);
  await page.keyboard.down('g');
  await expect(page.locator('#guard')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => value('#red'), { timeout: 12000 }).toBeLessThan(100);
  await page.screenshot({ path: info.outputPath('guard.png') });
  await page.keyboard.up('g');
  const guard = page.locator('#guard');
  await expect(guard).toHaveAttribute('aria-pressed', 'false');
  await guard.evaluate((el: HTMLButtonElement) => el.click());
  await expect(guard).toHaveAttribute('aria-pressed', 'true');
  await guard.evaluate((el: HTMLButtonElement) => el.click());
  await expect(guard).toHaveAttribute('aria-pressed', 'false');
  await guard.focus();
  await page.keyboard.down('Space');
  await expect(guard).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Space');
  await expect(guard).toHaveAttribute('aria-pressed', 'false');
  await button('Pause').click();
  const time = await page.locator('#clock').textContent();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#guard')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#clock')).toHaveText(time!);
  await button('Resume bout').click();
  await page.locator('[data-punch=cross]').click();
  await page.screenshot({ path: info.outputPath('portrait-bout.png') });
  await page.locator('#guard').hover();
  await page.mouse.down();
  await expect(page.locator('#guard')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('Rematch')).toBeVisible({ timeout: 65000 });
  await page.mouse.up();
  await expect(page.locator('#detail')).toContainText(/decision|draw/);
  await page.screenshot({ path: info.outputPath('result.png') });
  await button('Rematch').click();
  await expect(page.locator('#clock')).toHaveText('0:30');
  for (const id of ['#blue', '#red', '#energy', '#fuel']) expect(await value(id)).toBe(100);
  await button('Back to clip').click();
  await expect(page.getByRole('slider')).toBeVisible();
  await button('Current').click();
  await button('Fight CPU').click();
  await expect(page.locator('#comic')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('Start bout')).toBeVisible();
  expect(errors).toEqual([]);
});
