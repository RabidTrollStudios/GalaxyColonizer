import { expect, test, type Page } from '@playwright/test';

type Gc = {
  stock(): Record<string, number>;
  issue(cmd: object): boolean;
  setSpeed(s: number): void;
  canBuild(kind: string, x: number, y: number): boolean;
  tileOnScreen(x: number, y: number): { x: number; y: number };
  world: { city: { deposit: number[]; ground: number[]; owner: number[] } };
};

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/${query}`);
  await page.waitForSelector('body[data-ready="1"]');
}

const gc = <T>(page: Page, fn: (g: Gc) => T) => page.evaluate(`(${fn.toString()})(window.galaxyColonizer)`) as Promise<T>;

test('the stores panel lists every good, empty at the start', async ({ page }) => {
  await open(page, '?seed=1&speed=0');
  const panel = page.getByTestId('stock');
  await expect(panel).toBeVisible();
  for (const g of ['ore', 'water', 'crops', 'rare', 'alloys', 'fuel', 'rations', 'electronics', 'modules', 'lifesupport', 'atmoproc', 'ftlcore']) {
    await expect(page.getByTestId(`stock-${g}`)).toContainText('0');
  }
});

test('category tabs show one shelf of buildings at a time', async ({ page }) => {
  await open(page, '?seed=1&view=city&speed=0');
  await expect(page.getByTestId('tool-house')).toBeVisible();
  await expect(page.getByTestId('tool-mine')).toBeHidden();
  await page.getByTestId('cat-extraction').click();
  await expect(page.getByTestId('tool-mine')).toBeVisible();
  await expect(page.getByTestId('tool-house')).toBeHidden();
  await page.getByTestId('cat-advanced').click();
  await expect(page.getByTestId('tool-ftlworks')).toContainText('25,000 cr');
  // Road and Bulldoze stay put.
  await expect(page.getByTestId('tool-road')).toBeVisible();
});

test('a mine only goes on ore, and its ore reaches the stores by truck', async ({ page }) => {
  await open(page, '?seed=1&view=city&speed=0');
  // Find ore beside a road we can lay, using the same commands as the player.
  const placed = await page.evaluate(() => {
    const g = (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer;
    const c = g.world.city;
    for (let y = 1; y < 62; y++) {
      for (let x = 1; x < 62; x++) {
        if (c.deposit[y * 64 + x] !== 1) continue;
        // Try a straight road from the nearest road in this column or row.
        for (let ry = y - 1; ry >= 0; ry--) {
          if (c.ground[ry * 64 + x] === 3) {
            if (g.issue({ op: 'road', x0: x, y0: ry, x1: x, y1: y - 1 })) {
              for (const [bx, by] of [[x, y], [x - 1, y]]) if (g.issue({ op: 'build', kind: 'mine', x: bx, y: by })) return true;
            }
            break;
          }
          if (c.owner[ry * 64 + x] >= 0 || c.ground[ry * 64 + x] === 1) break;
        }
      }
    }
    return false;
  });
  expect(placed).toBe(true);
  await page.evaluate(() => (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer.setSpeed(4));
  await expect.poll(() => gc(page, (g) => g.stock().ore), { timeout: 120_000, intervals: [1000] }).toBeGreaterThan(0);
  await expect(page.getByTestId('stock-ore')).not.toContainText(/^Ore0/);
});
