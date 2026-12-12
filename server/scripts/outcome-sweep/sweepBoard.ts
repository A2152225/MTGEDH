/**
 * Outcome sweep board: shapes an oracle card into a hand card and seeds a minimal 2-player
 * main-phase board with plenty of mana and a legal target of every common kind (creatures on
 * both sides, artifacts, enchantments, a planeswalker, lands, cards in hand, library and graveyard).
 * Cards whose text names a situation the base board lacks (flying, a creature type, power,
 * counters, exile, crew, upkeep objects) get that overlay from seedSituationBoards.
 * Counted sacrifices, typed hand and graveyard cards, and remove-N counters come from
 * seedKeywordBoardNeeds, and only for the shortfall the base board does not already cover.
 */
import { isCreatureTypeWord, normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';
import { NUMBER_WORD_PATTERN, SACRIFICE_ARTIFACT_SUBTYPES, parseNumberWord } from '../../../shared/src/textUtils.js';
import { unfoldPrintedBracketWords } from '../../../rules-engine/src/oracleIRExecutorBattlefieldTargetReferenceText.js';
import { countersRemovedFromSource, seedKeywordBoardNeeds } from './sweepBoardKeywordSeeds.js';

export const SWEEP_P1 = 'p1';
export const SWEEP_P2 = 'p2';
export const SWEEP_SOURCE_CARD_ID = 'sweep_source';

export type SweepFace = {
  name?: string; mana_cost?: string; type_line?: string; oracle_text?: string;
  power?: string; toughness?: string; loyalty?: string; defense?: string; colors?: string[];
};

export type SweepCard = SweepFace & {
  cmc?: number; color_identity?: string[]; keywords?: string[]; layout?: string;
  card_faces?: SweepFace[]; produced_mana?: string[]; set?: string;
};

const CARD_FIELDS = ['name', 'mana_cost', 'cmc', 'type_line', 'oracle_text', 'power', 'toughness', 'loyalty', 'defense',
  'colors', 'color_identity', 'keywords', 'layout', 'produced_mana', 'set'] as const;
const FACE_FIELDS = ['name', 'mana_cost', 'type_line', 'oracle_text', 'power', 'toughness', 'loyalty', 'defense', 'colors'] as const;

export function shapeSweepCard(raw: Record<string, unknown>): SweepCard {
  const card: any = {};
  for (const key of CARD_FIELDS) if (raw[key] !== undefined) card[key] = raw[key];
  if (Array.isArray(raw.card_faces)) {
    card.card_faces = (raw.card_faces as any[]).map((face) => {
      const out: any = {};
      for (const key of FACE_FIELDS) if (face?.[key] !== undefined) out[key] = face[key];
      return out;
    });
  }
  return card as SweepCard;
}

/** Front face characteristics (what is cast from hand by default). */
export function primaryFace(card: SweepCard): SweepFace {
  const face = Array.isArray(card.card_faces) && card.card_faces.length > 0 ? card.card_faces[0] : undefined;
  if (!face) return card;
  return {
    name: face.name || card.name,
    mana_cost: face.mana_cost ?? card.mana_cost,
    type_line: face.type_line || card.type_line,
    oracle_text: card.oracle_text || face.oracle_text,
    power: face.power ?? card.power,
    toughness: face.toughness ?? card.toughness,
    loyalty: face.loyalty ?? card.loyalty,
    defense: face.defense ?? card.defense,
    colors: face.colors ?? card.colors,
  };
}

export function fullOracleText(card: SweepCard): string {
  if (card.oracle_text) return String(card.oracle_text);
  return (card.card_faces || []).map((face) => String(face.oracle_text || '')).filter(Boolean).join('\n');
}

function vanilla(id: string, name: string, typeLine: string, extra: Record<string, unknown> = {}) {
  return { id, name, type_line: typeLine, oracle_text: '', mana_cost: '', cmc: 0, colors: [], ...extra };
}

const BASICS: Array<[string, string]> = [['Plains', 'W'], ['Island', 'U'], ['Swamp', 'B'], ['Mountain', 'R'], ['Forest', 'G']];

function basic(id: string, name: string) {
  return vanilla(id, name, `Basic Land \u2014 ${name}`, { oracle_text: `({T}: Add {${BASICS.find(([n]) => n === name)?.[1] || 'C'}}.)` });
}

function bears(id: string) {
  return vanilla(id, 'Grizzly Bears', 'Creature \u2014 Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'] });
}

function giant(id: string) {
  return vanilla(id, 'Hill Giant', 'Creature \u2014 Giant', { mana_cost: '{3}{R}', cmc: 4, power: '3', toughness: '3', colors: ['R'] });
}

function memnite(id: string) {
  return vanilla(id, 'Memnite', 'Artifact Creature \u2014 Construct', { mana_cost: '{0}', power: '1', toughness: '1' });
}

function bolt(id: string) {
  return vanilla(id, 'Lightning Bolt', 'Instant', { mana_cost: '{R}', cmc: 1, colors: ['R'], oracle_text: 'Lightning Bolt deals 3 damage to any target.' });
}

function permanentFrom(card: any, controller: string, extra: Record<string, unknown> = {}) {
  const power = Number.parseInt(String(card.power ?? ''), 10);
  const toughness = Number.parseInt(String(card.toughness ?? ''), 10);
  return {
    id: `perm_${card.id}`,
    controller,
    owner: controller,
    tapped: false,
    counters: {},
    summoningSickness: false,
    ...(Number.isFinite(power) ? { basePower: power } : {}),
    ...(Number.isFinite(toughness) ? { baseToughness: toughness } : {}),
    card: { ...card, zone: 'battlefield' },
    ...extra,
  };
}

/** Battlefield permanent for the swept card itself (used when a cast fails, or for direct placement). */
export function sourcePermanent(card: SweepCard, controller = SWEEP_P1) {
  const face = primaryFace(card);
  const handCard = sweepHandCard(card);
  const loyalty = Number.parseInt(String(face.loyalty ?? ''), 10);
  const situation = sourceSituationCounters(String(face.oracle_text || card.oracle_text || ''), face.name || card.name);
  const counters = {
    ...(Number.isFinite(loyalty) ? { loyalty } : {}),
    ...(situation || {}),
  };
  return permanentFrom({ ...handCard, name: face.name || card.name, mana_cost: face.mana_cost, type_line: face.type_line, oracle_text: face.oracle_text || '',
    power: face.power, toughness: face.toughness, loyalty: face.loyalty, zone: 'battlefield' }, controller,
    Object.keys(counters).length > 0 ? { counters, ...(Number.isFinite(loyalty) ? { loyalty } : {}) } : {});
}

/** Counters the source must already have so "remove / double … from this" can resolve. */
export function sourceSituationCounters(text: string, cardName?: string): Record<string, number> | undefined {
  const lower = String(text || '').toLowerCase();
  const counters: Record<string, number> = { ...countersRemovedFromSource(lower, cardName) };
  const fromThis = /(?:from|on) (?:this|~|it)\b/.test(lower);
  // "double strike" is not "double the +1/+1 counters on this".
  const doublesOrRemovesPlusCounters = /\b(?:remove|double)\b[^.]{0,48}\+1\/\+1 counters?\b/.test(lower);
  if (fromThis && doublesOrRemovesPlusCounters) counters['+1/+1'] = Math.max(counters['+1/+1'] || 0, 2);
  return Object.keys(counters).length > 0 ? counters : undefined;
}

/** Puts those counters on a permanent that entered through the real cast path. */
export function applySourceSituationCounters(perm: any, text: string): void {
  const extra = sourceSituationCounters(text, perm?.card?.name);
  if (!extra || !perm) return;
  const counters = { ...(perm.counters || {}) };
  for (const [key, value] of Object.entries(extra)) {
    // Sunburst may already have put one counter on. The text still needs the seeded amount.
    if (!(Number(counters[key]) >= value)) counters[key] = value;
  }
  perm.counters = counters;
}

export function sweepHandCard(card: SweepCard) {
  const face = primaryFace(card);
  // Keep the Scryfall shape (DFCs have no top-level oracle_text) so the engine picks faces itself.
  return { ...card, id: SWEEP_SOURCE_CARD_ID, manaCost: card.mana_cost ?? face.mana_cost, zone: 'hand' };
}

export function fullManaPool(amount = 10) {
  return {
    W: amount, U: amount, B: amount, R: amount, G: amount, C: amount,
    white: amount, blue: amount, black: amount, red: amount, green: amount, colorless: amount,
  };
}

export function refillManaPool(state: any, playerId = SWEEP_P1): void {
  state.manaPool = state.manaPool || {};
  state.manaPool[playerId] = fullManaPool();
}

function sideBoard(pid: string, tag: string) {
  const library = Array.from({ length: 16 }, (_, i) => {
    const id = `${tag}_lib_${i}`;
    if (i % 4 === 0) return basic(id, BASICS[i % 5][0]);
    if (i % 4 === 1) return bears(id);
    if (i % 4 === 2) return bolt(id);
    return giant(id);
  }).map((card) => ({ ...card, zone: 'library' }));
  const graveyard = [bears(`${tag}_gy_0`), bolt(`${tag}_gy_1`), basic(`${tag}_gy_2`, 'Forest'), memnite(`${tag}_gy_3`)]
    .map((card) => ({ ...card, zone: 'graveyard' }));
  const hand = [basic(`${tag}_hand_0`, 'Island'), bears(`${tag}_hand_1`), bolt(`${tag}_hand_2`)].map((card) => ({ ...card, zone: 'hand' }));
  const creature = permanentFrom(pid === SWEEP_P1 ? bears(`${tag}_bf_creature`) : giant(`${tag}_bf_creature`), pid);
  // Every side has an untapped creature, an artifact creature and a noncreature artifact, an enchantment and an
  // Aura on its creature, five untapped basics plus one tapped land (for untap effects) and a planeswalker.
  const battlefield: any[] = [
    creature,
    permanentFrom(memnite(`${tag}_bf_artifact`), pid),
    permanentFrom(vanilla(`${tag}_bf_trinket`, 'Sweep Trinket', 'Artifact', { mana_cost: '{1}', cmc: 1 }), pid),
    permanentFrom(vanilla(`${tag}_bf_enchantment`, 'Sweep Enchantment', 'Enchantment'), pid),
    permanentFrom(vanilla(`${tag}_bf_aura`, 'Sweep Aura', 'Enchantment \u2014 Aura', { oracle_text: 'Enchant creature', mana_cost: '{W}', cmc: 1, colors: ['W'] }),
      pid, { attachedTo: creature.id }),
    ...BASICS.map(([name], i) => permanentFrom(basic(`${tag}_bf_land_${i}`, name), pid)),
    permanentFrom(basic(`${tag}_bf_land_tapped`, 'Plains'), pid, { tapped: true }),
    permanentFrom(vanilla(`${tag}_bf_walker`, pid === SWEEP_P2 ? 'Sweep Walker' : 'Sweep Strider', `Legendary Planeswalker \u2014 ${pid === SWEEP_P2 ? 'Sweep' : 'Strider'}`,
      { loyalty: '5' }), pid, { counters: { loyalty: 5 }, loyalty: 5 }),
  ];
  (creature as any).attachments = [`perm_${tag}_bf_aura`];
  return { library, graveyard, hand, battlefield };
}

/**
 * Resources only some cards need, seeded per card so they do not change every other card's diff:
 * energy for {E} costs, speed 4 for "Max speed" abilities, and a big creature for
 * "sacrifice a creature with power N or greater" costs.
 */
export function seedCardResourceNeeds(state: any, card: SweepCard): void {
  const text = fullOracleText(card).toLowerCase();
  if (/\{e\}|\benergy\b/.test(text)) state.energy = { ...(state.energy || {}), [SWEEP_P1]: 60 };
  if (/\bmax speed\b/.test(text)) state.speed = { ...(state.speed || {}), [SWEEP_P1]: 4 };
  const power = text.match(/sacrifice an? creature with power (\d+) or greater/);
  if (power && Array.isArray(state.battlefield)) {
    state.battlefield.push(permanentFrom(vanilla('p1_bf_fodder', 'Sweep Brute', 'Creature \u2014 Beast',
      { mana_cost: '{4}{G}', cmc: 5, power: power[1], toughness: power[1], colors: ['G'] }), SWEEP_P1));
  }
  const tapCost = text.match(new RegExp(String.raw`\btap\s+(\d+|${NUMBER_WORD_PATTERN}|x)\s+untapped\s+([a-z][a-z'-]+)`));
  if (tapCost) {
    const rawCount = tapCost[1].toLowerCase();
    const count = rawCount === 'x' ? 2 : (parseNumberWord(rawCount) ?? 1);
    const word = tapCost[2].replace(/s$/, '');
    const artifactToken = (SACRIFICE_ARTIFACT_SUBTYPES as readonly string[]).includes(word);
    const sourceCounts = new RegExp(`\\b${word}s?\\b`, 'i').test(String(card.type_line || ''));
    const already = (state.battlefield || []).filter((perm: any) => {
      if (perm?.controller !== SWEEP_P1 || perm.tapped) return false;
      if (word === 'token') return perm.isToken === true || perm.card?.isToken === true;
      return String(perm.card?.type_line || '').toLowerCase().includes(word);
    }).length;
    const need = Math.max(0, count - already - (sourceCounts ? 1 : 0));
    for (let i = 0; i < need; i += 1) {
      const title = word.charAt(0).toUpperCase() + word.slice(1);
      if (word === 'token') {
        seedCreature(state, SWEEP_P1, `p1_bf_tap_token_${i}`, 'Sweep Token', ['W'], { isToken: true }, { type_line: 'Token Creature — Soldier', isToken: true });
      } else if (artifactToken) {
        state.battlefield.push(permanentFrom(vanilla(`p1_bf_tap_${word}_${i}`, `Sweep ${title}`, `Artifact — ${title}`, { isToken: true }), SWEEP_P1, { isToken: true }));
      } else if (word === 'gate') {
        state.battlefield.push(permanentFrom(vanilla(`p1_bf_tap_gate_${i}`, 'Sweep Gate', 'Land — Gate', { oracle_text: '{T}: Add {C}.' }), SWEEP_P1));
      } else {
        seedCreature(state, SWEEP_P1, `p1_bf_tap_${word}_${i}`, `Sweep ${title}`, ['U'], {}, { type_line: `Creature — ${title}` });
      }
    }
  }
  seedCardTargetNeeds(state, text, card.name);
}

const COLOR_CODES: Array<[string, string]> = [['white', 'W'], ['blue', 'U'], ['black', 'B'], ['red', 'R'], ['green', 'G']];

function seedCreature(state: any, pid: string, id: string, name: string, colors: string[],
  extra: Record<string, unknown> = {}, cardExtra: Record<string, unknown> = {}): void {
  const cost = '{1}' + (colors.length ? colors.map((c) => '{' + c + '}').join('') : '{1}');
  state.battlefield.push(permanentFrom(vanilla(id, name, 'Creature \u2014 Soldier',
    { mana_cost: cost, cmc: 1 + Math.max(1, colors.length), power: '2', toughness: '2', colors, ...cardExtra }), pid, extra));
}

function seedHandCard(state: any, pid: string, card: any): void {
  const zone = state.zones?.[pid];
  if (!zone || !Array.isArray(zone.hand)) return;
  zone.hand.push({ ...card, zone: 'hand' });
  zone.handCount = zone.hand.length;
}

/**
 * Legal targets only some cards need, seeded per card (from its lowercased oracle text) so the
 * other cards' diffs do not change: nonbasic lands, creatures of a named color or multicolored,
 * tapped, attacking (flagged as attacking during main phase 1 so the source can still be cast),
 * entered-this-turn and token creatures, Equipment, and matching cards in the opponent's hand.
 * Planeswalkers and nonX creatures are already on the base board.
 */
export function seedCardTargetNeeds(state: any, text: string, cardName?: string): void {
  text = unfoldPrintedBracketWords(text);
  if (!Array.isArray(state.battlefield)) return;
  if (/\bnonbasic lands?\b/.test(text)) {
    for (const i of [1, 2]) {
      state.battlefield.push(permanentFrom(vanilla('p2_bf_nonbasic_' + i, 'Sweep Ruins ' + i, 'Land', { oracle_text: '{T}: Add {C}.' }), SWEEP_P2));
    }
  }
  for (const [word, code] of COLOR_CODES) {
    if (!new RegExp('\\b' + word + ' creatures?\\b').test(text)) continue;
    const title = word[0].toUpperCase() + word.slice(1);
    // The base board already has a red creature for p2 (Hill Giant) and a green one for p1 (Grizzly Bears).
    if (word !== 'red') seedCreature(state, SWEEP_P2, 'p2_bf_' + word, 'Sweep ' + title + ' Knight', [code]);
    if (word !== 'green' && new RegExp('\\b' + word + ' creatures? you control\\b').test(text)) {
      seedCreature(state, SWEEP_P1, 'p1_bf_' + word, 'Sweep ' + title + ' Squire', [code]);
    }
  }
  if (/\bmulticolou?red creatures?\b/.test(text)) seedCreature(state, SWEEP_P2, 'p2_bf_multicolored', 'Sweep Gold Knight', ['W', 'U']);
  if (/\btapped creatures?\b/.test(text)) seedCreature(state, SWEEP_P2, 'p2_bf_tapped', 'Sweep Sentry', ['R'], { tapped: true });
  if (/\battacking (?:or blocking )?creatures?\b/.test(text)) {
    seedCreature(state, SWEEP_P2, 'p2_bf_attacker', 'Sweep Raider', ['R'], { attacking: SWEEP_P1, attackedThisTurn: true });
  }
  if (/\bcolorless creatures?\b/.test(text)) {
    seedCreature(state, SWEEP_P2, 'p2_bf_colorless', 'Sweep Golem', []);
  }
  if (/\bface-down creatures?\b/.test(text)) {
    seedCreature(state, SWEEP_P2, 'p2_bf_facedown', 'Sweep Morph', [], { faceDown: true, isFaceDown: true });
  }
  if (/\bblocked creatures?\b/.test(text)) {
    seedCreature(state, SWEEP_P2, 'p2_bf_blocked', 'Sweep Blocked', ['R'], { attacking: SWEEP_P1, attackedThisTurn: true, blocked: true, blockedThisTurn: true });
  }
  if (/\bunblocked creatures?\b/.test(text)) {
    seedCreature(state, SWEEP_P2, 'p2_bf_unblocked', 'Sweep Unblocked', ['R'], { attacking: SWEEP_P1, attackedThisTurn: true });
  }
  for (const match of text.matchAll(/\b(attacking|blocking)\s+([a-z][a-z'-]+)(?:\s+or\s+([a-z][a-z'-]+))?/g)) {
    const status = match[1];
    const after = text.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 24);
    const pid = /^\s+you control\b/.test(after) ? SWEEP_P1 : SWEEP_P2;
    const words = [match[2], match[3]].filter((word) => word && word !== 'creature' && word !== 'or' && isCreatureTypeWord(word));
    words.forEach((word, index) => {
      const title = word.charAt(0).toUpperCase() + word.slice(1);
      const flags = status === 'attacking'
        ? { attacking: SWEEP_P1, attackedThisTurn: true }
        : { blocking: true, blockedThisTurn: true };
      seedCreature(state, pid, `${pid === SWEEP_P1 ? 'p1' : 'p2'}_bf_${status}_${word}_${index}`, `Sweep ${title}`, ['R'], flags, { type_line: `Creature — ${title}` });
    });
  }
  if (/\btarget\b[^.]{0,80}\bmana value x\b/.test(text)) {
    seedCreature(state, SWEEP_P2, 'p2_bf_mv1', 'Sweep Pip', [], {}, { mana_cost: '{W}', cmc: 1, colors: ['W'] });
  }
  const graveyardCard = text.match(/\btarget\s+([a-z][a-z'-]*)\s+cards?\s+from\s+your\s+graveyard/);
  if (graveyardCard && state.zones?.[SWEEP_P1]?.graveyard) {
    const word = graveyardCard[1];
    const title = word.charAt(0).toUpperCase() + word.slice(1);
    const typeLine = word === 'creature' ? 'Creature — Bear' : title;
    state.zones[SWEEP_P1].graveyard.push(vanilla('p1_gy_named', `Sweep ${title}`, typeLine, { mana_cost: '{2}', cmc: 2, zone: 'graveyard' }));
    state.zones[SWEEP_P1].graveyardCount = state.zones[SWEEP_P1].graveyard.length;
  }
  if (/\bsacrifice an enchantment\b/.test(text)) {
    state.battlefield.push(permanentFrom(vanilla('p1_bf_sac_enchant', 'Sweep Oath', 'Enchantment', { mana_cost: '{1}{W}', cmc: 2, colors: ['W'] }), SWEEP_P1));
  }
  if (/\baura swap\b|\baura card in your hand\b/.test(text)) {
    seedHandCard(state, SWEEP_P1, vanilla('p1_hand_aura', 'Sweep Hand Aura', 'Enchantment — Aura',
      { oracle_text: 'Enchant creature', mana_cost: '{W}', cmc: 1, colors: ['W'] }));
  }
  const colorSac = text.match(/\bsacrifice (?:a|an) (white|blue|black|red|green|colorless) (?:permanent|creature|artifact|enchantment|land)\b/);
  if (colorSac) {
    const code = COLOR_CODES.find(([word]) => word === colorSac[1]);
    const title = colorSac[1].charAt(0).toUpperCase() + colorSac[1].slice(1);
    seedCreature(state, SWEEP_P1, 'p1_bf_color_sac', `Sweep ${title}`, code ? [code[1]] : []);
  }
  if (/\bcreatures? that entered (?:the battlefield )?this turn\b/.test(text)) {
    seedCreature(state, SWEEP_P2, 'p2_bf_newcomer', 'Sweep Newcomer', ['R'], { enteredThisTurn: true });
  }
  const tokenCard = { type_line: 'Token Creature \u2014 Soldier', isToken: true };
  if (/\btokens? you control\b/.test(text)) seedCreature(state, SWEEP_P1, 'p1_bf_token', 'Sweep Soldier', ['W'], { isToken: true }, tokenCard);
  else if (/\btarget (?:[a-z-]+ )*token\b/.test(text)) seedCreature(state, SWEEP_P2, 'p2_bf_token', 'Sweep Soldier', ['W'], { isToken: true }, tokenCard);
  const equipment = (id: string) => vanilla(id, 'Sweep Blade', 'Artifact \u2014 Equipment',
    { mana_cost: '{1}', cmc: 1, oracle_text: 'Equipped creature gets +1/+1.\nEquip {1}' });
  if (/\btarget (?:[a-z-]+ )*equipment\b/.test(text)) state.battlefield.push(permanentFrom(equipment('p2_bf_equipment'), SWEEP_P2));
  if (/\bequipment you control\b/.test(text)) state.battlefield.push(permanentFrom(equipment('p1_bf_equipment'), SWEEP_P1));
  // Untap-target abilities need something tapped to untap. The base board only has a tapped Plains per side.
  const untapPhrase = text.match(/\buntap (?:up to \w+ )?(?:another )?target ([^.,;:]*)/);
  if (untapPhrase) {
    const noun = untapPhrase[1].split(/ (?:you|an opponent|that|with|and)\b/)[0];
    const artifact = /\bartifact|\bpermanent/.test(noun);
    const creature = /\bcreature/.test(noun);
    if (artifact && creature) {
      state.battlefield.push(permanentFrom(vanilla('p1_bf_tapped_construct', 'Sweep Tapped Construct', 'Artifact Creature \u2014 Construct',
        { mana_cost: '{2}', cmc: 2, power: '2', toughness: '2' }), SWEEP_P1, { tapped: true }));
    } else if (artifact) {
      state.battlefield.push(permanentFrom(vanilla('p1_bf_tapped_gear', 'Sweep Tapped Gear', 'Artifact', { mana_cost: '{1}', cmc: 1 }), SWEEP_P1, { tapped: true }));
    } else if (creature) {
      seedCreature(state, SWEEP_P1, 'p1_bf_tapped_creature', 'Sweep Sleeper', ['G'], { tapped: true });
    }
  }
  // "Look at / reveal the top card of target player's library; if it's a nonland card ..." needs a nonland on top
  // (the base libraries start with a basic land), so move each library's first nonland card to the top.
  if (/\btop card of (?:target|each) player's library\b/.test(text) && /\bnonland\b/.test(text)) {
    for (const pid of [SWEEP_P1, SWEEP_P2]) {
      const library = state.zones?.[pid]?.library;
      if (!Array.isArray(library)) continue;
      const index = library.findIndex((c: any) => !/\bland\b/i.test(String(c?.type_line || '')));
      if (index > 0) library.unshift(...library.splice(index, 1));
    }
  }
  const handPick = text.match(/\bchoose an? ([a-z ,]+?) card from (?:it|their hand|that player's hand)/);
  if (handPick) {
    const words = handPick[1];
    if (/\bspirit\b/.test(words)) seedHandCard(state, SWEEP_P2, vanilla('p2_hand_spirit', 'Sweep Spirit', 'Creature \u2014 Spirit', { mana_cost: '{1}{U}', cmc: 2, power: '1', toughness: '1', colors: ['U'] }));
    if (/\barcane\b/.test(words)) seedHandCard(state, SWEEP_P2, vanilla('p2_hand_arcane', 'Sweep Rite', 'Instant \u2014 Arcane', { mana_cost: '{U}', cmc: 1, colors: ['U'], oracle_text: 'Draw a card.' }));
    if (/\bartifact\b/.test(words)) seedHandCard(state, SWEEP_P2, vanilla('p2_hand_artifact', 'Sweep Bauble', 'Artifact', { mana_cost: '{1}', cmc: 1 }));
    if (/\benchantment\b/.test(words)) seedHandCard(state, SWEEP_P2, vanilla('p2_hand_enchantment', 'Sweep Charm', 'Enchantment', { mana_cost: '{1}{W}', cmc: 2, colors: ['W'] }));
  }
  seedSituationBoards(state, text);
  seedKeywordBoardNeeds(state, text, cardName);
}

function placeSituationPermanent(state: any, pid: string, id: string, name: string, typeLine: string,
  extra: Record<string, unknown> = {}, cardExtra: Record<string, unknown> = {}): void {
  if (!Array.isArray(state.battlefield)) return;
  if (state.battlefield.some((perm: any) => perm?.id === `perm_${id}`)) return;
  const power = String(cardExtra.power ?? '2');
  state.battlefield.push(permanentFrom(vanilla(id, name, typeLine, {
    mana_cost: '{2}', cmc: 2, power, toughness: String(cardExtra.toughness ?? power),
    colors: pid === SWEEP_P1 ? ['G'] : ['R'], ...cardExtra,
  }), pid, extra));
}

function zonePile(state: any, pid: string, key: 'exile' | 'hand'): any[] {
  state.zones = state.zones || {};
  const zone = state.zones[pid] || (state.zones[pid] = {});
  if (!Array.isArray(zone[key])) zone[key] = [];
  return zone[key];
}

/**
 * Objects the base board does not have, added only when this card's text asks for them:
 * flying, blocking, a creature type, legendary, power, counters, an exiled card, crew
 * power, coven, formidable, metalcraft, and an opponent with more lands.
 */
export function seedSituationBoards(state: any, text: string): void {
  const lower = String(text || '').toLowerCase();
  if (!Array.isArray(state.battlefield)) return;

  if (/\bwith flying\b|\bflying creatures?\b|\bcreature with flying\b/.test(lower)) {
    const you = /\bflying creatures? you control\b|\bcreature with flying you control\b|\bcreatures? you control with flying\b/.test(lower);
    placeSituationPermanent(state, you ? SWEEP_P1 : SWEEP_P2, `${you ? 'p1' : 'p2'}_bf_flying`, 'Sweep Falcon',
      'Creature — Bird', {}, { keywords: ['flying'], oracle_text: 'Flying', power: '2', toughness: '2' });
  }
  if (/\bblocking creatures?\b/.test(lower)) {
    placeSituationPermanent(state, SWEEP_P2, 'p2_bf_blocker', 'Sweep Blocker', 'Creature — Soldier',
      { blocking: true, blockedThisTurn: true });
  }
  if (/\blegendary creatures?\b|\btarget legendary\b/.test(lower)) {
    const you = /\blegendary creatures? you control\b/.test(lower);
    placeSituationPermanent(state, you ? SWEEP_P1 : SWEEP_P2, `${you ? 'p1' : 'p2'}_bf_legend`, 'Sweep Legend',
      'Legendary Creature — Human');
  }
  const power = lower.match(/\bwith power (\d+) or (?:greater|more)\b/);
  if (power && /\btarget\b/.test(lower)) {
    placeSituationPermanent(state, SWEEP_P2, `p2_bf_power_${power[1]}`, 'Sweep Brute', 'Creature — Beast',
      {}, { power: power[1], toughness: power[1] });
  }
  const crew = lower.match(/\bcrew (\d+)\b/);
  if (crew) {
    placeSituationPermanent(state, SWEEP_P1, 'p1_bf_crew', 'Sweep Ox', 'Creature — Ox',
      {}, { power: crew[1], toughness: crew[1] });
  }
  if (/\bcoven\b|\bdifferent powers\b/.test(lower)) {
    placeSituationPermanent(state, SWEEP_P1, 'p1_bf_coven', 'Sweep Elder', 'Creature — Human', {}, { power: '4', toughness: '4' });
  }
  if (/\bformidable\b|\btotal power \d+ or greater\b/.test(lower)) {
    const total = lower.match(/\btotal power (\d+) or greater\b/);
    const amount = total?.[1] || '8';
    placeSituationPermanent(state, SWEEP_P1, 'p1_bf_formidable', 'Sweep Herd', 'Creature — Beast', {}, { power: amount, toughness: amount });
  }
  if (/\bmetalcraft\b/.test(lower)) {
    placeSituationPermanent(state, SWEEP_P1, 'p1_bf_metal', 'Sweep Ingot', 'Artifact');
  }
  if (/\bopponent controls more lands\b/.test(lower)) {
    placeSituationPermanent(state, SWEEP_P2, 'p2_bf_extra_land', 'Sweep Mesa', 'Land', {}, { oracle_text: '{T}: Add {C}.' });
  }
  if (/\+1\/\+1 counters?\b/.test(lower) && /\b(?:double|with a \+1\/\+1 counter|counters on target)\b/.test(lower)) {
    const you = /\byou control\b/.test(lower);
    placeSituationPermanent(state, you ? SWEEP_P1 : SWEEP_P2, `${you ? 'p1' : 'p2'}_bf_plus`, 'Sweep Marked',
      'Creature — Soldier', { counters: { '+1/+1': 2 } });
  }
  const oil = /\boil counters?\b/.test(lower) && /\b(?:remove|with an oil counter)\b/.test(lower);
  const charge = /\bcharge counters?\b/.test(lower) && /\b(?:remove|with a charge counter)\b/.test(lower);
  if (oil || charge) {
    const key = oil ? 'oil' : 'charge';
    placeSituationPermanent(state, SWEEP_P1, `p1_bf_${key}`, 'Sweep Engine', 'Artifact', { counters: { [key]: 2 } });
  }
  if (/\b(?:in exile|from exile|exiled cards?|cards? exiled)\b/.test(lower)) {
    for (const pid of [SWEEP_P1, SWEEP_P2]) {
      const exile = zonePile(state, pid, 'exile');
      exile.push(vanilla(`${pid}_ex_creature`, 'Sweep Exile Bear', 'Creature — Bear', { power: '2', toughness: '2', zone: 'exile' }));
      exile.push(vanilla(`${pid}_ex_instant`, 'Sweep Exile Spark', 'Instant', { mana_cost: '{R}', cmc: 1, zone: 'exile' }));
      state.zones[pid].exileCount = exile.length;
    }
  }

  const kinds = new Map<string, string>();
  const remember = (word: string, controller: string) => {
    const normalized = normalizeCreatureTypeWord(word);
    if (!normalized || !isCreatureTypeWord(normalized)) return;
    if (!kinds.has(normalized)) kinds.set(normalized, controller);
  };
  for (const match of lower.matchAll(/\bsacrifice (?:a|an) ([a-z][a-z'-]*)\b/g)) remember(match[1], SWEEP_P1);
  for (const match of lower.matchAll(/\btarget ((?:[a-z][a-z'-]+)(?:\s*,\s*[a-z][a-z'-]+)*(?:\s*,?\s+or\s+[a-z][a-z'-]+)?)/g)) {
    const after = lower.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 24);
    const you = /^\s+you control\b/.test(after);
    for (const word of match[1].split(/,|\bor\b/)) remember(word.trim(), you ? SWEEP_P1 : SWEEP_P2);
  }
  let seeded = 0;
  for (const [subtype, controller] of kinds) {
    if (seeded >= 6) break;
    seeded += 1;
    const title = subtype.charAt(0).toUpperCase() + subtype.slice(1);
    placeSituationPermanent(state, controller, `${controller}_bf_kind_${subtype}`, `Sweep ${title}`, `Creature — ${title}`);
  }
}

const QUALIFIED_SPELL_COLOR: Record<string, string> = {
  white: '{W}', blue: '{U}', black: '{B}', red: '{R}', green: '{G}',
};

/** One spell that satisfies "target green/colorless/non-Faerie spell", so a qualified counter has a legal target. */
function seedOneQualifiedSpell(state: any, lower: string): boolean {
  const match = lower.match(/\btarget\s+((?:non-)?[a-z]+(?:\s+(?:or\s+)?(?:non-)?[a-z]+){0,3})\s+spell\b/);
  if (!match) return false;
  const words = match[1].split(/\s+or\s+/)[0].split(/\s+/).filter((word) => word && word !== 'or');
  if (words.length === 0) return false;
  const colorWord = words.find((word) => QUALIFIED_SPELL_COLOR[word]);
  const colorless = words.includes('colorless');
  const multicolored = words.includes('multicolored');
  const creature = words.includes('creature') && !words.includes('noncreature');
  const artifact = words.includes('artifact');
  const subtype = words.find((word) =>
    !QUALIFIED_SPELL_COLOR[word]
    && !['colorless', 'multicolored', 'creature', 'noncreature', 'artifact', 'enchantment', 'instant', 'sorcery', 'planeswalker'].includes(word)
    && !word.startsWith('non'),
  );
  let typeLine = 'Instant';
  if (words.includes('sorcery') && !words.includes('instant')) typeLine = 'Sorcery';
  else if (words.includes('enchantment')) typeLine = 'Enchantment';
  else if (words.includes('planeswalker')) typeLine = 'Planeswalker';
  else if (creature) typeLine = 'Creature — Bear';
  else if (artifact) typeLine = 'Artifact';
  if (subtype) {
    const title = subtype.charAt(0).toUpperCase() + subtype.slice(1);
    typeLine = typeLine.includes('—') ? typeLine.replace('Bear', title) : `${typeLine} — ${title}`;
  }
  const controller = /\byou control\b/.test(lower) && !/\bopponent controls\b/.test(lower) ? SWEEP_P1 : SWEEP_P2;
  const item = {
    id: `sweep_stack_qualified_${controller}`,
    type: 'spell',
    controller,
    canBeCountered: true,
    card: {
      id: `sweep_stack_qualified_${controller}_card`,
      name: colorless ? 'Sweep Relic' : creature ? 'Sweep Cub' : 'Sweep Spark',
      type_line: typeLine,
      mana_cost: withSeedXMana(colorless ? '{1}' : multicolored ? '{W}{U}' : colorWord ? QUALIFIED_SPELL_COLOR[colorWord] : '{R}', lower),
      cmc: multicolored ? 2 : 1,
    },
  };
  if (!state.stack.some((entry: any) => entry?.id === item.id)) state.stack.push(item);
  return true;
}

function withSeedXMana(cost: string, lower: string): string {
  if (!/\{x\}/.test(lower) || !/mana cost/.test(lower) || /\{x\}/i.test(cost)) return cost;
  return `{X}${cost}`;
}

/** "with a single target" and "that targets you" are only legal when the spell already has that target. */
function seededSpellFields(lower: string): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (/\b(?:with a single target|targets only a single|targets you)\b/.test(lower)) {
    fields.targets = [{ id: SWEEP_P1, type: 'player' }];
  }
  if (/\bwasn'?t cast\b|\bwas not cast\b/.test(lower)) {
    fields.wasCast = false;
    fields.isCopy = true;
  }
  return fields;
}

/** A spell (and, when the text asks, an ability) on the stack for counter and copy effects. */
export function seedSituationStack(state: any, text: string): void {
  const lower = String(text || '').toLowerCase();
  if (!/\btarget (?:[a-z-]+ )*(?:spell|activated ability|triggered ability|ability)\b/.test(lower)) return;
  if (!Array.isArray(state.stack)) state.stack = [];
  const you = /\byou control\b/.test(lower);
  const opponent = /\bopponent controls\b/.test(lower);
  const controllers = you && !opponent ? [SWEEP_P1] : opponent && !you ? [SWEEP_P2] : [SWEEP_P1, SWEEP_P2];
  const creatureSpell = /\bcreature spell\b/.test(lower);
  const noncreature = /\bnoncreature spell\b/.test(lower);
  const instantOrSorcery = /\binstant\b|\bsorcery\b/.test(lower);
  const anySpell = /\btarget spell\b/.test(lower);
  const mentionsSpell = /\bspell\b/.test(lower);
  const wantsInstant = mentionsSpell && (instantOrSorcery || noncreature || anySpell || !creatureSpell);
  const wantsCreature = creatureSpell || (anySpell && !instantOrSorcery && !noncreature);
  const wantsAbility = /\bability\b/.test(lower);
  const chosenTarget = seededSpellFields(lower);
  const abilityController = you && !opponent ? SWEEP_P1 : SWEEP_P2;
  const abilityKind = /\btriggered abilit/.test(lower) && !/\bactivated abilit/.test(lower)
    ? 'triggered_ability'
    : /\bactivated abilit/.test(lower) && !/\btriggered abilit/.test(lower)
      ? 'activated_ability'
      : 'ability';
  const push = (item: any) => {
    const stamped = { ...item, ...chosenTarget };
    if (stamped.card?.mana_cost) stamped.card = { ...stamped.card, mana_cost: withSeedXMana(String(stamped.card.mana_cost), lower) };
    if (!state.stack.some((entry: any) => entry?.id === stamped.id)) state.stack.push(stamped);
  };
  const pushAbility = () => push({
    id: 'sweep_stack_ability', type: abilityKind, controller: abilityController, isManaAbility: false,
    sourceName: 'Sweep Trinket', description: 'Draw a card.',
  });
  if (seedOneQualifiedSpell(state, lower)) {
    if (chosenTarget.targets) {
      for (const entry of state.stack) {
        if (!Array.isArray(entry?.targets) || entry.targets.length === 0) entry.targets = chosenTarget.targets;
      }
    }
    if (wantsAbility) pushAbility();
    return;
  }
  if (wantsInstant) {
    for (const pid of controllers) {
      push({
        id: `sweep_stack_instant_${pid}`, type: 'spell', controller: pid, canBeCountered: true,
        card: { id: `sweep_stack_instant_${pid}_card`, name: 'Sweep Spark', type_line: 'Instant', mana_cost: '{R}', cmc: 1 },
      });
    }
  }
  if (wantsCreature) {
    push({
      id: 'sweep_stack_creature', type: 'spell', controller: controllers[0], canBeCountered: true,
      card: { id: 'sweep_stack_creature_card', name: 'Sweep Cub', type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2' },
    });
  }
  if (wantsAbility) pushAbility();
}

/** Seeds the board. The swept card goes to p1's hand unless `placeOnBattlefield` is set. */
export function seedSweepBoard(game: any, card: SweepCard, options: { placeOnBattlefield?: boolean } = {}): void {
  const p1 = sideBoard(SWEEP_P1, 'p1');
  const p2 = sideBoard(SWEEP_P2, 'p2');
  const handCard = sweepHandCard(card);
  const p1Hand = options.placeOnBattlefield ? p1.hand : [handCard, ...p1.hand];
  const battlefield = [...p1.battlefield, ...p2.battlefield];
  if (options.placeOnBattlefield) battlefield.push(sourcePermanent(card) as any);
  const zone = (side: ReturnType<typeof sideBoard>, hand: any[]) => ({
    hand, handCount: hand.length,
    library: side.library, libraryCount: side.library.length,
    graveyard: side.graveyard, graveyardCount: side.graveyard.length,
    exile: [], exileCount: 0,
  });
  Object.assign(game.state, {
    players: [
      { id: SWEEP_P1, name: 'Sweep P1', spectator: false, life: 40, isAI: false },
      { id: SWEEP_P2, name: 'Sweep P2', spectator: false, life: 40, isAI: false },
    ],
    startingLife: 40,
    life: { [SWEEP_P1]: 40, [SWEEP_P2]: 40 },
    phase: 'precombatMain',
    step: 'MAIN1',
    turnPlayer: SWEEP_P1,
    activePlayer: SWEEP_P1,
    priority: SWEEP_P1,
    turnNumber: 3,
    stack: [],
    landsPlayedThisTurn: { [SWEEP_P1]: 0, [SWEEP_P2]: 0 },
    manaPool: { [SWEEP_P1]: fullManaPool(), [SWEEP_P2]: fullManaPool(0) },
    battlefield,
    zones: { [SWEEP_P1]: zone(p1, p1Hand), [SWEEP_P2]: zone(p2, p2.hand) },
  });
  seedCardResourceNeeds(game.state, card);
  game.libraries = game.libraries || new Map();
  game.libraries.set(SWEEP_P1, p1.library);
  game.libraries.set(SWEEP_P2, p2.library);
}
