import { expect, test, type Page } from '@playwright/test';

type Gc = {
  view(): string;
  credits(): number;
  canBuild(kind: string, x: number, y: number): boolean;
  tileOnScreen(x: number, y: number): { x: number; y: number };
  world: {
    log: { op: string; kind?: string }[];
    city: { centre: number; ground: number[]; owner: number[]; buildings: { kind: string; x: number; y: number; gone: boolean; progress: number }[] };
  };
};

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/${query}`);
  await page.waitForSelector('body[data-ready="1"]');
}

/** Zooms the city camera in on the middle of the screen. */
async function zoomIn(page: Page, notches: number): Promise<void> {
  const box = (await page.getByTestId('canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < notches; i++) await page.mouse.wheel(0, -100);
  await page.waitForTimeout(100);
}

/** A spot near the screen's middle where `kind` fits, with its screen position. */
async function spotFor(page: Page, kind: string): Promise<{ x: number; y: number; sx: number; sy: number }> {
  return page.evaluate((kind) => {
    const gc = (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer;
    const w = innerWidth;
    const h = innerHeight;
    let best: { x: number; y: number; sx: number; sy: number; d: number } | null = null;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        if (!gc.canBuild(kind, x, y)) continue;
        const s = gc.tileOnScreen(x, y);
        if (s.x < 60 || s.y < 80 || s.x > w - 60 || s.y > h - 220) continue;
        const d = Math.hypot(s.x - w / 2, s.y - h / 2);
        if (!best || d < best.d) best = { x, y, sx: s.x, sy: s.y, d };
      }
    }
    if (!best) throw new Error(`no spot for ${kind}`);
    return best;
  }, kind);
}

const gc = <T>(page: Page, fn: (g: Gc) => T) => page.evaluate(`(${fn.toString()})(window.galaxyColonizer)`) as Promise<T>;

test('the build bar shows only in the city', async ({ page }) => {
  await open(page, '?seed=1&speed=0');
  await expect(page.getByTestId('build-bar')).toBeHidden();
  await open(page, '?seed=1&view=city&speed=0');
  await expect(page.getByTestId('build-bar')).toBeVisible();
  await expect(page.getByTestId('tool-apartments')).toContainText('3,000 cr');
  await expect(page.getByTestId('tool-hall')).toHaveCount(0);
  await expect(page.getByTestId('credits')).toHaveText('25,000');
});

test('placing a building: pick it, click near a road, pay, and watch it rise', async ({ page }) => {
  await open(page, '?seed=1&view=city&tick=1100&speed=0');
  await zoomIn(page, 5);
  await page.getByTestId('cat-housing').click();
  await page.getByTestId('tool-apartments').click();
  await expect(page.getByTestId('tool-apartments')).toHaveClass(/on/);
  const spot = await spotFor(page, 'apartments');
  await page.mouse.move(spot.sx + 4, spot.sy + 4);
  await expect(page.getByTestId('tooltip')).toHaveText('Apartments · 3,000 cr');
  const before = await gc(page, (g) => g.credits());
  await page.mouse.click(spot.sx + 4, spot.sy + 4);
  await expect(page.getByTestId('credits')).toHaveText((before - 3000).toLocaleString('en-US'));
  const last = await gc(page, (g) => g.world.city.buildings[g.world.city.buildings.length - 1]);
  expect(last.kind).toBe('apartments');
  expect(last.progress).toBeGreaterThan(0);
  // Time runs: the site finishes.
  await page.getByTestId('speed-4').click();
  await expect.poll(() => gc(page, (g) => g.world.city.buildings[g.world.city.buildings.length - 1].progress), { timeout: 30_000 }).toBe(0);
});

test('drawing a road by dragging, then Esc drops the tool but stays in the city', async ({ page }) => {
  await open(page, '?seed=1&view=city&tick=1100&speed=0');
  await zoomIn(page, 5);
  // Find a road tile with open grass running three tiles south of it, on screen.
  const run = await page.evaluate(() => {
    const g = (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer;
    const c = g.world.city;
    const open = (x: number, y: number) => x >= 0 && y >= 0 && x < 64 && y < 64 && c.ground[y * 64 + x] === 0 && c.owner[y * 64 + x] < 0;
    for (let i = 0; i < 4096; i++) {
      if (c.ground[i] !== 3) continue;
      const x = i % 64;
      const y = Math.floor(i / 64);
      if (!open(x, y + 1) || !open(x, y + 2) || !open(x, y + 3)) continue;
      const a = g.tileOnScreen(x, y);
      const b = g.tileOnScreen(x, y + 3);
      if (a.x > 60 && a.x < innerWidth - 60 && a.y > 80 && b.y < innerHeight - 220 && b.y > 80) return { x, y, a, b };
    }
    return null;
  });
  expect(run).not.toBeNull();
  await page.keyboard.press('r');
  await expect(page.getByTestId('tool-road')).toHaveClass(/on/);
  await page.mouse.move(run!.a.x, run!.a.y);
  await page.mouse.down();
  await page.mouse.move(run!.b.x, run!.b.y, { steps: 6 });
  await expect(page.getByTestId('tooltip')).toContainText('Road · 3 tiles');
  const before = await gc(page, (g) => g.credits());
  await page.mouse.up();
  await expect(page.getByTestId('credits')).toHaveText((before - 45).toLocaleString('en-US'));
  const ground = await gc(page, (g) => g.world.city.ground);
  expect(ground[(run!.y + 3) * 64 + run!.x]).toBe(3);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tool-road')).not.toHaveClass(/on/);
  await expect(page.getByTestId('view-name')).toHaveText('City');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('view-name')).toHaveText('Orbit');
});

test('the bulldozer demolishes a house, and refuses City Hall', async ({ page }) => {
  await open(page, '?seed=1&view=city&tick=1100&speed=0');
  await zoomIn(page, 5);
  const targets = await page.evaluate(() => {
    const g = (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer;
    const on = (x: number, y: number) => {
      const s = g.tileOnScreen(x + 0.0, y + 0.0);
      return s.x > 60 && s.x < innerWidth - 60 && s.y > 80 && s.y < innerHeight - 220 ? s : null;
    };
    const bs = g.world.city.buildings;
    const house = bs.map((b, id) => ({ b, id })).find(({ b }) => b.kind === 'house' && on(b.x, b.y));
    const hall = bs.find((b) => b.kind === 'hall')!;
    return { house: house && { id: house.id, ...on(house.b.x, house.b.y)! }, hall: g.tileOnScreen(hall.x, hall.y) };
  });
  expect(targets.house).toBeTruthy();
  await page.keyboard.press('b');
  await page.mouse.move(targets.house!.x, targets.house!.y);
  await expect(page.getByTestId('tooltip')).toHaveText('Demolish House');
  await page.mouse.click(targets.house!.x, targets.house!.y);
  const gone = await page.evaluate((id) => (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer.world.city.buildings[id].gone, targets.house!.id);
  expect(gone).toBe(true);
  await page.mouse.move(targets.hall.x, targets.hall.y);
  await expect(page.getByTestId('tooltip')).toHaveText("City Hall can't be demolished");
});
