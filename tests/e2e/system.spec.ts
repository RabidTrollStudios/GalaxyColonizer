import { expect, test, type Page } from '@playwright/test';

type Gc = {
  view(): string;
  systemFill(): number;
  select(id: number | null): void;
  known(id: number): boolean;
  world: { system: { home: number; star: { name: string }; bodies: { id: number; name: string; home: boolean; solid: boolean }[] }; log: { op: string }[] };
};

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/${query}`);
  await page.waitForSelector('body[data-ready="1"]');
}

const gc = <T>(page: Page, fn: (g: Gc) => T) => page.evaluate(`(${fn.toString()})(window.galaxyColonizer)`) as Promise<T>;

test('the system view shows the star, every world, and home as habitable', async ({ page }) => {
  await open(page, '?seed=1&view=system&speed=0');
  await expect(page.getByTestId('view-name')).toHaveText('System');
  const sys = await gc(page, (g) => ({ star: g.world.system.star.name, n: g.world.system.bodies.length, home: g.world.system.home }));
  await expect(page.getByTestId('crumb-system')).toHaveText(sys.star);
  await expect(page.locator('#body-labels .body-label')).toHaveCount(sys.n);
  // It opens on home.
  await expect(page.getByTestId('body-panel')).toContainText('Home');
  await expect(page.getByTestId('verdict')).toHaveText('Habitable');
  await expect(page.getByTestId('build-bar')).toBeHidden();
});

test('zooming into home goes down to the planet, and out of the planet comes back up', async ({ page }) => {
  await open(page, '?seed=1&view=system&speed=0');
  const box = (await page.getByTestId('canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 20 && (await gc(page, (g) => g.view())) === 'system'; i++) {
    expect(await gc(page, (g) => g.systemFill())).toBeLessThan(0.6);
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(30);
  }
  expect(await gc(page, (g) => g.view())).toBe('planet');
  for (let i = 0; i < 20 && (await gc(page, (g) => g.view())) === 'planet'; i++) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(30);
  }
  expect(await gc(page, (g) => g.view())).toBe('system');
  // It lands below the jump framing: one notch in stays put.
  expect(await gc(page, (g) => g.systemFill())).toBeLessThan(0.55);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(100);
  expect(await gc(page, (g) => g.view())).toBe('system');
});

test('the breadcrumbs move between all three levels', async ({ page }) => {
  await open(page, '?seed=2&view=city&speed=0');
  await page.getByTestId('crumb-system').click();
  await expect(page.getByTestId('view-name')).toHaveText('System');
  await page.getByTestId('crumb-planet').click();
  await expect(page.getByTestId('view-name')).toHaveText('Orbit');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('view-name')).toHaveText('System');
});

test('an unsurveyed world can be put first in line for the telescopes', async ({ page }) => {
  await open(page, '?seed=1&view=system&speed=0');
  const giant = await gc(page, (g) => g.world.system.bodies.find((b) => !b.solid)!.id);
  await page.evaluate((id) => (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer.select(id), giant);
  await expect(page.getByTestId('body-panel')).toContainText('Not surveyed yet');
  await expect(page.getByTestId('body-panel')).toContainText('Build a Survey telescope');
  await page.getByTestId('survey-btn').click();
  await expect(page.getByTestId('body-panel')).toContainText('Next to be surveyed');
  expect(await gc(page, (g) => g.world.log.map((e) => e.op))).toEqual(['survey']);
});

test('clicking a world’s label looks at it', async ({ page }) => {
  await open(page, '?seed=1&view=system&speed=0');
  await page.evaluate(() => (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer.select(null));
  const home = await gc(page, (g) => g.world.system.home);
  await page.getByTestId(`body-${home}`).click();
  await expect(page.getByTestId('verdict')).toHaveText('Habitable');
});
