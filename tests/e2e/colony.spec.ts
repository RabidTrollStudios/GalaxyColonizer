import { expect, test, type Page } from '@playwright/test';

type Gc = {
  view(): string;
  active(): number;
  select(id: number | null): void;
  issue(cmd: object): boolean;
  canBuild(kind: string, x: number, y: number): boolean;
  stock(): Record<string, number>;
  credits(): number;
  enterColony(i: number): void;
  world: {
    tick: number;
    credits: number;
    stock: Record<string, number>;
    survey: number[];
    ships: { arrive: number }[];
    settlements: { name: string; body: number }[];
    city: { version: number; buildings: { progress: number }[] };
    system: { home: number; bodies: { id: number; name: string; home: boolean; solid: boolean; parent: number; gravity: number }[] };
  };
};

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/${query}`);
  await page.waitForSelector('body[data-ready="1"]');
}

const gc = <T>(page: Page, fn: (g: Gc) => T) => page.evaluate(`(${fn.toString()})(window.galaxyColonizer)`) as Promise<T>;

/**
 * Test set-up through the page's hooks: a finished spaceport and shipyard,
 * every world surveyed, and the stores filled for a colony ship. (Playing all
 * of that out takes game days; the unit tests cover it.)
 */
async function readyForLaunch(page: Page): Promise<{ moon: number; name: string }> {
  return page.evaluate(() => {
    const g = (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer;
    const w = g.world;
    w.credits = 200000;
    const find = (k: string) => {
      for (let r = 0; r < 40; r++) for (let y = 27 - r; y <= 27 + r; y++) for (let x = 32 - r; x <= 32 + r; x++) if (g.canBuild(k, x, y)) return { x, y };
      throw new Error(`nowhere for ${k}`);
    };
    for (const kind of ['spaceport', 'shipyard']) {
      g.issue({ op: 'build', kind, ...find(kind) });
      w.city.buildings[w.city.buildings.length - 1].progress = 0;
      w.city.version++;
    }
    for (const b of w.system.bodies) w.survey[b.id] = 1e12;
    Object.assign(w.stock, { alloys: 60, electronics: 20, ftlcore: 1, fuel: 80, rations: 150, modules: 8, lifesupport: 12, atmoproc: 10 });
    const moon = w.system.bodies.find((b) => b.parent === w.system.home && b.solid) ?? w.system.bodies.find((b) => !b.home && b.solid)!;
    g.select(moon.id);
    return { moon: moon.id, name: moon.name };
  });
}

test('the spaceport sells goods for credits from the stores panel', async ({ page }) => {
  await open(page, '?seed=1&view=system&speed=0');
  await expect(page.getByTestId('sell-alloys')).toBeHidden();
  await readyForLaunch(page);
  const before = await gc(page, (g) => g.credits());
  await expect(page.getByTestId('sell-alloys')).toBeVisible();
  await page.getByTestId('sell-alloys').click();
  expect(await gc(page, (g) => g.stock().alloys)).toBe(50);
  expect(await gc(page, (g) => g.credits())).toBe(before + 10 * 45);
});

test('planning a colony: the manifest, then launch, then the ship on its way', async ({ page }) => {
  await open(page, '?seed=1&view=system&speed=0&tick=1000');
  const { name } = await readyForLaunch(page);
  const panel = page.getByTestId('body-panel');
  await expect(panel).toContainText(name);
  await expect(panel).toContainText('Found a colony');
  await expect(page.getByTestId('mode-habitat')).toBeVisible();
  await expect(page.getByTestId('launch-btn')).toBeEnabled();
  await page.getByTestId('launch-btn').click();
  await expect(page.getByTestId('toast')).toContainText(`Colony ship launched for ${name}`);
  await expect(page.getByTestId('ship-note')).toContainText('Colony ship with 40 colonists');
  expect(await gc(page, (g) => g.stock().ftlcore)).toBe(0);
});

test('launch is refused with the reason when something is missing', async ({ page }) => {
  await open(page, '?seed=1&view=system&speed=0&tick=1000');
  await readyForLaunch(page);
  await page.evaluate(() => {
    (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer.world.stock.ftlcore = 0;
  });
  // Nudge the panel to redraw.
  await page.getByTestId('mode-habitat').click();
  await expect(page.getByTestId('launch-btn')).toBeDisabled();
  await expect(page.getByTestId('launch-why')).toContainText('still need FTL cores ×1');
});

test('a founded colony is a city to visit, and Esc goes back up to it in the system', async ({ page }) => {
  await open(page, '?seed=1&view=system&speed=0&tick=1000');
  const { moon } = await readyForLaunch(page);
  await page.getByTestId('launch-btn').click();
  // Land it now rather than wait for the trip.
  await page.evaluate(() => {
    const g = (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer;
    g.world.ships[0].arrive = g.world.tick + 1;
    (g as unknown as { setSpeed(s: number): void }).setSpeed(1);
  });
  await expect(page.getByTestId('toast')).toContainText('Colony founded', { timeout: 20_000 });
  await page.evaluate(() => (window as unknown as { galaxyColonizer: { setSpeed(s: number): void } }).galaxyColonizer.setSpeed(0));
  await expect(page.getByTestId('visit-colony')).toBeVisible();
  await page.getByTestId('visit-colony').click();
  await expect(page.getByTestId('view-name')).toHaveText('City');
  expect(await gc(page, (g) => g.active())).toBe(1);
  await expect(page.getByTestId('crumb-city')).toContainText('Habitat');
  await expect(page.getByTestId('stock')).toContainText('Habitat');
  await expect(page.getByTestId('build-bar')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('view-name')).toHaveText('System');
  expect(await gc(page, (g) => g.active())).toBe(0);
  await expect(page.getByTestId('body-panel')).toContainText('40 people');
  await expect(page.locator(`[data-testid="body-${moon}"]`)).toHaveClass(/colony/);
});
