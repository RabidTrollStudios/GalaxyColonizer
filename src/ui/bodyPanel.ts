import { habitability, KESTARI, VERDICT_LABEL } from '../sim/race';
import { isKnown, surveyed, surveyPace, surveyTarget } from '../sim/survey';
import { hops, type Body, type BodyKind } from '../sim/system';
import type { World } from '../sim/world';
import { COLONISTS, checkLaunch, checkSupply, manifest, modesFor, supplyFuel, terraformed, tripTicks, volunteers, type ColonyMode } from '../sim/colony';
import { GOODS, GOOD_INFO, type Good } from '../sim/catalog';
import { DAY_TICKS } from '../sim/traffic';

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
export function bodyPanelHtml(world: World, id: number | null, mode: ColonyMode | null = null): string {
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
  if (!b.home) html += colonyHtml(world, b, mode);
  return html + telescopeLine(world);
}

function telescopeLine(world: World): string {
  const pace = surveyPace(world);
  const target = surveyTarget(world);
  if (!target) return '<p class="scope">Every world in the system has been surveyed.</p>';
  if (!pace) return '<p class="scope">Build a <b>Survey telescope</b> (Space tab in the city) to study these worlds.</p>';
  return `<p class="scope" data-testid="survey-status">Surveying <b>${esc(target.name)}</b>: ${surveyed(world, target.id)}%</p>`;
}

const MODE_LABEL: Record<ColonyMode, string> = { habitat: 'Sealed habitat', terraform: 'Terraform', open: 'Settle in the open' };

function hours(ticks: number): string {
  const h = Math.ceil((ticks * 24) / DAY_TICKS);
  return h >= 48 ? `${Math.round(h / 24)} days` : `${h} hours`;
}

function goodsList(goods: Partial<Record<Good, number>>): string {
  return GOODS.filter((g) => goods[g])
    .map((g) => `${GOOD_INFO[g].label} ×${goods[g]}`)
    .join(', ');
}

/** The colony part of a world's panel: plan and launch one, or look after the one there. */
function colonyHtml(world: World, b: Body, mode: ColonyMode | null): string {
  const settlementIndex = world.settlements.findIndex((s) => s.body === b.id);
  const inbound = world.ships.filter((s) => s.to === b.id);
  let html = '<div class="colony">';
  for (const ship of inbound) {
    html += `<p class="note" data-testid="ship-note">${ship.kind === 'colony' ? `Colony ship with ${ship.colonists} colonists` : 'Supply ship'} arriving in ${hours(ship.arrive - world.tick)}.</p>`;
  }
  if (settlementIndex > 0) {
    const s = world.settlements[settlementIndex];
    const people = s.city.citizens.filter((c) => !c.gone).length;
    const c = s.colony!;
    html += `<h4>${esc(s.name)}</h4><p>${people} people · ${s.mood}% happy · ${c.mode === 'habitat' ? 'sealed habitat' : c.mode === 'terraform' ? `terraforming ${terraformed(s)}%` : 'open air'}</p>`;
    const days = (have: number, perDay: number) => (perDay ? Math.floor(have / perDay) : 99);
    const air = Math.ceil(people / 40);
    const food = Math.ceil(people / 4);
    html += `<p class="facts" data-testid="colony-stores">Life support ${s.stock.lifesupport}${s.city.sealed ? ` (${days(s.stock.lifesupport, air)} days)` : ''} · Rations ${s.stock.rations} (${days(s.stock.rations, food)} days)${c.mode === 'terraform' ? ` · Processors ${s.stock.atmoproc}` : ''}</p>`;
    html += `<button class="act" data-visit="${settlementIndex}" data-testid="visit-colony">Visit the colony</button>`;
    // Supply ship: a few goods worth sending, with amounts to edit.
    const fuel = supplyFuel(world, b);
    const suggested: [Good, number][] = [
      ['lifesupport', s.city.sealed ? 3 : 0],
      ['rations', 30],
      ['atmoproc', c.mode === 'terraform' ? 2 : 0],
      ['modules', 0],
      ['electronics', 0],
    ];
    html += `<h4>Send a supply ship</h4><div class="supply">`;
    for (const [g, n] of suggested) {
      html += `<label>${GOOD_INFO[g].label}<input type="number" min="0" step="1" value="${Math.min(n, world.stock[g])}" data-cargo="${g}" data-testid="cargo-${g}"><span class="dim">/ ${world.stock[g]}</span></label>`;
    }
    const check = checkSupply(world, settlementIndex, Object.fromEntries(suggested));
    html += `</div><button class="act" data-supply="${settlementIndex}" data-testid="supply-send">Send (${fuel} fuel, ${hours(tripTicks(world, b))})</button>`;
    if (!check.ok && check.reason.startsWith('Build')) html += `<p class="dim">${check.reason}</p>`;
    return html + '</div>';
  }
  if (inbound.some((s) => s.kind === 'colony')) return html + '</div>';
  const modes = modesFor(b);
  if (!modes.length) return html + '</div>';
  const pick = mode && modes.includes(mode) ? mode : modes[0];
  html += '<h4>Found a colony</h4><div class="modes">';
  for (const m of modes) html += `<button class="mode${m === pick ? ' on' : ''}" data-mode="${m}" data-testid="mode-${m}">${MODE_LABEL[m]}</button>`;
  html += '</div>';
  const need = manifest(world, b, pick);
  const check = checkLaunch(world, b.id, pick);
  html += '<table class="manifest">';
  for (const g of GOODS) {
    const n = need[g];
    if (!n) continue;
    const have = world.stock[g];
    html += `<tr class="${have >= n ? 'ok' : 'no'}"><td>${have >= n ? '✓' : '✗'}</td><th>${GOOD_INFO[g].label}</th><td>${have} / ${n}</td></tr>`;
  }
  const vol = volunteers(world).length;
  html += `<tr class="${vol >= COLONISTS ? 'ok' : 'no'}"><td>${vol >= COLONISTS ? '✓' : '✗'}</td><th>Volunteers</th><td>${Math.min(vol, COLONISTS)} / ${COLONISTS}</td></tr></table>`;
  html += `<p class="dim">${pick === 'habitat' ? 'Domes with their own air: quick to start, but life support must keep coming.' : pick === 'terraform' ? 'Processors slowly make the air breathable; until then the colony lives in domes.' : 'The Kestari can breathe here already.'} Trip: ${hours(tripTicks(world, b))}.</p>`;
  html += `<button class="act launch" data-launch="${b.id}" data-launch-mode="${pick}" data-testid="launch-btn"${check.ok ? '' : ' disabled'}>Launch colony ship</button>`;
  if (!check.ok) html += `<p class="why-not" data-testid="launch-why">${esc(check.reason)}${Object.keys(check.short).length ? `: still need ${goodsList(check.short)}` : ''}</p>`;
  return html + '</div>';
}
