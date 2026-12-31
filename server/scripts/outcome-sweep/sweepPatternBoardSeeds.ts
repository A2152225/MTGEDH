/**
 * Outcome sweep board seeds for subtype lords and grants, "another target <Subtype> you control",
 * and cards put into a graveyard from the battlefield this turn. Runs before the action's snapshot.
 */
import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID } from './sweepBoard.js';

type SeedTable = { game: any };
type Kind = { subtype: string; category: 'creature' | 'artifact' | 'enchantment' };

const ARTIFACT_SUBTYPES: Record<string, string> = {
  vehicle: 'Vehicle', vehicles: 'Vehicle', equipment: 'Equipment', spacecraft: 'Spacecraft',
  food: 'Food', foods: 'Food', treasure: 'Treasure', treasures: 'Treasure', clue: 'Clue', clues: 'Clue',
};
const ENCHANTMENT_SUBTYPES: Record<string, string> = { aura: 'Aura', auras: 'Aura', saga: 'Saga', sagas: 'Saga' };
const COUNTS: Record<string, number> = { a: 1, an: 1, another: 1, other: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };

const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function creatureSubtype(word: string): string | undefined {
  const lower = word.toLowerCase();
  let normalized = normalizeCreatureTypeWord(lower);
  if (!normalized && lower.endsWith('ies')) normalized = normalizeCreatureTypeWord(lower.slice(0, -3) + 'y');
  if (!normalized && lower.endsWith('es')) normalized = normalizeCreatureTypeWord(lower.slice(0, -2));
  return normalized ? title(normalized) : undefined;
}

function kindOf(word: string): Kind | undefined {
  const lower = word.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(ARTIFACT_SUBTYPES, lower)) return { subtype: ARTIFACT_SUBTYPES[lower], category: 'artifact' };
  const creature = creatureSubtype(lower);
  if (creature) return { subtype: creature, category: 'creature' };
  if (Object.prototype.hasOwnProperty.call(ENCHANTMENT_SUBTYPES, lower)) return { subtype: ENCHANTMENT_SUBTYPES[lower], category: 'enchantment' };
  return undefined;
}

function usedIds(state: any): Set<string> {
  const ids = new Set<string>();
  for (const perm of state.battlefield || []) {
    ids.add(String(perm?.id || ''));
    ids.add(String(perm?.card?.id || ''));
  }
  for (const zone of Object.values(state.zones || {}) as any[]) {
    if (!zone || typeof zone !== 'object') continue;
    for (const pile of Object.values(zone)) {
      if (Array.isArray(pile)) for (const card of pile) if (card && typeof card === 'object') ids.add(String((card as any).id || ''));
    }
  }
  return ids;
}

function addPermanent(state: any, owner: string, kind: string, cardData: Record<string, unknown>): any {
  if (!Array.isArray(state.battlefield)) state.battlefield = [];
  const ids = usedIds(state);
  let n = 1;
  let id = 'sweep_seed_' + kind + '_' + owner + '_' + n;
  while (ids.has(id) || ids.has('perm_' + id)) {
    n += 1;
    id = 'sweep_seed_' + kind + '_' + owner + '_' + n;
  }
  const card = { id, oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], ...cardData, zone: 'battlefield' };
  const power = Number.parseInt(String((card as any).power ?? ''), 10);
  const toughness = Number.parseInt(String((card as any).toughness ?? ''), 10);
  const perm: any = {
    id: 'perm_' + id, controller: owner, owner, tapped: false, counters: {}, summoningSickness: false,
    ...(Number.isFinite(power) ? { basePower: power } : {}),
    ...(Number.isFinite(toughness) ? { baseToughness: toughness } : {}),
    card,
  };
  state.battlefield.push(perm);
  return perm;
}

function subtypeCard(kind: Kind): Record<string, unknown> {
  const name = 'Sweep ' + kind.subtype;
  if (kind.category === 'artifact') {
    if (kind.subtype === 'Vehicle' || kind.subtype === 'Spacecraft') {
      return { name, type_line: 'Artifact \u2014 ' + kind.subtype, power: '3', toughness: '3' };
    }
    return { name, type_line: 'Artifact \u2014 ' + kind.subtype };
  }
  if (kind.category === 'enchantment') return { name, type_line: 'Enchantment \u2014 ' + kind.subtype };
  return { name, type_line: 'Creature \u2014 ' + kind.subtype, power: '2', toughness: '2' };
}

function subtypesOf(perm: any): string[] {
  const line = String(perm?.card?.type_line || '');
  const parts = line.split(/\s*[\u2014]\s*|\s+-\s+/);
  return (parts[1] || '').toLowerCase().split(/\s+/).filter(Boolean);
}

function hasSubtype(perm: any, kind: Kind): boolean {
  if (perm?.faceDown || perm?.isFaceDown) return false;
  if (subtypesOf(perm).includes(kind.subtype.toLowerCase())) return true;
  return kind.category === 'creature' && /\bchangeling\b/i.test(String(perm?.card?.oracle_text || ''));
}

type Group = { kinds: Kind[]; opponent: boolean; status?: 'attacking' | 'blocking' | 'tapped' };

/** Group subjects of a pump or grant: "other Orcs", "Soldiers and Heroes you control", "other Mercenary creatures". */
export function subtypeGrantGroups(text: string): Group[] {
  const groups: Group[] = [];
  const clean = String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ').toLowerCase();
  for (const clause of clean.split(/[.;:\n\u2022]/)) {
    for (const verb of clause.matchAll(/\b(?:get|gets|gain|gains|have|has)\b/g)) {
      let subject = clause.slice(0, verb.index).trim().replace(/\s+also$/, '');
      let opponent = false;
      const control = subject.match(/\s+(you control|your opponents control|an opponent controls|you don't control)$/);
      if (control) {
        opponent = control[1] !== 'you control';
        subject = subject.slice(0, control.index).trim();
      }
      subject = subject.replace(/\s+(?:creatures?|permanents?)$/, '');
      const tokens = subject.match(/and\/or|[a-z][a-z'-]*|,/g) || [];
      // The subject must end directly before the controller or verb (no other trailing punctuation).
      if (!tokens.length || !/[a-z']$/.test(subject)) continue;
      let i = tokens.length - 1;
      const kinds: Kind[] = [];
      while (i >= 0) {
        if (/^(?:creatures?|permanents?)$/.test(tokens[i]) && i > 0 && kindOf(tokens[i - 1])) i -= 1;
        const kind = kindOf(tokens[i]);
        if (!kind) break;
        kinds.unshift(kind);
        i -= 1;
        let end = i;
        if (tokens[end] === 'and' || tokens[end] === 'or' || tokens[end] === 'and/or') end -= 1;
        if (tokens[end] === ',') end -= 1;
        else if (end === i) break;
        if (end < 0) break;
        const prev = /^(?:creatures?|permanents?)$/.test(tokens[end]) && end > 0 ? end - 1 : end;
        if (!kindOf(tokens[prev])) break;
        i = end;
      }
      if (!kinds.length) continue;
      const before = tokens.slice(0, i + 1);
      const previous = before[before.length - 1] || '';
      // Individual targets keep their existing seeding.
      if (previous === 'target') continue;
      // Also skip modified individual targets such as "target attacking Goblin you control".
      const recent = before.slice(-3);
      const targetAt = recent.lastIndexOf('target');
      if (targetAt >= 0 && recent.slice(targetAt + 1).every((word) => ['attacking', 'blocking', 'tapped', 'untapped', 'legendary', 'nonlegendary', 'white', 'blue', 'black', 'red', 'green', 'colorless'].includes(word))) continue;
      if (['this', 'that', 'equipped', 'enchanted', 'it'].includes(previous)) continue;
      const other = before.some((word, index) => index >= before.length - 2 && (word === 'other' || word === 'all' || word === 'each'));
      // A bare noun such as "Hero gains ..." is not a group grant.
      if (!control && !other) continue;
      const prefix = before.slice(-3).join(' ');
      const status = /\battacking\b/.test(prefix) ? 'attacking' : /\bblocking\b/.test(prefix) ? 'blocking' : /\btapped\b/.test(prefix) ? 'tapped' : undefined;
      groups.push({ kinds, opponent, ...(status ? { status } : {}) });
    }
  }
  return groups;
}

type Sacrifice = { count: number; words: string[] };

function sacrifices(clean: string): Sacrifice[] {
  const out: Sacrifice[] = [];
  for (const match of clean.matchAll(/\bsacrifice\s+(another|other|a|an|one|two|three|four|five|x|\d+)\s+(.+?)(?=$|[,.:;\n]|\s+to\b)/g)) {
    const count = /^\d+$/.test(match[1]) ? Number(match[1]) : match[1] === 'x' ? 1 : COUNTS[match[1]] || 1;
    out.push({ count: Math.max(0, Math.min(5, count)), words: match[2].trim().split(/\s+/) });
  }
  return out;
}

/** Returns notes describing the objects seeded for this phase. */
export function seedPatternBoardForText(table: SeedTable, text: string, actor: string = SWEEP_P1, source?: any): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const clean = String(text).replace(/\([^)]*\)/g, ' ').toLowerCase().replace(/\u2019/g, "'");
  const unquoted = clean.replace(/"[^"]*"/g, ' ');
  const opponent = actor === SWEEP_P2 ? SWEEP_P1 : SWEEP_P2;
  const notes: string[] = [];
  const sourceId = String(source?.id || '');

  const ensure = (kind: Kind, controller: string, count: number, status?: Group['status']) => {
    if (!Array.isArray(state.battlefield)) state.battlefield = [];
    const existing = (state.battlefield as any[]).filter((perm) =>
      perm && String(perm.controller) === controller && String(perm.id) !== sourceId
      && String(perm.card?.id || '') !== SWEEP_SOURCE_CARD_ID && hasSubtype(perm, kind)
      && (!status || Boolean(perm[status])));
    let added = 0;
    for (let n = existing.length; n < count; n++) {
      const perm = addPermanent(state, controller, 'pattern', subtypeCard(kind));
      if (status === 'attacking') { perm.attacking = controller === SWEEP_P1 ? SWEEP_P2 : SWEEP_P1; perm.tapped = true; }
      else if (status === 'blocking') perm.blocking = true;
      else if (status === 'tapped') perm.tapped = true;
      added += 1;
    }
    if (added) notes.push('pattern_seeded:' + added + 'x ' + kind.subtype + ' (' + controller + ')');
  };

  const costs = sacrifices(unquoted);
  const handled = new Set<string>();
  for (const group of subtypeGrantGroups(unquoted)) {
    const kind = group.kinds[0];
    const controller = group.opponent ? opponent : actor;
    let needed = 1;
    if (controller === actor) {
      for (const cost of costs) {
        const phrase = cost.words.join(' ');
        const types = cost.words.map((word) => kindOf(word)).filter((entry): entry is Kind => Boolean(entry));
        const generic = /^(?:(?:nontoken|another|other)\s+)?(?:creatures?|permanents?)$/.test(phrase)
          || (kind.category !== 'creature' && /^(?:artifacts?|permanents?)$/.test(phrase));
        if (generic || types.some((type) => type.subtype === kind.subtype)) {
          needed += cost.count;
        } else if (types.length > 0) {
          // A cost paid with a different subtype needs its own fodder.
          const fodder = types[0];
          const key = 'fodder:' + controller + ':' + fodder.subtype;
          if (!handled.has(key)) {
            handled.add(key);
            ensure(fodder, controller, cost.count);
          }
        }
      }
    }
    const key = controller + ':' + kind.subtype + ':' + (group.status || '');
    if (handled.has(key)) continue;
    handled.add(key);
    ensure(kind, controller, needed, group.status);
  }

  for (const match of unquoted.matchAll(/\b(?:another|other)\s+target\s+([a-z][a-z'-]*)(?:\s+creature)?\s+you\s+control\b(?!\s+cards?\b)/g)) {
    const kind = kindOf(match[1]);
    if (kind) ensure(kind, actor, 1);
  }

  for (const sentence of unquoted.split(/[.\n]/)) {
    const match = /\b(?:(was|were)\s+)?put\s+(?:(there)|into\s+((?:[a-z']+\s+){0,2}graveyards?))\s+(from the battlefield\s+|from anywhere\s+)?this turn\b/.exec(sentence);
    if (!match) continue;
    const before = sentence.slice(0, match.index);
    const cardAt = [...before.matchAll(/\bcards?\b/g)].pop();
    if (!cardAt || cardAt.index === undefined) continue;
    const between = before.slice(cardAt.index + cardAt[0].length).trim();
    let location = '';
    if (match[2]) {
      const loc = between.match(/^(?:in|from)\s+((?:[a-z']+\s+){0,2}graveyards?)(?:\s+that)?$/);
      if (!loc) continue;
      location = loc[1];
    } else {
      if (between && between !== 'that') continue;
      location = match[3] || '';
    }
    // Replacement effects and triggers about a future move do not refer to an existing graveyard card.
    if (/\b(?:would|whenever)\b/.test(before)) continue;

    const descriptor = before.slice(0, cardAt.index);
    // Use the last type list preceding "card(s)".
    const cardTypes = new Set(['artifact', 'creature', 'enchantment', 'land', 'planeswalker', 'permanent', 'nonland']);
    const descriptorWords = descriptor.match(/and\/or|[a-z]+|,/g) || [];
    const types: string[] = [];
    for (let i = descriptorWords.length - 1; i >= 0; i--) {
      const word = descriptorWords[i];
      if (cardTypes.has(word)) types.unshift(word);
      else if (!['and', 'or', 'and/or', ','].includes(word)) break;
    }
    let type = 'creature';
    if (types.length && !types.some((entry) => ['creature', 'permanent', 'nonland'].includes(entry))) type = types[0];

    let owners = [actor];
    if (/opponent/.test(location)) owners = [opponent];
    else if (/all graveyards/.test(location) || (/\beach player\b/.test(before) && /their graveyards?/.test(location))) owners = [actor, opponent];
    else if (/that player's/.test(location) && /\bfor each opponent\b/.test(before)) owners = [opponent];

    const shapes: Record<string, Record<string, unknown>> = {
      creature: { type_line: 'Creature \u2014 Bear', power: '2', toughness: '2' },
      artifact: { type_line: 'Artifact' },
      enchantment: { type_line: 'Enchantment' },
      land: { type_line: 'Land' },
      planeswalker: { type_line: 'Planeswalker \u2014 Sage', loyalty: '3' },
    };

    for (const owner of owners) {
      const pile: any[] = state.zones?.[owner]?.graveyard || [];
      const wanted = String(shapes[type].type_line);
      const existing = pile.find((card) => String(card?.id || '').startsWith('sweep_seed_died_') && String(card?.type_line || '') === wanted);
      if (existing) continue;
      if (typeof table.game.movePermanentToGraveyard !== 'function') {
        throw new Error('outcome sweep: movePermanentToGraveyard is unavailable for graveyard seeding');
      }
      const perm = addPermanent(state, owner, 'died', { name: 'Sweep ' + title(type) + ' from Battlefield', ...shapes[type] });
      table.game.movePermanentToGraveyard(String(perm.id), true);
      const moved = (state.zones?.[owner]?.graveyard || []).some((card: any) => String(card?.id) === String(perm.card.id));
      notes.push((moved ? 'pattern_seeded:graveyard_from_battlefield:' : 'pattern_seed_failed:graveyard:') + perm.card.name + ' (' + owner + ')');
    }
  }
  return [...new Set(notes)];
}
