/**
 * Outcome sweep board seeds for mass removal whose filter matches nothing on the default board:
 * power/toughness thresholds, bare subtype plurals ("destroy all Goblins", "Djinns and Efreets"),
 * "<Subtype> your opponents control", Curses attached to you, creatures with a named counter, and
 * comparisons with a target creature's power. Parsed from oracle text only; seeds go in before the
 * action's snapshot and are recorded as `filtered_seeded:` notes.
 */
import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';
import { SWEEP_P1, SWEEP_P2 } from './sweepBoard.js';

type SeedTable = { game: any };

const withoutReminders = (text: unknown) => String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ').replace(/\u2019/g, "'");
const typeLine = (perm: any) => String(perm?.card?.type_line || '');
const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

const NON_SUBTYPES = new Set(['creature', 'creatures', 'permanent', 'permanents', 'artifact', 'artifacts', 'enchantment', 'enchantments',
  'land', 'lands', 'token', 'tokens', 'other', 'nonland', 'nonartifact', 'nonblack', 'white', 'blue', 'black', 'red', 'green', 'colorless',
  'multicolored', 'tapped', 'untapped', 'attacking', 'blocking', 'card', 'cards', 'them', 'those']);

function subtypeOf(word: string): string | undefined {
  const lower = word.toLowerCase();
  if (NON_SUBTYPES.has(lower)) return undefined;
  const candidates = [lower];
  if (lower.endsWith('ves')) candidates.push(lower.slice(0, -3) + 'f');
  if (lower.endsWith('es')) candidates.push(lower.slice(0, -2));
  if (lower.endsWith('s')) candidates.push(lower.slice(0, -1));
  for (const candidate of candidates) {
    const normalized = normalizeCreatureTypeWord(candidate);
    if (normalized) return title(normalized);
  }
  return undefined;
}

let counter = 0;
function addCreature(state: any, owner: string, kind: string, data: Record<string, unknown>): any {
  if (!Array.isArray(state.battlefield)) state.battlefield = [];
  let id: string;
  do {
    counter += 1;
    id = ['sweep', 'seed', 'filtered', kind, owner, String(counter)].join('_');
  } while (state.battlefield.some((perm: any) => String(perm?.id) === 'perm_' + id || String(perm?.card?.id) === id));
  const power = Number.parseInt(String(data.power ?? ''), 10);
  const toughness = Number.parseInt(String(data.toughness ?? ''), 10);
  const perm: any = {
    id: 'perm_' + id, controller: owner, owner, tapped: false, counters: {}, summoningSickness: false,
    ...(Number.isFinite(power) ? { basePower: power } : {}),
    ...(Number.isFinite(toughness) ? { baseToughness: toughness } : {}),
    card: { id, oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], ...data, zone: 'battlefield' },
  };
  state.battlefield.push(perm);
  return perm;
}

const stat = (perm: any, key: 'power' | 'toughness') => {
  const base = perm?.['base' + title(key)];
  const value = Number.parseInt(String(perm?.[key] ?? base ?? perm?.card?.[key] ?? ''), 10);
  return Number.isFinite(value) ? value : NaN;
};
const isCreature = (perm: any) => /\bCreature\b/.test(typeLine(perm));
const subtypes = (perm: any) => (typeLine(perm).split(/\s*[\u2014]\s*|\s+-\s+/)[1] || '').toLowerCase().split(/\s+/).filter(Boolean);

export type RelativePowerNeed = 'lower' | 'higher';

/** "power greater than target creature's power" wants a low-power target; "less than" wants a high-power one. */
export function relativePowerTargetNeed(text: string): RelativePowerNeed | undefined {
  const clean = withoutReminders(text).toLowerCase();
  if (!/\b(?:destroy|exile) (?:all|each)\b/.test(clean)) return undefined;
  if (/\b(?:power|toughness) greater than (?:the |that |target creature's |its )?(?:target )?creature's (?:power|toughness)\b|\bgreater than that creature's (?:power|toughness)\b/.test(clean)) return 'lower';
  if (/\b(?:power|toughness) less than (?:the |that |target creature's |its )?(?:target )?creature's (?:power|toughness)\b|\bless than that creature's (?:power|toughness)\b/.test(clean)) return 'higher';
  return undefined;
}

/** Returns notes describing what was seeded for this phase's text. */
export function seedFilteredMassRemoval(table: SeedTable, text: string, actor: string = SWEEP_P1): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  const opponent = actor === SWEEP_P2 ? SWEEP_P1 : SWEEP_P2;
  const clean = withoutReminders(text);
  const notes: string[] = [];
  const verb = '(?:destroy|exile)s?';

  // Power / toughness thresholds: "destroy all creatures with power 4 or greater".
  for (const match of clean.matchAll(new RegExp('\\b' + verb + ' (?:all|each) (?:other )?creatures? (?:[a-z]+ )*?with (power|toughness) (\\d+) or (greater|less)\\b', 'gi'))) {
    const key = match[1].toLowerCase() as 'power' | 'toughness';
    const n = Number(match[2]);
    const greater = match[3].toLowerCase() === 'greater';
    const matches = (perm: any) => isCreature(perm) && (greater ? stat(perm, key) >= n : stat(perm, key) <= n);
    if (board.some(matches)) continue;
    const value = greater ? n : Math.max(0, n);
    addCreature(state, opponent, key, { name: 'Sweep ' + title(key) + ' ' + value, type_line: 'Creature \u2014 Ox', power: String(key === 'power' ? value : 2), toughness: String(key === 'toughness' ? value : Math.max(value, 2)) });
    notes.push('filtered_seeded:' + key + '_' + n + '_or_' + match[3].toLowerCase());
  }

  // Relative comparisons need some creature on the other side of the target's power.
  const relative = relativePowerTargetNeed(clean);
  if (relative === 'lower' && !board.some((perm) => isCreature(perm) && stat(perm, 'power') >= 4)) {
    addCreature(state, opponent, 'relative', { name: 'Sweep Power 5', type_line: 'Creature \u2014 Ox', power: '5', toughness: '5' });
    notes.push('filtered_seeded:power_5_for_relative_power');
  }

  // Bare subtype lists: "destroy all Goblins", "destroy all Djinns and Efreets", "exile all Zombies".
  for (const match of clean.matchAll(new RegExp('\\b' + verb + ' (?:all|each) ([A-Z][a-z]+(?:(?:,? and |, | or )[A-Z][a-z]+)*)\\b(?! (?:creature|permanent|card)s?\\b)', 'gi'))) {
    const words = match[1].split(/,? and |, | or /);
    const subs = words.map(subtypeOf);
    if (subs.some((sub) => !sub)) continue;
    const tail = clean.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 40).toLowerCase();
    const owner = /^ (?:your opponents control|an opponent controls)/.test(tail) ? opponent : undefined;
    for (const sub of subs as string[]) {
      if (sub === 'Curse') continue;
      const has = (perm: any) => subtypes(perm).includes(sub.toLowerCase()) && (!owner || String(perm.controller) === owner);
      if (board.some(has)) continue;
      addCreature(state, owner ?? opponent, 'subtype', { name: 'Sweep ' + sub, type_line: 'Creature \u2014 ' + sub, power: '2', toughness: '2' });
      notes.push('filtered_seeded:' + sub);
    }
  }

  // "destroy all Curses attached to you": a Curse enchanting the actor.
  if (new RegExp('\\b' + verb + ' all curses attached to you\\b', 'i').test(clean)) {
    const cursed = board.some((perm) => subtypes(perm).includes('curse') && String(perm.attachedTo ?? '') === actor);
    if (!cursed) {
      const curse = addCreature(state, opponent, 'curse', { name: 'Sweep Curse', type_line: 'Enchantment \u2014 Aura Curse', oracle_text: 'Enchant player' });
      curse.attachedTo = actor;
      curse.attachedToPlayerId = actor;
      curse.enchantedPlayerId = actor;
      notes.push('filtered_seeded:curse_attached_to_' + actor);
    }
  }

  // "destroy each creature your opponents control with a prey counter on it".
  for (const match of clean.matchAll(new RegExp('\\b' + verb + ' (?:all|each) (other )?creatures? (you control |your opponents control |an opponent controls )?with (?:a|an|one or more) ([a-z0-9+/\\-]+) counters? on (?:it|them)\\b', 'gi'))) {
    const kind = match[3].toLowerCase();
    const owner = /opponent/.test(match[2] || '') ? opponent : /you control/.test(match[2] || '') ? actor : undefined;
    const has = (perm: any) => isCreature(perm) && Number(perm?.counters?.[kind] || 0) > 0 && (!owner || String(perm.controller) === owner);
    if (board.some(has)) continue;
    const perm = addCreature(state, owner ?? opponent, 'counter', { name: 'Sweep ' + title(kind) + ' Bearer', type_line: 'Creature \u2014 Bear', power: '2', toughness: '2' });
    perm.counters = { [kind]: 1 };
    notes.push('filtered_seeded:' + kind + '_counter');
  }
  return [...new Set(notes)];
}

/** Friendly attach / re-attach abilities: "attach this Equipment to target creature you control", Equip. */
export function needsSecondFriendlyCreature(text: string): boolean {
  const clean = withoutReminders(text).toLowerCase();
  if (/\battach (?:this|it|~)(?: [a-z]+)? to target [^.]*(?:creature|permanent)[^.]* you control\b/.test(clean)) return true;
  if (/(?:^|[\n\u2022.]\s*)equip\b/.test(clean)) return true;
  if (/\battach (?:this|it|~)(?: [a-z]+)? to target creature other than (?:the )?enchanted creature\b/.test(clean)) return true;
  return false;
}

/** Makes sure the actor controls at least two creatures so a re-attach can move the attachment. */
export function seedFriendlyAttachTarget(table: SeedTable, text: string, actor: string = SWEEP_P1, source?: any): string | undefined {
  const state = table.game?.state;
  if (!state || !needsSecondFriendlyCreature(text)) return undefined;
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  const friendly = board.filter((perm) => perm && String(perm.controller) === actor && isCreature(perm) && perm !== source);
  if (friendly.length >= 2) return undefined;
  for (let i = friendly.length; i < 2; i++) addCreature(state, actor, 'attach', { name: 'Sweep Ally', type_line: 'Creature \u2014 Soldier', power: '2', toughness: '2' });
  return 'attach_seeded:friendly_creature';
}
