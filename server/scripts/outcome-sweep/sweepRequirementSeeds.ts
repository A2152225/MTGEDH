/**
 * Outcome sweep seeds for requirements the default board never meets, parsed from oracle text:
 *  - single-target power / toughness filters ("target creature with toughness 4 or greater");
 *  - "target tapped creature" (taps an opponent's creature);
 *  - graveyard targets with a qualifier ("target legendary creature card from your graveyard",
 *    "target noncreature artifact card with mana value 1 or less from your graveyard");
 *  - Threshold (seven or more cards in your graveyard);
 *  - "Activate only if you control a creature with power N or greater";
 *  - "Cast this spell only if you've cast another spell this turn" (records one earlier spell).
 * Seeds go in before the action snapshot and are recorded as `requirement_seeded:` notes.
 */
import { SWEEP_P1, SWEEP_P2 } from './sweepBoard.js';

type SeedTable = { game: any };

const clean = (text: unknown) => String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ').replace(/\u2019/g, "'");
const typeLine = (obj: any) => String(obj?.card?.type_line ?? obj?.type_line ?? '');
const stat = (perm: any, key: 'power' | 'toughness') => {
  const value = Number.parseInt(String(perm?.['base' + key[0].toUpperCase() + key.slice(1)] ?? perm?.card?.[key] ?? ''), 10);
  return Number.isFinite(value) ? value : NaN;
};
const isCreature = (perm: any) => /\bCreature\b/.test(typeLine(perm));

let counter = 0;
function nextId(kind: string): string {
  counter += 1;
  return `sweep_req_${kind}_${counter}`;
}

function addPermanent(state: any, owner: string, kind: string, card: Record<string, unknown>, extra: Record<string, unknown> = {}): any {
  if (!Array.isArray(state.battlefield)) state.battlefield = [];
  const id = nextId(kind);
  const power = Number.parseInt(String(card.power ?? ''), 10);
  const toughness = Number.parseInt(String(card.toughness ?? ''), 10);
  const perm: any = {
    id: 'perm_' + id, controller: owner, owner, tapped: false, counters: {}, summoningSickness: false,
    ...(Number.isFinite(power) ? { basePower: power } : {}),
    ...(Number.isFinite(toughness) ? { baseToughness: toughness } : {}),
    card: { id, oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], ...card, zone: 'battlefield' },
    ...extra,
  };
  state.battlefield.push(perm);
  return perm;
}

function graveyard(state: any, pid: string): any[] {
  const zones = state.zones?.[pid];
  if (!zones) return [];
  if (!Array.isArray(zones.graveyard)) zones.graveyard = [];
  return zones.graveyard;
}

function addGraveyardCard(state: any, pid: string, kind: string, card: Record<string, unknown>): void {
  const pile = graveyard(state, pid);
  pile.push({ id: nextId(kind), oracle_text: '', colors: [], ...card, zone: 'graveyard' });
  if (state.zones?.[pid]) state.zones[pid].graveyardCount = pile.length;
}

function meets(value: number, n: number, cmp: string): boolean {
  if (!Number.isFinite(value)) return false;
  if (cmp === 'greater') return value >= n;
  if (cmp === 'less') return value <= n;
  return value === n;
}

export function seedRequirementBoardForText(table: SeedTable, text: string, actor: string = SWEEP_P1, source?: any): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const body = clean(text);
  const lower = body.toLowerCase();
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  const opponent = actor === SWEEP_P2 ? SWEEP_P1 : SWEEP_P2;
  const notes: string[] = [];

  // Single-target power / toughness filters.
  for (const match of lower.matchAll(/\btarget (?:[a-z]+ )*creature (?:[a-z]+ )*with (power|toughness) (\d+) or (greater|less)\b/g)) {
    const key = match[1] as 'power' | 'toughness';
    const n = Number(match[2]);
    const cmp = match[3];
    if (board.some((perm) => isCreature(perm) && meets(stat(perm, key), n, cmp))) continue;
    const value = cmp === 'less' ? Math.max(0, n) : n;
    addPermanent(state, opponent, key, {
      name: 'Sweep ' + key + ' ' + value, type_line: 'Creature \u2014 Ox',
      power: String(key === 'power' ? value : Math.max(2, cmp === 'less' ? 0 : 2)), toughness: String(key === 'toughness' ? value : Math.max(2, value)),
    });
    notes.push(`requirement_seeded:${key}_${n}_or_${cmp}`);
  }

  // "target tapped creature": tap an opponent creature that is not the source.
  if (/\btarget (?:[a-z]+ )*tapped (?:[a-z]+ )*creature\b/.test(lower)
    && !board.some((perm) => isCreature(perm) && perm.tapped && perm !== source)) {
    const victim = board.find((perm) => isCreature(perm) && perm !== source && String(perm.controller) === opponent && !perm.tapped)
      || board.find((perm) => isCreature(perm) && perm !== source && !perm.tapped);
    if (victim) {
      victim.tapped = true;
      notes.push('requirement_seeded:tapped_creature');
    }
  }

  // Graveyard targets with a qualifier the fixture cards lack.
  const gy = lower.match(/\btarget ((?:[a-z]+ ){0,3}?)(creature|artifact|enchantment|planeswalker|instant|sorcery|land)? ?cards? (?:with mana value (\d+) or (less|greater) )?from (your|a|an opponent's) graveyard/);
  if (gy) {
    const words = (gy[1] || '').trim().split(/\s+/).filter(Boolean);
    const type = gy[2];
    const mv = gy[3] !== undefined ? Number(gy[3]) : undefined;
    const owner = gy[5] === 'your' ? actor : opponent;
    const legendary = words.includes('legendary');
    const noncreature = words.includes('noncreature');
    if (legendary || noncreature || mv !== undefined) {
      const pile = graveyard(state, owner);
      const typeWord = type ? type[0].toUpperCase() + type.slice(1) : 'Creature';
      const ok = pile.some((card) => {
        const line = typeLine(card);
        if (type && !new RegExp('\b' + typeWord + '\b').test(line)) return false;
        if (noncreature && /\bCreature\b/.test(line)) return false;
        if (legendary && !/\bLegendary\b/.test(line)) return false;
        if (mv !== undefined) {
          const cmc = Number(card?.cmc ?? 0);
          if (gy[4] === 'less' ? cmc > mv : cmc < mv) return false;
        }
        return true;
      });
      if (!ok) {
        const cmc = mv === undefined ? 2 : gy[4] === 'less' ? Math.min(mv, 1) : mv;
        addGraveyardCard(state, owner, 'gy', {
          name: 'Sweep ' + (legendary ? 'Legendary ' : '') + typeWord, mana_cost: `{${cmc}}`, cmc,
          type_line: (legendary ? 'Legendary ' : '') + typeWord + (typeWord === 'Creature' ? ' \u2014 Bear' : ''),
          ...(typeWord === 'Creature' ? { power: '2', toughness: '2' } : {}),
        });
        notes.push('requirement_seeded:graveyard_' + [legendary ? 'legendary' : '', noncreature ? 'noncreature' : '', type || 'card', mv !== undefined ? 'mv_' + mv : ''].filter(Boolean).join('_'));
      }
    }
  }

  // Threshold: seven or more cards in your graveyard.
  if (/\bthreshold\b/.test(lower) || /\bseven or more cards in your graveyard\b/.test(lower)) {
    const pile = graveyard(state, actor);
    let added = 0;
    while (pile.length < 7) {
      addGraveyardCard(state, actor, 'threshold', { name: 'Sweep Graveyard Card', type_line: 'Creature \u2014 Bear', mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2' });
      added += 1;
    }
    if (added) notes.push('requirement_seeded:threshold_' + pile.length);
  }

  // "Activate only if you control a creature with power N or greater."
  const control = lower.match(/\bif you control a creature with (power|toughness) (\d+) or greater\b/);
  if (control) {
    const key = control[1] as 'power' | 'toughness';
    const n = Number(control[2]);
    if (!board.some((perm) => isCreature(perm) && String(perm.controller) === actor && stat(perm, key) >= n)) {
      addPermanent(state, actor, 'control', { name: 'Sweep Big ' + key, type_line: 'Creature \u2014 Ox', power: String(key === 'power' ? n : 2), toughness: String(key === 'toughness' ? n : Math.max(2, n)) });
      notes.push(`requirement_seeded:control_${key}_${n}`);
    }
  }

  // "Cast this spell only if you've cast another spell this turn."
  if (/\bif you've cast another (?:[a-z]+ )?spell this turn\b/.test(lower)) {
    if (!Array.isArray(state.spellsCastThisTurn)) state.spellsCastThisTurn = [];
    if (!state.spellsCastThisTurn.some((entry: any) => String(entry?.casterId || entry?.controller || '') === actor)) {
      state.spellsCastThisTurn.push({ casterId: actor, controller: actor, cardId: 'sweep_req_prior_spell', name: 'Sweep Prior Spell', typeLine: 'Instant', type_line: 'Instant' });
      notes.push('requirement_seeded:prior_spell_this_turn');
    }
  }
  return notes;
}
