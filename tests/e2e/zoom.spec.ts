import { expect, test, type Page } from '@playwright/test';

type Api = {
  view(): string;
  tick(): number;
  framing(): { fill: number; fits: boolean };
  flyToCity(): void;
  snapToCity(): void;
  setSpeed(s: number): void;
  hoverCity(fill: number): void;
};

async function api<T>(page: Page, fn: (gc: Api) => T): Promise<T> {
  return page.evaluate(`(${fn.toString()})(window.galaxyColonizer)`) as Promise<T>;
}

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(`/${query}`);
  await page.waitForSelector('body[data-ready="1"]');
}

test('opens in orbit with the home world and city named', async ({ page }) => {
  await open(page, '?seed=1&speed=0');
  await expect(page.getByTestId('view-name')).toHaveText('Orbit');
  await expect(page.getByTestId('crumb-planet')).not.toBeEmpty();
  await expect(page.getByTestId('city-marker')).toBeVisible();
  await expect(page.getByTestId('clock')).toHaveText('Day 1 · 06:30');
});

test('clicking the city marker flies down and jumps into the city', async ({ page }) => {
  await open(page, '?seed=1&speed=0');
  await page.getByTestId('city-marker').click();
  await expect.poll(() => api(page, (gc) => gc.view()), { timeout: 15000 }).toBe('city');
  await expect(page.getByTestId('view-name')).toHaveText('City');
  await expect(page.getByTestId('crumb-city')).toBeVisible();
});

test('zooming in by hand jumps only once the whole city is framed', async ({ page }) => {
  await open(page, '?seed=1&speed=0');
  await page.evaluate(() => (window as unknown as { galaxyColonizer: { hoverCity(f: number): void } }).galaxyColonizer.hoverCity(0.2));
  const box = (await page.getByTestId('canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  let lastOrbitFill = 0;
  for (let i = 0; i < 30 && (await api(page, (gc) => gc.view())) === 'planet'; i++) {
    lastOrbitFill = (await api(page, (gc) => gc.framing())).fill;
    expect(lastOrbitFill).toBeLessThan(0.6);
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(30);
  }
  expect(await api(page, (gc) => gc.view())).toBe('city');
  // It went down on the first notch that reached the jump fill, not before or later.
  expect(lastOrbitFill * 1.15).toBeGreaterThanOrEqual(0.6 - 1e-6);
});

test('zooming all the way out of the city returns to orbit, without bouncing back', async ({ page }) => {
  await open(page, '?seed=1&view=city&speed=0');
  await expect(page.getByTestId('view-name')).toHaveText('City');
  const canvas = page.getByTestId('canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // Zoom in a little, then all the way out.
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -100);
  for (let i = 0; i < 12 && (await api(page, (gc) => gc.view())) === 'city'; i++) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(40);
  }
  await expect.poll(() => api(page, (gc) => gc.view())).toBe('planet');
  const f = await api(page, (gc) => gc.framing());
  expect(f.fits).toBe(true);
  expect(f.fill).toBeLessThan(0.6);
  // One notch in stays in orbit; a second goes back down.
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(100);
  expect(await api(page, (gc) => gc.view())).toBe('planet');
  await page.mouse.wheel(0, -100);
  await expect.poll(() => api(page, (gc) => gc.view())).toBe('city');
});

test('Escape and the planet crumb both return to orbit', async ({ page }) => {
  await open(page, '?seed=2&view=city&speed=0');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('view-name')).toHaveText('Orbit');
  await page.getByTestId('crumb-city').click();
  await expect.poll(() => api(page, (gc) => gc.view()), { timeout: 15000 }).toBe('city');
  await page.getByTestId('crumb-planet').click();
  await expect(page.getByTestId('view-name')).toHaveText('Orbit');
});

test('time runs and pauses', async ({ page }) => {
  await open(page, '?seed=1&speed=4');
  const t0 = await api(page, (gc) => gc.tick());
  await expect.poll(() => api(page, (gc) => gc.tick())).toBeGreaterThan(t0 + 20);
  await page.getByTestId('speed-0').click();
  const t1 = await api(page, (gc) => gc.tick());
  await page.waitForTimeout(400);
  expect(await api(page, (gc) => gc.tick())).toBe(t1);
});

test('hovering a building names it', async ({ page }) => {
  await open(page, '?seed=1&view=city&tick=1200&speed=0');
  const canvas = page.getByTestId('canvas');
  const box = (await canvas.boundingBox())!;
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -100);
  }
  // Sweep a few points round the middle until one lands on a building.
  const tip = page.getByTestId('tooltip');
  for (let i = 0; i < 25 && !(await tip.isVisible()); i++) {
    await page.mouse.move(box.x + box.width / 2 + ((i % 5) - 2) * 40, box.y + box.height / 2 + (Math.floor(i / 5) - 2) * 40);
    await page.waitForTimeout(50);
  }
  await expect(tip).toBeVisible();
  await expect(page.getByTestId('tooltip')).toContainText('floor');
});

test.describe('screenshots', () => {
  const moments = [
    ['orbit-dawn', '?seed=1&speed=0'],
    ['city-morning-rush', '?seed=1&view=city&tick=850&speed=0'],
    ['city-night', '?seed=1&view=city&tick=2300&speed=0'],
    ['system', '?seed=1&view=system&speed=0'],
  ] as const;
  for (const [name, query] of moments) {
    test(name, async ({ page }) => {
      await open(page, query);
      await page.waitForTimeout(500);
      await expect(page).toHaveScreenshot(`${name}.png`);
    });
  }
});
