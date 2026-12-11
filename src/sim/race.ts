import type { Body } from './system';

// A humanoid race and what it needs to live in the open. Each player will roll
// their own race later; for now there is one, the Kestari, who breathe oxygen.

export interface Race {
  name: string;
  /** The gas they breathe, and the partial pressure of it they need (mbar). */
  breathes: 'o2';
  breath: [number, number];
  /** Total air pressure (mbar), temperature (C) and gravity (thousandths of a g). */
  pressure: [number, number];
  temp: [number, number];
  gravity: [number, number];
}

export const KESTARI: Race = {
  name: 'Kestari',
  breathes: 'o2',
  breath: [160, 350],
  pressure: [700, 1600],
  temp: [0, 35],
  gravity: [700, 1300],
};

export type Verdict = 'habitable' | 'terraform' | 'habitat' | 'none';

export interface Check {
  label: string;
  ok: boolean;
  /** What the world has, and what the race needs, in words. */
  has: string;
  needs: string;
}

export interface Habitability {
  verdict: Verdict;
  /** One line on why. */
  summary: string;
  checks: Check[];
  /**
   * Terraforming effort: atmosphere processors it takes to make the world
   * breathable and mild (0 when already habitable; meaningless for habitats).
   */
  processors: number;
}

/** How far a value is outside a range (0 inside it). */
function gap(v: number, [lo, hi]: [number, number]): number {
  return v < lo ? lo - v : v > hi ? v - hi : 0;
}

/** Beyond this many degrees outside the range, no amount of terraforming will do. */
const TEMP_LIMIT = 140;

export function habitability(b: Body, race: Race = KESTARI): Habitability {
  if (!b.solid) {
    return {
      verdict: 'none',
      summary: 'A gas giant: there is no surface to land on. Its moons may do.',
      checks: [{ label: 'Surface', ok: false, has: 'none', needs: 'solid ground' }],
      processors: 0,
    };
  }
  const breath = Math.floor((b.pressure * b.o2) / 100);
  const checks: Check[] = [
    { label: 'Gravity', ok: gap(b.gravity, race.gravity) === 0, has: `${(b.gravity / 1000).toFixed(2)} g`, needs: `${race.gravity[0] / 1000}-${race.gravity[1] / 1000} g` },
    { label: 'Temperature', ok: gap(b.temp, race.temp) === 0, has: `${b.temp} °C`, needs: `${race.temp[0]} to ${race.temp[1]} °C` },
    { label: 'Air pressure', ok: gap(b.pressure, race.pressure) === 0, has: `${b.pressure} mbar`, needs: `${race.pressure[0]}-${race.pressure[1]} mbar` },
    { label: 'Oxygen', ok: gap(breath, race.breath) === 0, has: `${breath} mbar`, needs: `${race.breath[0]}-${race.breath[1]} mbar` },
  ];
  if (checks.every((c) => c.ok)) {
    return { verdict: 'habitable', summary: `${race.name} can live in the open here.`, checks, processors: 0 };
  }
  const tempGap = gap(b.temp, race.temp);
  if (gap(b.gravity, race.gravity) > 0) {
    return {
      verdict: 'habitat',
      summary: `Gravity can't be changed: ${race.name} would need sealed habitats here.`,
      checks,
      processors: 0,
    };
  }
  if (tempGap > TEMP_LIMIT) {
    return { verdict: 'habitat', summary: 'Too extreme to terraform: sealed habitats only.', checks, processors: 0 };
  }
  // Effort: warming or cooling, thickening or thinning the air, and making oxygen.
  const processors =
    Math.ceil(tempGap / 10) + Math.ceil(gap(b.pressure, race.pressure) / 200) + Math.ceil(gap(breath, race.breath) / 40);
  return {
    verdict: 'terraform',
    summary: `Could be terraformed for ${race.name}: about ${processors} atmosphere processors. Or settle at once in sealed habitats.`,
    checks,
    processors,
  };
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  habitable: 'Habitable',
  terraform: 'Terraformable',
  habitat: 'Habitats only',
  none: 'Not landable',
};
