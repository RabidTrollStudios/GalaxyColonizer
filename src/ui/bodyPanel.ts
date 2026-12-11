import { habitability, KESTARI, VERDICT_LABEL } from '../sim/race';
import { isKnown, surveyed, surveyPace, surveyTarget } from '../sim/survey';
import { hops, type Body, type BodyKind } from '../sim/system';
import type { World } from '../sim/world';

// The panel for the world selected in the system view: where it is, what it is
// like (once surveyed), and whether the Kestari could live there.

export const KIND_NAME: Record<BodyKind, string> = {
  rocky: 'Rocky world',
  desert: 'Desert world',
  ocean: 'Ocean world',
  ice: 'Ice world',
  lava: 'Lava world',
  gas: 'Gas giant',
  icegiant: 'Ice giant',
};

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

/** Where a body sits, in words. */
export function placeOf(world: World, b: Body): string {
  const sys = world.system;
  if (b.parent >= 0) return `Moon of ${sys.bodies[b.parent].name}`;
  const au = (b.orbit / 1000).toFixed(2);
  return `The ${ORDINALS[b.slot] ?? `${b.slot + 1}th`} planet from ${sys.star.name}, ${au} AU`;
}

/** The panel's HTML for a body, or for the star (null). */
export function bodyPanelHtml(world: World, id: number | null): string {
  const sys = world.system;
  if (id === null || id < 0) {
    const planets = sys.bodies.filter((b) => b.parent < 0).length;
    const moons = sys.bodies.length - planets;
    return `<h3>${esc(sys.star.name)}</h3><p class="sub">${sys.star.spectral}-type star · ${(sys.star.luminosity / 1000).toFixed(2)}× the light of a sun like ours</p>
      <p>${planets} planets and ${moons} moons. Click a world to see it.</p>${telescopeLine(world)}`;
  }
  const b = sys.bodies[id];
  const known = isKnown(world, id);
  let html = `<h3>${esc(b.name)}${b.home ? ' <span class="tag">Home</span>' : ''}</h3>
    <p class="sub">${KIND_NAME[b.kind]} · ${esc(placeOf(world, b))}</p>`;
  if (!known) {
    const pct = surveyed(world, id);
    html += `<p>Not surveyed yet${pct ? ` (${pct}% done)` : ''}. Telescopes will tell us its gravity, air and temperature.</p>`;
    const target = surveyTarget(world);
    const next = target?.id === id;
    html += next
      ? `<p class="note">${surveyPace(world) ? 'Being surveyed now.' : 'Next to be surveyed.'}</p>`
      : `<button data-testid="survey-btn" class="act" data-survey="${id}">Survey this next</button>`;
    return html + telescopeLine(world);
  }
  const h = habitability(b, KESTARI);
  html += `<p class="verdict v-${h.verdict}" data-testid="verdict">${VERDICT_LABEL[h.verdict]}</p><p class="why">${esc(h.summary)}</p>`;
  html += '<table>';
  for (const c of h.checks) html += `<tr class="${c.ok ? 'ok' : 'no'}"><td>${c.ok ? '✓' : '✗'}</td><th>${c.label}</th><td>${c.has}</td><td class="dim">${c.needs}</td></tr>`;
  html += '</table>';
  if (b.solid) {
    const air = b.pressure ? `${b.co2}% CO₂, ${b.n2}% N₂${b.o2 ? `, ${b.o2}% O₂` : ''}` : 'none';
    html += `<p class="facts">Air: ${air}<br>Water: ${b.water ? `${b.water}% of the surface${b.temp < 0 ? ', frozen' : ''}` : 'none'}<br>Ore ${'●'.repeat(b.ore)}${'○'.repeat(3 - b.ore)} · Rare elements ${'●'.repeat(b.rare)}${'○'.repeat(3 - b.rare)}</p>`;
  }
  if (!b.home) html += `<p class="dim">${hops(sys, b) === 0 ? 'Right next door.' : `${hops(sys, b)} orbit${hops(sys, b) > 1 ? 's' : ''} from home.`}</p>`;
  return html + telescopeLine(world);
}

function telescopeLine(world: World): string {
  const pace = surveyPace(world);
  const target = surveyTarget(world);
  if (!target) return '<p class="scope">Every world in the system has been surveyed.</p>';
  if (!pace) return '<p class="scope">Build a <b>Survey telescope</b> (Space tab in the city) to study these worlds.</p>';
  return `<p class="scope" data-testid="survey-status">Surveying <b>${esc(target.name)}</b>: ${surveyed(world, target.id)}%</p>`;
}
