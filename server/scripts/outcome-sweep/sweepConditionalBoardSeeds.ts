/**
 * Conditional outcome-sweep board seeds. Only phases whose oracle text targets a Room, or activated
 * abilities that sacrifice an artifact and use its mana value, receive these permanents. They are placed
 * before the action's snapshot, and the shared default board stays unchanged.
 */
import { isCreatureTypeWord } from '../../../shared/src/creatureTypes.js';
import { getLocalCardLookupDatabase, lookupLocalCardByNameSync } from '../../src/services/localCardLookup.js';
import { tryReadOracleCardsSync } from '../../src/services/oracleCardsIndex.js';
import { initializeDualRoomDoorsOnEnter, isDualDoorRoomCard } from '../../src/state/modules/roomOtherDoorUnlock.js';
import { seedSituationStack, shapeSweepCard, SWEEP_SOURCE_CARD_ID, type SweepCard } from './sweepBoard.js';

type SeedTable = { game: any };
type Ability = { cost?: string; effect?: string; fullText?: string };
type ArtifactKind = 'artifact' | 'creature' | 'noncreature';

const withoutReminders = (text: unknown) => String(text || '').replace(/\([^)]*\)/g, ' ');

/** "target Room", "target Room you control", "target artifact or Room"; not "target Room card" in another zone. */
const ROOM_TARGET_RE = /\btargets?\s+(?:(?:another|other|different|unlocked|locked|fully)\s+)*(?:(?:artifacts?|enchantments?|creatures?|lands?)\s*(?:,\s*(?:or\s+)?|\s+or\s+|\s+and\/or\s+))*rooms?\b(?!\s+cards?\b)/i;

export function targetsRoom(text: string): boolean {
  return ROOM_TARGET_RE.test(withoutReminders(text));
}

const SACRIFICED_NOUN = '(?:artifacts?|permanents?|creatures?|cards?)';
const MANA_VALUE = '(?:mana values?|converted mana costs?)';
const SACRIFICED_MV_RES = [
  new RegExp('\\bsacrificed\\s+' + SACRIFICED_NOUN + "(?:['\\u2019]s?)?\\s+(?:total\\s+)?" + MANA_VALUE + '\\b', 'i'),
  new RegExp('\\b' + MANA_VALUE + '\\s+of\\s+(?:the|that|those|each|any|all)\\s+sacrificed\\s+' + SACRIFICED_NOUN + '\\b', 'i'),
];

function artifactSacrifice(cost: string): string | undefined {
  const clauses = [...withoutReminders(cost).matchAll(/\bsacrifice\s+([^,;:]+)/gi)].map((match) => match[1].trim());
  return clauses.find((clause) => !/^(?:this|~|it|itself)\b/i.test(clause) && /(?<![\w-])artifacts?\b/i.test(clause));
}

/** An activated ability whose cost sacrifices an artifact and whose effect refers to that object's mana value. */
export function needsPositiveManaValueArtifact(ability: Ability): boolean {
  const full = withoutReminders(ability.fullText);
  const colon = full.indexOf(':');
  const cost = String(ability.cost ?? (colon >= 0 ? full.slice(0, colon) : ''));
  const effect = colon >= 0 ? full.slice(colon + 1) : withoutReminders(ability.effect);
  if (!artifactSacrifice(cost)) return false;
  return SACRIFICED_MV_RES.some((re) => re.test(effect));
}

function typeLine(value: any): string {
  return String(value?.card?.type_line || value?.type_line || '');
}

let roomCache: SweepCard | undefined;
const artifactCache = new Map<ArtifactKind, SweepCard>();

function lookupDb(): any {
  lookupLocalCardByNameSync('Grizzly Bears');
  return getLocalCardLookupDatabase();
}

function scoreRoom(card: any): number {
  // Prefer doors whose abilities only happen at a later step, so the seeded Room interferes as little as possible.
  return (card.card_faces as any[]).reduce((score: number, face: any) => {
    const text = withoutReminders(face.oracle_text).trim();
    return score + (/^At the beginning of\b/i.test(text) ? 0 : 1) + text.length / 10000;
  }, 0);
}

function loadRoom(): SweepCard {
  if (!roomCache) {
    let candidates: any[] = [];
    try {
      const rows = lookupDb().prepare("SELECT payload FROM card_lookup WHERE source = 'oracle-cards' AND payload LIKE ?")
        .all('%Enchantment \u2014 Room%') as Array<{ payload: string }>;
      candidates = rows.map((row) => JSON.parse(row.payload));
    } catch { /* fall back to the oracle corpus */ }
    const usable = (card: any) => isDualDoorRoomCard(card) && card.card_faces.every((face: any) => Boolean(face.mana_cost));
    candidates = candidates.filter(usable);
    if (!candidates.length) candidates = (tryReadOracleCardsSync() as any[]).filter(usable);
    candidates.sort((a, b) => scoreRoom(a) - scoreRoom(b) || String(a.name).localeCompare(String(b.name)));
    if (!candidates.length) throw new Error('outcome sweep: no Room card found in the card database');
    roomCache = shapeSweepCard(candidates[0] as Record<string, unknown>);
  }
  return JSON.parse(JSON.stringify(roomCache)) as SweepCard;
}

function matchesArtifactKind(types: string, kind: ArtifactKind): boolean {
  if (!/\bArtifact\b/i.test(types)) return false;
  if (kind === 'creature') return /\bCreature\b/i.test(types);
  if (kind === 'noncreature') return !/\bCreature\b/i.test(types);
  return true;
}

function manaValue(perm: any): number {
  const card = perm?.card || {};
  if (perm?.faceDown) return 0;
  const explicit = card.cmc ?? card.manaValue ?? perm?.cmc;
  if (explicit !== undefined && explicit !== null && Number.isFinite(Number(explicit))) return Number(explicit);
  let total = 0;
  for (const match of String(card.mana_cost || card.manaCost || '').matchAll(/\{([^}]+)\}/g)) {
    const symbol = match[1].toUpperCase();
    if (/^\d+$/.test(symbol)) total += Number(symbol);
    else if (!/^[XYZ]$/.test(symbol)) total += 1;
  }
  return total;
}

function loadArtifact(kind: ArtifactKind): SweepCard {
  let cached = artifactCache.get(kind);
  if (!cached) {
    // Real, low-mana-value fixture cards; detection of which cards need them is based only on oracle text.
    const names = kind === 'creature' ? ['Esper Sentinel'] : ['Sol Ring', 'Mind Stone'];
    const usable = (card: any) => card && matchesArtifactKind(String(card.type_line || ''), kind) && Number(card.cmc) >= 1;
    let found: any = names.map((name) => lookupLocalCardByNameSync(name)).find(usable);
    if (!found) {
      found = (tryReadOracleCardsSync() as any[]).find((card) => usable(card) && card.layout === 'normal');
    }
    if (!found) throw new Error('outcome sweep: no artifact with positive mana value found in the card database');
    cached = shapeSweepCard(found as Record<string, unknown>);
    artifactCache.set(kind, cached);
  }
  return JSON.parse(JSON.stringify(cached)) as SweepCard;
}

let seedCounter = 0;
function addPermanent(state: any, card: SweepCard, kind: string, actor: string): any {
  let id: string;
  do {
    seedCounter += 1;
    id = ['sweep', 'seed', kind, actor, String(seedCounter)].join('_');
  } while ((state.battlefield || []).some((perm: any) => String(perm?.id) === 'perm_' + id));
  const power = Number.parseInt(String(card.power ?? ''), 10);
  const toughness = Number.parseInt(String(card.toughness ?? ''), 10);
  const perm: any = {
    id: 'perm_' + id,
    controller: actor,
    owner: actor,
    tapped: false,
    counters: {},
    summoningSickness: false,
    ...(Number.isFinite(power) ? { basePower: power } : {}),
    ...(Number.isFinite(toughness) ? { baseToughness: toughness } : {}),
    card: { ...card, id, manaCost: card.mana_cost, zone: 'battlefield' },
  };
  state.battlefield.push(perm);
  return perm;
}

/** Seeds a real dual-door Room with one door unlocked and one locked, using the engine's normal door state. */
export function seedRoomForText(table: SeedTable, text: string, actor: string): string | undefined {
  if (!targetsRoom(text)) return undefined;
  const state = table.game.state;
  if (!Array.isArray(state.battlefield)) state.battlefield = [];
  const existing = state.battlefield.find((perm: any) =>
    perm?.controller === actor && isDualDoorRoomCard(perm.card)
    && String(perm.card?.id || '').startsWith('sweep_seed_room_'));
  if (existing) {
    initializeDualRoomDoorsOnEnter(existing);
    return 'room_seeded:' + existing.card.name;
  }
  const room = loadRoom();
  const perm = addPermanent(state, room, 'room', actor);
  initializeDualRoomDoorsOnEnter(perm);
  return 'room_seeded:' + room.name;
}

type ArtifactContext = { actor: string; preferred: string[]; kind: ArtifactKind };
const artifactContexts = new WeakMap<object, ArtifactContext>();

/**
 * Puts a real artifact with mana value at least 1 under the actor's control for a matching activated
 * ability and makes the sweep's sacrifice answer choose it.
 */
export function seedArtifactManaValue(table: SeedTable, ability: Ability, actor: string, source: any): string | undefined {
  artifactContexts.delete(table);
  if (!needsPositiveManaValueArtifact(ability)) return undefined;
  const state = table.game.state;
  const cost = String(ability.cost ?? String(ability.fullText || '').split(':')[0]);
  const clause = artifactSacrifice(cost) || '';
  const kind: ArtifactKind = /\bnoncreature\s+artifacts?\b/i.test(clause) ? 'noncreature'
    : /\bartifact\s+creatures?\b/i.test(clause) ? 'creature' : 'artifact';
  const sourceId = String(source?.id || '');
  const countWords: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };
  const first = clause.split(/\s+/)[0]?.toLowerCase() || '';
  const count = Math.max(1, Math.min(5, countWords[first] || (/^\d+$/.test(first) ? Number(first) : 1)));

  const eligible = (state.battlefield as any[]).filter((perm) =>
    perm && perm.controller === actor && String(perm.id) !== sourceId
    && String(perm.card?.id || '') !== SWEEP_SOURCE_CARD_ID
    && String(perm.card?.id || '').startsWith('sweep_seed_artifact_')
    && matchesArtifactKind(typeLine(perm), kind) && manaValue(perm) >= 1);
  while (eligible.length < count) eligible.push(addPermanent(state, loadArtifact(kind), 'artifact', actor));

  // If the seeded artifact itself is chosen as the effect's target, another positive-MV artifact can pay the cost.
  const alternatives = (state.battlefield as any[]).filter((perm) =>
    perm && !eligible.includes(perm) && perm.controller === actor && String(perm.id) !== sourceId
    && String(perm.card?.id || '') !== SWEEP_SOURCE_CARD_ID
    && matchesArtifactKind(typeLine(perm), kind) && manaValue(perm) >= 1);
  artifactContexts.set(table, {
    actor,
    preferred: [...eligible, ...alternatives].map((perm) => String(perm.id)),
    kind,
  });
  return 'artifact_mv_seeded:' + eligible.slice(0, count).map((perm) => perm.card.name).join(',');
}

export function clearArtifactManaValueSeed(table: SeedTable): void {
  artifactContexts.delete(table);
}

/** Converts a spell's additional artifact-sacrifice cost into the same form as an activated cost. */
export function spellAdditionalCostArtifactAbility(text: string): Ability | undefined {
  const clean = withoutReminders(text);
  for (const line of clean.split(/\r?\n/)) {
    const match = line.match(/^\s*as an additional cost to cast this spell,\s*(.+)$/i);
    if (!match) continue;
    const cost = String(match[1] || '').trim().replace(/\.$/, '');
    const effect = clean.replace(line, ' ');
    const ability: Ability = { cost, effect, fullText: cost + ': ' + effect };
    if (needsPositiveManaValueArtifact(ability)) return ability;
  }
  return undefined;
}

export async function withSpellArtifactManaValueSeed<T>(
  table: SeedTable,
  text: string,
  actor: string,
  isLand: boolean,
  run: () => Promise<T>,
): Promise<{ run: T; note: string | undefined }> {
  const ability = isLand ? undefined : spellAdditionalCostArtifactAbility(text);
  if (!ability) return { run: await run(), note: undefined };
  const note = seedArtifactManaValue(table, ability, actor, undefined);
  try {
    return { run: await run(), note };
  } finally {
    clearArtifactManaValueSeed(table);
  }
}

/** Replaces the sacrifice answer only during a matching activated ability or spell cast. */
export function preferPositiveManaValueSacrifice<T extends { selections: any; cancelled?: boolean }>(
  table: SeedTable,
  step: any,
  response: T | null,
): T | { selections: any; cancelled?: boolean } | null {
  const context = artifactContexts.get(table);
  if (!context) return response;
  const additionalCost = String(step?.type || '') === 'additional_cost_payment' && String(step?.costType || '') === 'sacrifice';
  const sacrifice = additionalCost || step?.sacrificeAbilityAsCost === true
    || (Array.isArray(step?.targetTypes) && step.targetTypes.includes('sacrifice_cost'));
  if (!sacrifice || String(step?.playerId || context.actor) !== context.actor) return response;
  const battlefield: any[] = table.game.state?.battlefield || [];
  const offered = additionalCost ? step?.availableTargets : step?.validTargets;
  const valid = new Set((Array.isArray(offered) ? offered : []).map((entry: any) => String(entry?.id ?? entry)));
  const previous = response?.selections;
  const selected: any[] = Array.isArray(previous) ? previous
    : Array.isArray(previous?.targetIds) ? previous.targetIds : [];
  const requested = additionalCost ? Number(step?.amount ?? 1) : Number(step?.minTargets ?? 1);
  if (additionalCost && requested <= 0) return response;
  const minimum = Math.max(1, requested);
  const maximum = additionalCost ? minimum : Math.max(minimum, Number(step?.maxTargets ?? minimum));
  const count = Math.max(minimum, Math.min(maximum, selected.length || minimum));
  const effectTargets = new Set([
    ...(Array.isArray(step?.preselectedAbilityTargets) ? step.preselectedAbilityTargets : []),
    ...(additionalCost && Array.isArray(step?.lockedSpellTargets) ? step.lockedSpellTargets : []),
  ].map(String));
  const candidates = context.preferred
    .filter((id) => valid.has(id))
    .map((id) => battlefield.find((perm) => String(perm?.id) === id))
    .filter((perm) => perm && perm.controller === context.actor
      && matchesArtifactKind(typeLine(perm), context.kind) && manaValue(perm) >= 1)
    .sort((a, b) => Number(effectTargets.has(String(a.id))) - Number(effectTargets.has(String(b.id))));
  if (candidates.length < count) return response;
  const chosen = candidates.slice(0, count).map((perm) => String(perm.id));
  const selections = Array.isArray(previous?.targetIds) ? { ...previous, targetIds: chosen } : chosen;
  return { ...(response || {}), selections, cancelled: false };
}

/** Moves a swept card that left the battlefield back onto it only for a later ability that targets a Room. */
export function restoreSourceForRoomAbility(
  table: SeedTable,
  makeSource: () => any,
  abilityText: string,
): any | undefined {
  if (!targetsRoom(abilityText)) return undefined;
  const state = table.game.state;
  const containers: any[] = [];
  if (state.zones && typeof state.zones === 'object') containers.push(...Object.values(state.zones));
  if (Array.isArray(state.players)) {
    for (const player of state.players) {
      if (player) containers.push(player, player.zones);
    }
  }
  const seen = new Set<any>();
  for (const container of containers) {
    if (!container || typeof container !== 'object' || seen.has(container)) continue;
    seen.add(container);
    for (const zone of ['hand', 'graveyard', 'exile', 'library', 'command']) {
      if (Array.isArray(container[zone])) {
        for (let i = container[zone].length - 1; i >= 0; i--) {
          if (String(container[zone][i]?.id ?? '') === SWEEP_SOURCE_CARD_ID) container[zone].splice(i, 1);
        }
      }
    }
  }
  const restored = makeSource();
  state.battlefield.push(restored);
  return restored;
}

/**
 * "For each spell and ability your opponents control, counter it ..." acts on the stack without targeting,
 * so it gets the same opposing objects a targeted counter would.
 */
export function seedForEachCounterStack(table: SeedTable, text: string): string[] {
  if (!/\bfor each spell and ability your opponents control, counter it\b|\b(?:exile|counter) all (?:other )?spells and (?:counter )?all abilities\b/i.test(withoutReminders(text))) return [];
  return seedSituationStack(table.game.state, 'Counter target spell an opponent controls. Counter target activated or triggered ability an opponent controls.');
}

/**
 * "Destroy all tokens." and "Destroy all <Subtype> creatures." need one matching permanent. Only an
 * unqualified instruction is seeded, and only when the board has nothing it would remove.
 */
export function seedMassRemovalForText(table: SeedTable, text: string, opponent: string): string | undefined {
  const state = table.game.state;
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  if (!board.length) return undefined;
  const clean = withoutReminders(text).replace(/"[^"]*"/g, ' ');
  const add = (kind: string, name: string, types: string, token: boolean) => {
    const card = { name, type_line: types, oracle_text: '', mana_cost: token ? '' : '{2}', cmc: token ? 0 : 2, power: '2', toughness: '2', colors: [], ...(token ? { isToken: true } : {}) } as unknown as SweepCard;
    const perm = addPermanent(state, card, kind, opponent);
    if (token) { perm.isToken = true; perm.card.isToken = true; }
    return 'mass_removal_seeded:' + name;
  };
  if (/(?:^|[\n\u2022.]\s*)(?:destroy|exile) all tokens\s*(?:\.|$)/im.test(clean)
    && !board.some((perm) => perm?.isToken === true || perm?.card?.isToken === true)) {
    return add('token', 'Sweep Token', 'Token Creature \u2014 Soldier', true);
  }
  const typed = clean.match(/(?:^|[\n\u2022.]\s*)(?:[Dd]estroy|[Ee]xile) all ([A-Z][a-z]+) creatures\s*(?:\.|$)/m);
  if (typed) {
    const subtype = typed[1];
    const has = new RegExp('\\b' + subtype + '\\b');
    if (!board.some((perm) => /\bCreature\b/.test(typeLine(perm)) && has.test(typeLine(perm)))) {
      return add('subtype', 'Sweep ' + subtype, 'Creature \u2014 ' + subtype, false);
    }
  }
  return undefined;
}

const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/**
 * Small board gaps for one instruction:
 *  - "other <Subtype> creatures you control get ..." needs another creature of that type;
 *  - "if ... there are N or more (other) creatures on the battlefield" needs that many creatures;
 *  - "target <Subtype> card from your graveyard" needs that fixture to be a creature card.
 */
export function seedConditionForText(table: SeedTable, text: string, actor: string, source?: any): string | undefined {
  const state = table.game.state;
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  if (!board.length) return undefined;
  const clean = withoutReminders(text).replace(/"[^"]*"/g, ' ').toLowerCase();
  const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  const creature = (subtype: string) => ({ name: 'Sweep ' + subtype, type_line: 'Creature \u2014 ' + subtype, oracle_text: '', mana_cost: '{2}', cmc: 2, power: '2', toughness: '2', colors: [] }) as unknown as SweepCard;
  const isCreature = (perm: any) => /\bcreature\b/i.test(typeLine(perm));

  const group = clean.match(/\bother ([a-z][a-z'-]*) creatures you control (?:get|gain|have)\b/);
  if (group && isCreatureTypeWord(group[1])) {
    const has = new RegExp('\\b' + group[1] + '\\b', 'i');
    if (!board.some((perm) => perm !== source && String(perm?.controller) === actor && isCreature(perm) && has.test(typeLine(perm)))) {
      addPermanent(state, creature(title(group[1])), 'ally', actor);
      return 'condition_seeded:other_' + group[1];
    }
  }
  const count = clean.match(/\bif\b[^.,]*\bthere are (\w+) or more (?:other )?creatures on the battlefield\b/);
  if (count) {
    const needed = /^\d+$/.test(count[1]) ? Number(count[1]) : COUNT_WORDS.indexOf(count[1]);
    const have = board.filter(isCreature).length;
    if (needed > have && needed - have <= 6) {
      for (let i = have; i < needed; i++) addPermanent(state, creature('Soldier'), 'count', actor);
      return 'condition_seeded:creatures_' + needed;
    }
  }
  const named = clean.match(/\btarget\s+([a-z][a-z'-]*)\s+cards?\s+from\s+your\s+graveyard/);
  if (named && isCreatureTypeWord(named[1])) {
    const card = (state.zones?.[actor]?.graveyard || []).find((entry: any) => String(entry?.type_line || '').toLowerCase() === named[1]);
    if (card) {
      Object.assign(card, { type_line: 'Creature \u2014 ' + title(named[1]), power: '2', toughness: '2' });
      return 'condition_seeded:graveyard_' + named[1];
    }
  }
  return undefined;
}
