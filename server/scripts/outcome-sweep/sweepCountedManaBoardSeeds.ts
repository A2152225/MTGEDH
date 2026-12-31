/**
 * Outcome sweep seeds for mana counted per battlefield permanent:
 * "Add {R} for each Goblin on the battlefield.", "{2}, {T}: Add {B} for each Swamp you control."
 * Seeds one matching permanent before the snapshot. The mana signal uses the same parser and counts those
 * additions only when the board held a matching permanent before the action.
 */
import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID } from './sweepBoard.js';

type SeedTable = { game: any };
type Scope = 'you' | 'any' | 'opponents';

export type CountedMana = {
  clause: string;
  label: string;
  scope: Scope;
  other: boolean;
  main: string[];
  subtype?: string;
  subtypeKind?: 'land' | 'artifact' | 'enchantment' | 'creature' | 'planeswalker' | 'battle';
  basic: boolean;
  snow: boolean;
  tapped?: boolean;
  color?: string;
};

const CARD_TYPES = new Set(['artifact', 'battle', 'creature', 'enchantment', 'land', 'permanent', 'planeswalker']);
const LANDS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Desert', 'Gate', 'Locus', 'Cave', 'Lair', 'Sphere', 'Town', 'Planet', 'Mine', 'Power-Plant', 'Tower'];
const ARTIFACTS = ['Vehicle', 'Equipment', 'Spacecraft', 'Food', 'Treasure', 'Clue', 'Blood', 'Gold', 'Map', 'Junk', 'Powerstone'];
const ENCHANTMENTS = ['Aura', 'Saga', 'Class', 'Curse', 'Room', 'Shrine'];
const PLANESWALKERS = ['Jace', 'Chandra', 'Liliana', 'Nissa', 'Garruk', 'Ajani', 'Tezzeret', 'Sorin', 'Tamiyo', 'Elspeth', 'Gideon', 'Karn', 'Kaya', 'Vraska'];
const BASICS: Record<string, string> = { plains: 'Plains', island: 'Island', swamp: 'Swamp', mountain: 'Mountain', forest: 'Forest' };
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

const title = (word: string) => word.split(' ').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
const find = (list: string[], word: string) => list.find((entry) => entry.toLowerCase() === word);

function subtypeOf(word: string): Pick<CountedMana, 'subtype' | 'subtypeKind'> | undefined {
  const land = find(LANDS, word);
  if (land) return { subtype: land, subtypeKind: 'land' };
  const artifact = find(ARTIFACTS, word);
  if (artifact) return { subtype: artifact, subtypeKind: 'artifact' };
  const enchantment = find(ENCHANTMENTS, word);
  if (enchantment) return { subtype: enchantment, subtypeKind: 'enchantment' };
  const creature = normalizeCreatureTypeWord(word);
  if (creature) return { subtype: title(creature), subtypeKind: 'creature' };
  const walker = find(PLANESWALKERS, word);
  if (walker) return { subtype: walker, subtypeKind: 'planeswalker' };
  return undefined;
}

const MANA = '(?:(?:\\{[wubrgc]})+(?:\\s+or\\s+(?:\\{[wubrgc]})+)?|(?:one|two|three) mana(?: of any (?:one )?color| of any type| of the chosen color| of that color)?)';
const COUNTED_RE = new RegExp(
  '\\badd\\s+' + MANA + "\\s+for (?:each|every)\\s+([a-z][a-z '-]*?)\\s+(you control|on the battlefield|your opponents control|an opponent controls)(?=\\s*(?:[.,;]|$))",
  'gi',
);

function parseSubject(raw: string): Omit<CountedMana, 'clause' | 'scope'> | undefined {
  const words = raw.trim().toLowerCase().split(/\s+/);
  const parsed: Omit<CountedMana, 'clause' | 'scope'> = { label: raw.trim(), other: false, main: [], basic: false, snow: false };
  while (words.length > 1) {
    const word = words[0];
    if (word === 'other' || word === 'another') parsed.other = true;
    else if (word === 'basic') parsed.basic = true;
    else if (word === 'snow') parsed.snow = true;
    else if (word === 'tapped' || word === 'untapped') parsed.tapped = word === 'tapped';
    else if (Object.prototype.hasOwnProperty.call(COLORS, word)) parsed.color = COLORS[word];
    else break;
    words.shift();
  }
  const phrase = words.join(' ');
  if (!phrase) return undefined;

  const whole = CARD_TYPES.has(phrase) ? undefined : subtypeOf(phrase);
  if (CARD_TYPES.has(phrase)) {
    parsed.main = [phrase];
  } else if (whole) {
    Object.assign(parsed, whole);
  } else if (words.length >= 2 && CARD_TYPES.has(words[words.length - 1])) {
    // "artifact creature", "Goblin creature", "Forest land".
    const last = words[words.length - 1];
    const head = words.slice(0, -1).join(' ');
    if (CARD_TYPES.has(head) && head !== 'permanent') {
      parsed.main = [head, last];
    } else {
      const sub = subtypeOf(head);
      if (!sub) return undefined;
      Object.assign(parsed, sub);
      parsed.main = [last];
    }
  } else {
    return undefined;
  }
  if (parsed.basic) {
    if (!parsed.main.includes('land') && !BASICS[String(parsed.subtype || '').toLowerCase()]) return undefined;
    if (parsed.subtype && !BASICS[parsed.subtype.toLowerCase()]) return undefined;
    if (parsed.color) return undefined;
  }
  return parsed;
}

function ownText(text: unknown): string {
  return String(text || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/"[^"]*"|“[^”]*”/g, ' ')
    .replace(/’/g, "'");
}

export function countedManaClauses(text: unknown): CountedMana[] {
  const out: CountedMana[] = [];
  for (const line of ownText(text).split(/\r?\n/)) {
    for (const match of line.matchAll(COUNTED_RE)) {
      const subject = parseSubject(match[1]);
      if (!subject) continue;
      const where = match[2].toLowerCase();
      const scope: Scope = where === 'you control' ? 'you' : where === 'on the battlefield' ? 'any' : 'opponents';
      const counted: CountedMana = { ...subject, clause: match[0], scope };
      // A source that leaves as a cost or trigger cannot be the only permanent that is counted.
      const colon = line.indexOf(':');
      const cost = colon >= 0 ? line.slice(0, colon) : '';
      if (/\b(?:sacrifice|exile|return)\s+(?:this|~)\b/i.test(cost) || /\bwhen(?:ever)?\s+(?:this [a-z]+|~)\s+(?:dies|leaves the battlefield)\b/i.test(line)) {
        counted.other = true;
      }
      out.push(counted);
    }
  }
  return out;
}

function parts(perm: any): { main: string[]; sub: string[] } {
  const type = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
  const [main = '', ...rest] = type.split(/\s*\u2014\s*|\s+-\s+/);
  return { main: main.split(/\s+/).filter(Boolean), sub: rest.join(' ').split(/\s+/).filter(Boolean) };
}

const controllerOf = (perm: any) => String(perm?.controller || perm?.owner || '');

export function countedManaMatches(perm: any, counted: CountedMana, actor: string): boolean {
  if (!perm || perm.phasedOut || perm.isPhasedOut || perm.faceDown) return false;
  if (counted.other && String(perm?.card?.id ?? '') === SWEEP_SOURCE_CARD_ID) return false;
  const controller = controllerOf(perm);
  if (counted.scope === 'you' && controller !== actor) return false;
  if (counted.scope === 'opponents' && controller === actor) return false;
  const { main, sub } = parts(perm);
  for (const type of counted.main) if (type !== 'permanent' && !main.includes(type)) return false;
  if (counted.subtype && !sub.includes(counted.subtype.toLowerCase())) return false;
  if (counted.basic && !main.includes('basic')) return false;
  if (counted.snow && !main.includes('snow')) return false;
  if (counted.tapped !== undefined && Boolean(perm.tapped) !== counted.tapped) return false;
  if (counted.color) {
    const colors = Array.isArray(perm.card?.colors) ? perm.card.colors : [];
    if (!colors.includes(counted.color)) return false;
  }
  return true;
}

export function countedManaActor(state: any): string {
  const source = (state?.battlefield || []).find((perm: any) => String(perm?.card?.id ?? '') === SWEEP_SOURCE_CARD_ID);
  const controller = source ? controllerOf(source) : '';
  if (controller) return controller;
  return String(state?.priority || '') === SWEEP_P2 ? SWEEP_P2 : SWEEP_P1;
}

export type CountedManaBoard = { battlefield: any[]; actor: string };

export function captureCountedManaBoard(state: any): CountedManaBoard {
  return {
    actor: countedManaActor(state),
    battlefield: (state?.battlefield || []).map((perm: any) => ({
      id: perm?.id, controller: perm?.controller, owner: perm?.owner, tapped: perm?.tapped,
      phasedOut: perm?.phasedOut, isPhasedOut: perm?.isPhasedOut, faceDown: perm?.faceDown,
      type_line: perm?.type_line,
      card: { id: perm?.card?.id, type_line: perm?.card?.type_line, colors: Array.isArray(perm?.card?.colors) ? [...perm.card.colors] : [] },
    })),
  };
}

/** Removes counted-mana clauses whose count is positive, leaving every other variable amount in place. */
export function withoutPositiveCountedMana(text: string, board: CountedManaBoard): string {
  const original = String(text).replace(/\([^)]*\)/g, ' ');
  const counted = countedManaClauses(text);
  if (!counted.length) return original;
  if (counted.some((entry) => !board.battlefield.some((perm) => countedManaMatches(perm, entry, board.actor)))) return original;
  let out = original;
  for (const entry of counted) {
    // Only unquoted clauses are eligible; split on quotes and rewrite the unquoted segments.
    out = out.split(/("[^"]*")/).map((segment, i) => i % 2 === 1 ? segment : segment.split(entry.clause).join('added positive counted mana')).join('');
  }
  return out;
}

function seedCard(counted: CountedMana): Record<string, unknown> {
  let main = counted.main.filter((type) => type !== 'permanent').map(title);
  let subtype = counted.subtype;
  if (counted.basic) {
    subtype = subtype || 'Plains';
    main = ['Basic', 'Land'];
  } else if (subtype && counted.subtypeKind) {
    const kind = title(counted.subtypeKind);
    if (!main.includes(kind)) main.push(kind);
  }
  if (!main.length) main = ['Artifact'];
  if (counted.snow) main.unshift('Snow');
  if (main[0] === 'Creature' && main.length > 1) main = [...main.slice(1), 'Creature'];
  const name = 'Sweep Counted ' + (subtype || main.join(' '));
  const land = main.includes('Land');
  const data: Record<string, unknown> = {
    name, type_line: main.join(' ') + (subtype ? ' — ' + subtype : ''),
    mana_cost: land ? '' : '{2}', cmc: land ? 0 : 2,
    colors: counted.color ? [counted.color] : [],
  };
  if (main.includes('Creature')) {
    data.power = '2';
    data.toughness = '2';
  }
  if (main.includes('Planeswalker')) data.loyalty = '3';
  if (main.includes('Battle')) data.defense = '3';
  return data;
}

/** Puts one matching permanent on the board for each supported counted-mana clause that lacks one. */
export function seedCountedManaBoard(table: SeedTable, text: string, actor: string = SWEEP_P1): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const notes: string[] = [];
  for (const counted of countedManaClauses(text)) {
    if (!Array.isArray(state.battlefield)) state.battlefield = [];
    if (state.battlefield.some((perm: any) => countedManaMatches(perm, counted, actor))) continue;
    const owner = counted.scope === 'opponents' ? (actor === SWEEP_P2 ? SWEEP_P1 : SWEEP_P2) : actor;
    const used = new Set<string>();
    for (const perm of state.battlefield) {
      used.add(String(perm?.id || ''));
      used.add(String(perm?.card?.id || ''));
    }
    let n = 1;
    while (used.has('sweep_seed_counted_mana_' + n) || used.has('perm_sweep_seed_counted_mana_' + n)) n += 1;
    const id = 'sweep_seed_counted_mana_' + n;
    const data: any = seedCard(counted);
    const perm: any = {
      id: 'perm_' + id, controller: owner, owner, tapped: Boolean(counted.tapped), counters: {}, summoningSickness: false,
      card: { id, oracle_text: '', ...data, zone: 'battlefield' },
    };
    if (data.power !== undefined) {
      perm.basePower = Number(data.power);
      perm.baseToughness = Number(data.toughness);
    }
    if (data.loyalty !== undefined) {
      perm.loyalty = Number(data.loyalty);
      perm.counters.loyalty = Number(data.loyalty);
    }
    state.battlefield.push(perm);
    notes.push('counted_mana_seeded:' + (counted.subtype || counted.label) + ' (' + owner + ')');
  }
  return notes;
}
