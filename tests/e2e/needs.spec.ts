import { expect, test, type Page } from '@playwright/test';

type Gc = {
  mood(): number;
  tileOnScreen(x: number, y: number): { x: number; y: number };
  world: { city: { buildings: { kind: string; x: number; y: number; residents: number; progress: number; gone: boolean }[] } };
};

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/${query}`);
  await page.waitForSelector('body[data-ready="1"]');
}

test('the HUD shows the city’s happiness', async ({ page }) => {
  await open(page, '?seed=1&speed=0');
  await expect(page.getByTestId('mood')).toHaveText(/^\d+%$/);
  const shown = Number((await page.getByTestId('mood').textContent())!.replace('%', ''));
  const mood = await page.evaluate(() => (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer.mood());
  expect(shown).toBe(mood);
  // The overlay switch belongs to the city view.
  await expect(page.getByTestId('overlay-happiness')).toBeHidden();
});

test('H toggles the happiness overlay, and the button follows', async ({ page }) => {
  await open(page, '?seed=1&view=city&speed=0');
  const button = page.getByTestId('overlay-happiness');
  await expect(button).toHaveText('Show');
  await page.keyboard.press('h');
  await expect(button).toHaveText('Hide');
  await expect(page.locator('body')).toHaveAttribute('data-overlay', 'happiness');
  await button.click();
  await expect(button).toHaveText('Show');
  await expect(page.locator('body')).toHaveAttribute('data-overlay', '');
});

test('hovering a home reports how happy it is and what it lacks', async ({ page }) => {
  await open(page, '?seed=1&view=city&tick=1500&speed=0');
  const box = (await page.getByTestId('canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -100);
  // An apartment block that is on screen.
  const at = await page.evaluate(() => {
    const g = (window as unknown as { galaxyColonizer: Gc }).galaxyColonizer;
    for (const b of g.world.city.buildings) {
      if (b.kind !== 'apartments' || b.gone || b.progress) continue;
      const s = g.tileOnScreen(b.x + 0.5, b.y + 0.5);
      if (s.x > 80 && s.x < innerWidth - 300 && s.y > 120 && s.y < innerHeight - 260) return s;
    }
    return null;
  });
  expect(at).not.toBeNull();
  const tip = page.getByTestId('tooltip');
  for (let dy = 0; dy <= 24 && !(await tip.isVisible()); dy += 6) {
    await page.mouse.move(at!.x, at!.y - dy);
    await page.waitForTimeout(60);
  }
  await expect(tip).toContainText('Apartments');
  await expect(tip).toContainText(/\d+% happy/);
});
