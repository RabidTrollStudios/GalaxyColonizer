import { describe, expect, it } from 'vitest';
import { EXIT_FILL, JUMP_FILL, MARGIN, frame, shouldJumpIn } from '../../src/ui/framing';

const W = 1000;
const H = 800;
const box = (cx: number, cy: number, size: number) => [
  { x: cx - size / 2, y: cy - size / 2 },
  { x: cx + size / 2, y: cy - size / 2 },
  { x: cx - size / 2, y: cy + size / 2 },
  { x: cx + size / 2, y: cy + size / 2 },
];

describe('zoom jump rule', () => {
  it('does not jump while the city is still small', () => {
    expect(shouldJumpIn(frame(box(500, 400, 0.4 * H), W, H))).toBe(false);
  });

  it('jumps once the whole city fills the screen with space around it', () => {
    const f = frame(box(500, 400, 0.65 * H), W, H);
    expect(f.fits).toBe(true);
    expect(shouldJumpIn(f)).toBe(true);
  });

  it('does not jump when part of the city is off screen', () => {
    const f = frame(box(150, 400, 0.65 * H), W, H);
    expect(f.fits).toBe(false);
    expect(shouldJumpIn(f)).toBe(false);
  });

  it('does not jump when the city crowds the margin', () => {
    const size = H * (1 - MARGIN);
    expect(shouldJumpIn(frame(box(500, 400, size), W, H))).toBe(false);
  });

  it('never jumps for a city behind the camera', () => {
    expect(shouldJumpIn(frame(box(500, 400, 0.65 * H), W, H, true))).toBe(false);
  });

  it('leaves the city below the jump fill, even after one more notch of zoom', () => {
    expect(EXIT_FILL).toBeLessThan(JUMP_FILL);
    expect(EXIT_FILL * 1.15).toBeLessThan(JUMP_FILL);
  });

  it('can always land a notch inside the jump window', () => {
    // A notch zooms 15%; the first fill at or past JUMP_FILL is at most 15%
    // larger, and must still fit inside the margin.
    expect(JUMP_FILL * 1.15).toBeLessThan(1 - 2 * MARGIN);
  });
});
