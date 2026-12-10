// The zoom-jump rule, kept free of Three.js so it can be unit tested.
//
// Zooming in on the planet jumps to the city once the whole city is on screen
// with a margin around it and fills at least JUMP_FILL of the screen's shorter
// side. Leaving the city lands the planet camera at EXIT_FILL, a little smaller,
// so one more notch of zoom-in doesn't bounce straight back.

export const JUMP_FILL = 0.6;
export const EXIT_FILL = 0.5;
/** City view's widest framing: what the city fills at full zoom-out. */
export const CITY_FILL = 0.66;
/** The margin kept clear around the city, as a share of the shorter side. */
export const MARGIN = 0.06;

export interface Framing {
  /** Share of the screen the city spans in its larger dimension. */
  fill: number;
  /** True when every corner is in front of the camera and inside the margin. */
  fits: boolean;
}

/** `corners` are pixel positions; `behind` marks any corner behind the camera. */
export function frame(corners: ReadonlyArray<{ x: number; y: number }>, width: number, height: number, behind = false): Framing {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x);
    maxY = Math.max(maxY, c.y);
  }
  const fill = Math.max((maxX - minX) / width, (maxY - minY) / height);
  const m = MARGIN * Math.min(width, height);
  const fits = !behind && minX >= m && minY >= m && maxX <= width - m && maxY <= height - m;
  return { fill, fits };
}

export function shouldJumpIn(f: Framing): boolean {
  return f.fits && f.fill >= JUMP_FILL;
}
