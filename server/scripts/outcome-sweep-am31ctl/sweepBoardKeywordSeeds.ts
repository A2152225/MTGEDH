/**
 * Outcome sweep keyword seeds.
 * Origin parent: server/scripts/outcome-sweep/sweepBoard.ts
 * Cluster moved: counted sacrifice fodder, typed hand and graveyard cards,
 *   and remove-N counters that are not on the source permanent.
 * Public entry symbols: seedKeywordBoardNeeds, countersRemovedFromSource.
 */
import { NUMBER_WORD_PATTERN, parseNumberFromText, parseSacrificeCost, type SacrificeCostInfo } from '../../../shared/src/textUtils.js';

const P1 = 'p1';
const P2 = 'p2';

const COUNT_WORD = `${NUMBER_WORD_PATTERN}|\\d+`;
const ZONE_TYPE = 'creature|artifact|enchantment|land|instant|sorcery|planeswalker|legendary|nonland|noncreature';
const REMOVE_RE = new RegExp(
  String.raw`\bremove\s+(one or more|${COUNT_WORD}|x)\s+([^,;:.]+?)\s+counters?\s+from\s+([^,;:.]+)`,
  'gi',
);

const ZONE_TYPE_LINE: Record<string, string> = {
  creature: 'Creature — Bear',
  artifact: 'Artifact',
  enchantment: 'Enchantment',
  land: 'Land',
  instant: 'Instant',
  sorcery: 'Sorcery',
  planeswalker: 'Planeswalker — Sweep',
  legendary: 'Legendary Creature — Human',
  nonland: 'Creature — Bear',
  noncreature: 'Instant',
};

type RemoveHit = { key: string; amount: number; ref: string };

export function counterKey(phrase: string): string | null {
  const text = phrase.trim().toLowerCase();
  if (/\+1\/\+1|\+\s*1\s*\/\s*\+\s*1/.test(text)) return '+1/+1';
  if (/-1\/-1|-\s*1\s*\/\s*-\s*1/.test(text)) return '-1/-1';
  const first = text.split(/\s+/)[0];
  if (!first || first === 'or' || first === 'more') return null;
  return first;
}

function counterAmount(raw: string): number {
  if (raw === 'x' || raw === 'one or more') return 2;
  const n = parseNumberFromText(raw, 1);
  // "Remove a counter" still needs two: sunburst may already have put one on.
  return n <= 1 ? 2 : n;
}

function removeHits(text: string): RemoveHit[] {
  const hits: RemoveHit[] = [];
  for (const match of text.matchAll(REMOVE_RE)) {
    const key = counterKey(match[2] || '');
    if (!key) continue;
    hits.push({ key, amount: counterAmount(String(match[1] || '').toLowerCase()), ref: String(match[3] || '').trim().toLowerCase() });
  }
  return hits;
}

function refersToSource(ref: string, cardName?: string): boolean {
  if (/^(this|it|~)\b/.test(ref) || /\bthis (?:creature|artifact|permanent|enchantment|land|planeswalker)\b/.test(ref)) return true;
  const name = String(cardName || '').toLowerCase().split('//')[0].trim();
  if (!name) return false;
  if (ref === name || name.startsWith(`${ref},`) || name.startsWith(`${ref} `)) return true;
  const first = name.split(/[\s,]/)[0];
  return first.length > 2 && ref === first;
}

/** Counters "remove N from this / from <card name>" must already be on the source. */
export function countersRemovedFromSource(text: string, cardName?: string): Record<string, number> {
  const counters: Record<string, number> = {};
  for (const hit of removeHits(text)) {
    if (!refersToSource(hit.ref, cardName)) continue;
    counters[hit.key] = Math.max(counters[hit.key] || 0, hit.amount);
  }
  return counters;
}

function pushPermanent(state: any, id: string, name: string, typeLine: string, extra: Record<string, unknown> = {}, cardExtra: Record<string, unknown> = {}): void {
  if (!Array.isArray(state.battlefield)) return;
  if (state.battlefield.some((perm: any) => perm?.id === `perm_${id}`)) return;
  const colors = Array.isArray(cardExtra.colors) ? cardExtra.colors : ['G'];
  state.battlefield.push({
    id: `perm_${id}`,
    controller: P1,
    owner: P1,
    tapped: false,
    counters: {},
    summoningSickness: false,
    basePower: 2,
    baseToughness: 2,
    card: {
      id, name, type_line: typeLine, oracle_text: '', mana_cost: '{2}', cmc: 2,
      power: '2', toughness: '2', colors, zone: 'battlefield', ...cardExtra,
    },
    ...extra,
  });
}

function typeLineOf(perm: any): string {
  return String(perm?.card?.type_line || '').toLowerCase();
}

function sacrificeMatches(perm: any, info: SacrificeCostInfo): boolean {
  if (perm?.controller !== P1) return false;
  if (info.mustBeOther && String(perm.id) === 'perm_sweep_source') return false;
  const typeLine = typeLineOf(perm);
  const sub = String(info.creatureSubtype || '').toLowerCase();
  const kind = info.sacrificeType;
  if (kind === 'creature') {
    if (sub === 'token') return perm.isToken === true || perm.card?.isToken === true;
    if (!typeLine.includes('creature')) return false;
    return !sub || typeLine.includes(sub);
  }
  if (kind === 'artifact') return typeLine.includes('artifact') && (!sub || typeLine.includes(sub));
  if (kind === 'enchantment') return typeLine.includes('enchantment') && (!sub || typeLine.includes(sub));
  if (kind === 'land') return typeLine.includes('land') && (!sub || typeLine.includes(sub));
  if (kind === 'artifact_or_creature') return typeLine.includes('artifact') || typeLine.includes('creature');
  if (kind === 'nonland_permanent') return !typeLine.includes('land');
  if (kind === 'permanent') return true;
  return false;
}

function seedSacrificeClause(state: any, clause: string, index: number): void {
  const info = parseSacrificeCost(clause);
  if (!info.requiresSacrifice || !info.sacrificeType || info.sacrificeType === 'self') return;
  const need = Math.max(1, info.sacrificeCount || 1);
  const have = (state.battlefield || []).filter((perm: any) => sacrificeMatches(perm, info)).length;
  const sub = String(info.creatureSubtype || '').toLowerCase();
  const color = clause.match(/\b(white|blue|black|red|green|colorless)\s+creatures?\b/)?.[1];
  const colorCode: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  let shortfall = Math.max(0, need - have);
  if (color && info.sacrificeType === 'creature' && !(state.battlefield || []).some((perm: any) => {
    if (perm?.controller !== P1 || !typeLineOf(perm).includes('creature')) return false;
    if (color === 'colorless') return !Array.isArray(perm.card?.colors) || perm.card.colors.length === 0;
    return typeLineOf(perm).includes(color) || (perm.card?.colors || []).includes(colorCode[color]);
  })) shortfall = Math.max(shortfall, 1);

  for (let i = 0; i < shortfall; i += 1) {
    const id = `p1_bf_sac_${index}_${i}`;
    if (sub === 'token') {
      pushPermanent(state, id, 'Sweep Token', 'Token Creature — Soldier', { isToken: true }, { isToken: true, colors: ['W'] });
    } else if (info.sacrificeType === 'artifact' && sub) {
      const title = sub.charAt(0).toUpperCase() + sub.slice(1);
      pushPermanent(state, id, `Sweep ${title}`, `Artifact — ${title}`, { isToken: true }, { isToken: true, colors: [] });
    } else if (info.sacrificeType === 'artifact') {
      pushPermanent(state, id, 'Sweep Relic', 'Artifact', {}, { colors: [] });
    } else if (info.sacrificeType === 'enchantment') {
      pushPermanent(state, id, 'Sweep Omen', 'Enchantment', {}, { colors: ['W'] });
    } else if (info.sacrificeType === 'land') {
      pushPermanent(state, id, 'Sweep Mesa', 'Land', {}, { colors: [], oracle_text: '{T}: Add {C}.' });
    } else if (sub && sub !== 'token') {
      const title = sub.charAt(0).toUpperCase() + sub.slice(1);
      pushPermanent(state, id, `Sweep ${title}`, `Creature — ${title}`);
    } else if (color === 'colorless') {
      pushPermanent(state, id, 'Sweep Golem', 'Colorless Creature — Golem', {}, { colors: [] });
    } else if (color && colorCode[color]) {
      const title = color.charAt(0).toUpperCase() + color.slice(1);
      pushPermanent(state, id, `Sweep ${title}`, `${title} Creature — Knight`, {}, { colors: [colorCode[color]] });
    } else {
      pushPermanent(state, id, 'Sweep Fodder', 'Creature — Beast');
    }
  }
}

function zoneCards(state: any, pid: string, key: 'hand' | 'graveyard'): any[] | null {
  const zone = state.zones?.[pid];
  if (!zone || !Array.isArray(zone[key])) return null;
  return zone[key];
}

function cardMatchesZoneType(card: any, type: string): boolean {
  const typeLine = String(card?.type_line || '').toLowerCase();
  if (!type) return true;
  if (type === 'nonland') return !typeLine.includes('land');
  if (type === 'noncreature') return !typeLine.includes('creature');
  return typeLine.includes(type);
}

function seedZoneShortfall(state: any, pid: string, key: 'hand' | 'graveyard', type: string, need: number, tag: string): void {
  const pile = zoneCards(state, pid, key);
  if (!pile) return;
  const have = pile.filter((card) => cardMatchesZoneType(card, type)).length;
  const typeLine = ZONE_TYPE_LINE[type] || 'Instant';
  for (let i = 0; i < Math.max(0, need - have); i += 1) {
    const title = (type || 'card').charAt(0).toUpperCase() + (type || 'card').slice(1);
    pile.push({
      id: `${pid}_${key}_${tag}_${i}`,
      name: `Sweep ${title}`,
      type_line: typeLine,
      oracle_text: '',
      mana_cost: '{1}',
      cmc: 1,
      zone: key,
    });
  }
  const zone = state.zones[pid];
  zone[`${key}Count`] = pile.length;
}

function seedZoneKeywords(state: any, text: string): void {
  const exile = new RegExp(
    String.raw`\bexile\s+(${COUNT_WORD})\s+(?:(${ZONE_TYPE})\s+)?cards?\s+from\s+(your|their|an opponent's)\s+graveyard`,
    'gi',
  );
  for (const match of text.matchAll(exile)) {
    const pid = match[3] === 'your' ? P1 : P2;
    seedZoneShortfall(state, pid, 'graveyard', String(match[2] || ''), parseNumberFromText(match[1], 1), `exile_${match[2] || 'any'}`);
  }
  const discard = new RegExp(String.raw`\bdiscard\s+(${COUNT_WORD})\s+(?:(${ZONE_TYPE})\s+)?cards?\b`, 'gi');
  for (const match of text.matchAll(discard)) {
    seedZoneShortfall(state, P1, 'hand', String(match[2] || ''), parseNumberFromText(match[1], 1), `discard_${match[2] || 'any'}`);
  }
  const targeted = new RegExp(
    String.raw`\b(?:up to\s+)?(${COUNT_WORD})\s+target\s+(?:[a-z]+\s+){0,3}?(${ZONE_TYPE})\s+cards?\s+from\s+(your|their|an opponent's)\s+graveyard`,
    'gi',
  );
  for (const match of text.matchAll(targeted)) {
    const pid = match[3] === 'your' ? P1 : P2;
    seedZoneShortfall(state, pid, 'graveyard', match[2], parseNumberFromText(match[1], 1), `target_${match[2]}`);
  }
}

function seedOffSourceCounters(state: any, text: string, cardName?: string): void {
  for (const hit of removeHits(text)) {
    if (refersToSource(hit.ref, cardName)) continue;
    const creature = /\bcreatures?\b/.test(hit.ref);
    const artifact = /\bartifacts?\b/.test(hit.ref);
    const enchantment = /\benchantments?\b/.test(hit.ref);
    const existing = (state.battlefield || []).find((perm: any) => {
      if (perm?.controller !== P1 || String(perm.id) === 'perm_sweep_source') return false;
      const typeLine = typeLineOf(perm);
      if (creature) return typeLine.includes('creature');
      if (artifact) return typeLine.includes('artifact');
      if (enchantment) return typeLine.includes('enchantment');
      return true;
    });
    if (existing) {
      existing.counters = { ...(existing.counters || {}) };
      existing.counters[hit.key] = Math.max(Number(existing.counters[hit.key] || 0), hit.amount);
      continue;
    }
    const typeLine = creature ? 'Creature — Soldier' : enchantment ? 'Enchantment' : 'Artifact';
    const slug = hit.key === '+1/+1' ? 'p1p1' : hit.key === '-1/-1' ? 'm1m1' : hit.key.replace(/[^a-z0-9]+/gi, '');
    pushPermanent(state, `p1_bf_counter_${slug}`, 'Sweep Marked', typeLine, {
      counters: { [hit.key]: hit.amount },
    });
  }
}

/** Adds only the objects this card's sacrifice, discard, exile, and remove-counter words still lack. */
export function seedKeywordBoardNeeds(state: any, text: string, cardName?: string): void {
  const lower = String(text || '').toLowerCase();
  let index = 0;
  for (const match of lower.matchAll(/\bsacrifice\b[^.]{0,140}/g)) {
    seedSacrificeClause(state, match[0], index);
    index += 1;
  }
  seedZoneKeywords(state, lower);
  seedOffSourceCounters(state, lower, cardName);
}
