import { expect, test } from '@playwright/test';

test('comic navigation, honest unavailable modes and keyboard handoff without camera or 3D', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/?blockpartyui');
  await page.getByRole('button', { name: /Local versus/ }).click();
  await expect(page.getByText(/not part of this solo Block Party preview/)).toBeVisible();
  await page
    .getByRole('button', { name: /Main menu/ })
    .last()
    .click();
  await page.getByRole('button', { name: /Online/ }).click();
  await expect(page.getByText(/not part of this solo Block Party preview/)).toBeVisible();
  await page.getByRole('button', { name: /Fight Hush instead/ }).click();
  await expect(page.getByRole('article', { name: /Zip: Showboat/ })).toBeVisible();
  await expect(page.getByRole('article', { name: /Hush: Counterpuncher/ })).toBeVisible();
  await page.getByRole('button', { name: /Camera check/ }).click();
  await expect(page.getByRole('button', { name: /Ring the bell/ })).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('Camera is off');
  await page.getByRole('button', { name: /Use keyboard/ }).click();
  await page.getByRole('button', { name: /Ring the bell/ }).click();
  await expect(page.getByRole('heading', { name: 'Ready to rumble!' })).toBeVisible();
  await expect(page.getByText(/Keyboard ready/)).toBeVisible();
  await page.keyboard.press('a');
  await page.getByRole('button', { name: 'Main menu', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Play modes' })).toBeVisible();
  const resources = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name));
  expect(resources.filter((url) => /models\/fighters|crowd\.bin|pose_landmarker/.test(url))).toEqual([]);
  expect(errors).toEqual([]);
});

test('camera denial offers retry and working keyboard fallback', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Denied', 'NotAllowedError'));
  });
  await page.goto('/?blockpartyui');
  await page.getByRole('button', { name: /Fight now/ }).click();
  await page.getByRole('button', { name: /Camera check/ }).click();
  await page.getByRole('button', { name: /Enable camera/ }).click();
  await expect(page.getByRole('status')).toContainText('Camera blocked');
  await expect(page.getByRole('button', { name: /Ring the bell/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /Try camera again/ })).toBeEnabled();
  await page.getByRole('button', { name: /Use keyboard/ }).click();
  await page.getByRole('button', { name: /Ring the bell/ }).click();
  await expect(page.getByText(/Keyboard ready/)).toBeVisible();
});

test('pending camera permission is cleaned up when leaving setup', async ({ page }) => {
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const state = window as unknown as { finishCamera: () => Promise<void>; lateStream?: MediaStream };
    navigator.mediaDevices.getUserMedia = (constraints) =>
      new Promise((resolve, reject) => {
        state.finishCamera = async () => {
          try {
            state.lateStream = await original(constraints);
            resolve(state.lateStream);
          } catch (error) {
            reject(error);
          }
        };
      });
  });
  await page.goto('/?blockpartyui');
  await page.getByRole('button', { name: /Fight now/ }).click();
  await page.getByRole('button', { name: /Camera check/ }).click();
  await page.getByRole('button', { name: /Enable camera/ }).click();
  await expect(page.getByRole('status')).toContainText('Waiting for camera permission');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as unknown as { finishCamera: () => Promise<void> }).finishCamera());
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { lateStream?: MediaStream }).lateStream
          ?.getTracks()
          .every((t) => t.readyState === 'ended'),
      ),
    )
    .toBe(true);
  await expect(page.getByRole('navigation', { name: 'Play modes' })).toBeVisible();
  expect(page.workers()).toHaveLength(0);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`phone navigation stays reachable at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/?blockpartyui');
    await page.getByRole('button', { name: /Fight now/ }).click();
    await page.getByRole('button', { name: /Camera check/ }).click();
    await page.getByRole('button', { name: /Use keyboard/ }).click();
    await page.getByRole('button', { name: /Ring the bell/ }).click();
    await expect(page.getByRole('heading', { name: 'Ready to rumble!' })).toBeVisible();
    expect(
      await page
        .locator('.bp')
        .last()
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  });
}
