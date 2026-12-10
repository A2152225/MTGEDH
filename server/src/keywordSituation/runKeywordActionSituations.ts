/**
 * One board per keyword action (CR 701). Each row names the action, the sentence
 * a card would print, and the outcome that sentence must produce.
 *
 * A miss is that action. A step that applies without the outcome is a miss, the
 * same way incubate used to create a token and drop the +1/+1 counter.
 *
 * Keyword abilities that already have a board are listed in keywordAbilityBoards.ts.
 * Bug hunting runs both through `npm run keyword:situations`.
 */
import { applyOracleIRStepsToGameState } from '../../../rules-engine/src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../../../rules-engine/src/oracleIRParser.js';
import { buildEffectProgramFromOracleIR } from '../../../rules-engine/src/effectProgram.js';
import { COMPREHENSIVE_RULES_KEYWORD_ACTIONS } from '../../../rules-engine/src/comprehensiveRulesKeywordAbilities.js';

export type KeywordSituationResult = {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
};

type Board = any;

function card(id: string, name: string, typeLine: string, extra: Record<string, unknown> = {}) {
  return { id, name, type_line: typeLine, oracle_text: '', manaValue: extra.manaValue ?? 1, ...extra };
}

function creature(id: string, controller: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    controller,
    owner: controller,
    tapped: Boolean(extra.tapped),
    ...(extra.damage != null ? { damage: extra.damage } : {}),
    summoningSickness: false,
    counters: extra.counters || {},
    basePower: extra.basePower ?? 2,
    baseToughness: extra.baseToughness ?? 2,
    isToken: Boolean(extra.isToken),
    card: {
      id: `${id}_card`,
      name,
      type_line: extra.typeLine || 'Creature — Soldier',
      oracle_text: '',
      power: String(extra.basePower ?? 2),
      toughness: String(extra.baseToughness ?? 2),
    },
  };
}

export function keywordActionBoard(): Board {
  const library = [
    card('top', 'Forest', 'Basic Land — Forest', { manaValue: 0 }),
    card('mid', 'Grizzly Bears', 'Creature — Bear', { manaValue: 2 }),
    card('bot', 'Lightning Bolt', 'Instant', { manaValue: 1 }),
    card('deep', 'Plains', 'Basic Land — Plains', { manaValue: 0 }),
  ];
  const p1 = {
    id: 'p1', name: 'P1', life: 40,
    library: library.map((entry) => ({ ...entry })),
    hand: [card('hand1', 'Shock', 'Instant')],
    graveyard: [card('gy1', 'Divination', 'Sorcery', { manaValue: 3 })],
    exile: [] as any[],
    sideboard: [] as any[],
    attractionDeck: [] as any[],
    contraptionDeck: [card('con1', 'Widget', 'Artifact — Contraption', { manaValue: 0 })],
  };
  const p2 = {
    id: 'p2', name: 'P2', life: 20,
    library: [card('p2a', 'Island', 'Basic Land — Island', { manaValue: 0 }), card('p2b', 'Opt', 'Instant', { manaValue: 1 })],
    hand: [card('p2hand', 'Think', 'Instant')],
    graveyard: [] as any[],
    exile: [] as any[],
  };
  return {
    id: 'keyword-action-board',
    players: [p1, p2],
    battlefield: [
      creature('src', 'p1', 'Source'),
      creature('ally', 'p1', 'Ally', { counters: { '+1/+1': 1 }, basePower: 0, baseToughness: 1, typeLine: 'Creature — Dragon' }),
      creature('foe', 'p2', 'Foe', { tapped: true, damage: 4 }),
      creature('soldier', 'p1', 'Soldier', { isToken: true, basePower: 4, baseToughness: 4 }),
      {
        id: 'land', controller: 'p1', owner: 'p1', tapped: false,
        card: { id: 'land_card', name: 'Forest', type_line: 'Basic Land — Forest', oracle_text: '' },
      },
    ],
    stack: [{ id: 'spell1', type: 'spell', controller: 'p2', card: card('spellcard', 'Shock', 'Instant') }],
    turnPlayer: 'p1',
    priority: 'p1',
    phase: 'main1',
    houseRules: { enablePlanechase: true },
    planarDeckFaceDown: [card('plane1', 'The Aether Flues', 'Plane — Iquatana', { manaValue: 0 })],
    ongoingSchemes: [{ id: 'src', name: 'Source', type_line: 'Ongoing Scheme' }],
    schemeDeck: [] as any[],
  };
}

function player(state: Board, id: string) {
  return (state.players || []).find((entry: any) => entry.id === id);
}

function perm(state: Board, id: string) {
  return (state.battlefield || []).find((entry: any) => entry.id === id);
}

function gaps(result: any): string[] {
  return (result.automationGaps || []).map((gap: any) => String(gap.reasonCode || gap.classification || ''));
}

function chose(result: any): boolean {
  return gaps(result).includes('player_choice_required');
}

function runText(text: string, ctx: Record<string, unknown> = {}, allowOptional = false) {
  const state = keywordActionBoard();
  const steps = parseOracleTextToIR(text, 'Keyword Probe').abilities.flatMap((ability: any) => ability.steps || []);
  const result = applyOracleIRStepsToGameState(state, steps, {
    controllerId: 'p1',
    sourceId: 'src',
    sourceName: 'Source',
    targetPermanentId: 'foe',
    targetCreatureId: 'foe',
    targetPlayerId: 'p2',
    ...ctx,
  }, { allowOptional });
  return { result, steps };
}

type ActionCase = {
  readonly name: string;
  readonly text: string;
  readonly ctx?: Record<string, unknown>;
  readonly allowOptional?: boolean;
  readonly check: (result: any) => string | null;
};

function tokenNamed(state: Board, pattern: RegExp) {
  return (state.battlefield || []).filter((entry: any) => pattern.test(String(entry?.card?.name || '')));
}

const ACTION_CASES: readonly ActionCase[] = [
  { name: 'mill', text: 'Mill two cards.', check: ({ result }) => {
    const p1 = player(result.state, 'p1');
    return p1.library.length === 2 && p1.graveyard.length === 3 && gaps(result).length === 0 ? null : `library ${p1.library.length} graveyard ${p1.graveyard.length}`;
  } },
  { name: 'scry', text: 'Scry 1.', check: ({ result }) => chose(result) ? null : 'scry did not ask for an order' },
  { name: 'surveil', text: 'Surveil 1.', check: ({ result }) => chose(result) ? null : 'surveil did not ask for an order' },
  { name: 'fateseal', text: 'Fateseal 1.', check: () => null },
  { name: 'incubate', text: 'Incubate 1. (Create an Incubator token with a +1/+1 counter on it and "{2}: Transform this token." It transforms into a 0/0 Phyrexian artifact creature.)', check: ({ result }) => {
    const tokens = tokenNamed(result.state, /incubator/i);
    return tokens.length === 1 && Number(tokens[0]?.counters?.['+1/+1'] || 0) === 1 ? null : `incubator counters ${JSON.stringify(tokens[0]?.counters)}`;
  } },
  { name: 'investigate', text: 'Investigate.', check: ({ result }) => tokenNamed(result.state, /^Clue$/i).length === 1 ? null : 'no Clue token' },
  { name: 'proliferate', text: 'Proliferate.', check: ({ result }) => Number(perm(result.state, 'ally')?.counters?.['+1/+1'] || 0) === 2 ? null : 'ally counter was not proliferated' },
  { name: 'amass', text: 'Amass Zombies 1.', check: ({ result }) => {
    const army = tokenNamed(result.state, /army/i)[0];
    return army && Number(army.counters?.['+1/+1'] || 0) === 1 ? null : 'no Army with a +1/+1 counter';
  } },
  { name: 'adapt', text: 'Adapt 2.', check: ({ result }) => Number(perm(result.state, 'src')?.counters?.['+1/+1'] || 0) === 2 ? null : 'source did not adapt' },
  { name: 'goad', text: 'Goad target creature.', check: ({ result }) => (perm(result.state, 'foe')?.goadedBy || []).includes('p1') ? null : 'foe was not goaded' },
  { name: 'destroy', text: "Destroy target creature you don't control.", check: ({ result }) => perm(result.state, 'foe') ? 'foe still on the battlefield' : null },
  { name: 'exile', text: "Exile target creature you don't control.", check: ({ result }) => perm(result.state, 'foe') ? 'foe still on the battlefield' : null },
  { name: 'tap', text: 'Tap target creature.', ctx: { targetPermanentId: 'ally', targetCreatureId: 'ally' }, check: ({ result }) => perm(result.state, 'ally')?.tapped === true ? null : 'ally was not tapped' },
  { name: 'untap', text: 'Untap target creature.', check: ({ result }) => perm(result.state, 'foe')?.tapped === false ? null : 'foe stayed tapped' },
  { name: 'sacrifice', text: 'Sacrifice a creature.', check: ({ result }) => chose(result) ? null : 'sacrifice did not ask which creature' },
  { name: 'discard', text: 'Discard a card.', check: ({ result }) => {
    const p1 = player(result.state, 'p1');
    return p1.hand.length === 0 && p1.graveyard.length === 2 ? null : `hand ${p1.hand.length}`;
  } },
  { name: 'manifest', text: 'Manifest the top card of your library.', check: ({ result }) => {
    const facedown = (result.state.battlefield || []).filter((entry: any) => entry.isFaceDown === true);
    const p1 = player(result.state, 'p1');
    return p1.library.length === 3 && facedown.length >= 1 ? null : `library ${p1.library.length} facedown ${facedown.length}`;
  } },
  { name: 'cloak', text: 'Cloak the top card of your library.', check: ({ result }) => {
    const facedown = (result.state.battlefield || []).filter((entry: any) => entry.isFaceDown === true && entry.card?.wardCost === '{2}');
    return player(result.state, 'p1').library.length === 3 && facedown.length >= 1 ? null : 'cloak did not put a face-down creature with ward in';
  } },
  { name: 'populate', text: 'Populate.', check: ({ result }) => tokenNamed(result.state, /^Soldier$/i).length >= 2 ? null : 'populate did not copy the Soldier token' },
  { name: 'connive', text: 'This creature connives.', check: ({ result }) => {
    const p1 = player(result.state, 'p1');
    return chose(result) && p1.library.length === 3 && p1.hand.length === 2 ? null : 'connive did not draw and then ask';
  } },
  { name: 'bolster', text: 'Bolster 1.', check: ({ result }) => Number(perm(result.state, 'ally')?.counters?.['+1/+1'] || 0) === 2 ? null : 'least-power creature was not bolstered' },
  { name: 'support', text: 'Support 1.', ctx: { targetPermanentId: 'ally', targetCreatureId: 'ally' }, check: ({ result }) => Number(perm(result.state, 'ally')?.counters?.['+1/+1'] || 0) === 2 ? null : 'supported creature gained no counter' },
  { name: 'detain', text: "Detain target creature you don't control.", check: ({ result }) => {
    const effects = perm(result.state, 'foe')?.temporaryEffects || [];
    return effects.some((effect: any) => /can't attack/i.test(String(effect?.description || ''))) ? null : 'detain did not stop the creature attacking';
  } },
  { name: 'exert', text: 'Exert this creature.', check: ({ result }) => {
    const effects = perm(result.state, 'src')?.temporaryEffects || [];
    return effects.some((effect: any) => /doesn't untap/i.test(String(effect?.description || ''))) ? null : 'exert did not skip the next untap';
  } },
  { name: 'suspect', text: 'Suspect this creature.', check: ({ result }) => perm(result.state, 'src')?.isSuspected === true ? null : 'source was not suspected' },
  { name: 'regenerate', text: 'Regenerate this creature.', check: ({ result }) => (result.state.regenerationShields || []).length >= 1 ? null : 'no regeneration shield' },
  { name: 'explore', text: 'It explores.', check: ({ result }) => player(result.state, 'p1').hand.some((entry: any) => entry.id === 'top') ? null : 'explore did not put the land into the hand' },
  { name: 'learn', text: 'Learn.', allowOptional: true, check: ({ result }) => player(result.state, 'p1').graveyard.some((entry: any) => entry.id === 'hand1') ? null : 'learn did not discard the card in hand' },
  { name: 'discover', text: 'Discover 3.', check: ({ result }) => player(result.state, 'p1').exile.some((entry: any) => entry.name === 'Grizzly Bears') ? null : 'discover did not exile the nonland' },
  { name: 'manifest dread', text: 'Manifest dread.', check: ({ result }) => {
    const p1 = player(result.state, 'p1');
    const facedown = (result.state.battlefield || []).some((entry: any) => entry.isFaceDown === true);
    return p1.graveyard.length >= 2 && facedown ? null : 'manifest dread did not graveyard one card and manifest the other';
  } },
  { name: 'the ring tempts you', text: 'The Ring tempts you.', check: ({ result }) => chose(result) ? null : 'the ring did not ask which creature it tempts' },
  { name: 'venture into the dungeon', text: 'Venture into the dungeon.', check: ({ result }) => chose(result) || result.state.dungeon ? null : 'venture did not start a dungeon choice' },
  { name: 'collect evidence', text: 'Collect evidence 3.', check: ({ result }) => {
    const p1 = player(result.state, 'p1');
    return p1.graveyard.length === 0 && p1.exile.some((entry: any) => entry.id === 'gy1') ? null : 'evidence card was not exiled';
  } },
  { name: 'forage', text: 'Forage.', check: ({ result }) => chose(result) ? null : 'forage did not ask' },
  { name: 'endure', text: 'Endure 1.', check: ({ result }) => chose(result) ? null : 'endure did not ask' },
  { name: 'time travel', text: 'Time travel.', check: ({ result }) => gaps(result).length === 0 ? null : 'time travel with nothing to remove was a gap' },
  { name: 'create', text: 'Create a Treasure token.', check: ({ result }) => tokenNamed(result.state, /^Treasure$/i).length >= 1 ? null : 'no Treasure' },
  { name: 'fight', text: "Target creature you control fights target creature you don't control.", check: ({ result }) => {
    const src = Number(perm(result.state, 'src')?.damage || 0);
    const foe = Number(perm(result.state, 'foe')?.damage || 0);
    return src > 0 && foe > 0 ? null : `damage src ${src} foe ${foe}`;
  } },
  { name: 'clash', text: 'Clash with an opponent.', check: ({ result }) => chose(result) ? null : 'clash did not ask where the revealed cards go' },
  { name: 'shuffle', text: 'Shuffle your library.', check: ({ result }) => gaps(result).length === 0 && player(result.state, 'p1').library.length === 4 ? null : 'shuffle dropped cards' },
  { name: 'reveal', text: 'Reveal the top card of your library.', check: ({ result }) => gaps(result).length === 0 && player(result.state, 'p1').library.length === 4 ? null : 'reveal moved the top card' },
  { name: 'search', text: 'Search your library for a basic land card, reveal it, put it into your hand, then shuffle.', check: ({ result }) => chose(result) ? null : 'search did not ask which land' },
  { name: 'monstrosity', text: 'Monstrosity 2.', check: ({ result }) => Number(perm(result.state, 'src')?.counters?.['+1/+1'] || 0) === 2 ? null : 'monstrosity added no counters' },
  { name: 'transform', text: 'Transform this creature.', check: ({ result }) => perm(result.state, 'src') && gaps(result).length === 0 ? null : 'transform of a single-faced creature became a gap' },
  { name: 'convert', text: 'Convert this creature.', check: ({ result }) => perm(result.state, 'src') && gaps(result).length === 0 ? null : 'convert of a single-faced creature became a gap' },
  { name: 'double', text: "Double target player's life total.", ctx: { targetPlayerId: 'p1' }, check: ({ result }) => player(result.state, 'p1').life === 80 ? null : `life ${player(result.state, 'p1').life}` },
  { name: 'triple', text: "Triple target player's life total.", ctx: { targetPlayerId: 'p1' }, check: ({ result }) => player(result.state, 'p1').life === 120 ? null : `life ${player(result.state, 'p1').life} gaps ${gaps(result).join(',')}` },
  { name: 'exchange', text: 'Exchange life totals with target opponent.', check: ({ result }) => {
    const p1 = player(result.state, 'p1').life;
    const p2 = player(result.state, 'p2').life;
    return p1 === 20 && p2 === 40 ? null : `life p1 ${p1} p2 ${p2}`;
  } },
  { name: 'counter', text: 'Counter target spell.', check: ({ result }) => (result.state.stack || []).length === 0 ? null : 'spell stayed on the stack' },
  { name: 'attach', text: 'Attach this permanent to target creature you control.', check: ({ result }) => chose(result) ? null : 'attach did not ask which creature' },
  { name: 'behold', text: 'Behold a Dragon.', check: ({ result }) => String(result.state.beheldQuality || '').toLowerCase() === 'dragon' ? null : 'no Dragon was beheld' },
  { name: 'blight', text: 'Blight 1.', check: ({ result }) => chose(result) ? null : 'blight did not ask which creature' },
  { name: 'recruit', text: 'Recruit.', check: ({ result }) => {
    const p1 = player(result.state, 'p1');
    return chose(result) && p1.library.length === 3 && p1.hand.length === 2 ? null : 'recruit did not draw and then ask which card to discard';
  } },
  { name: 'heal', text: 'Heal 3 damage from target creature.', check: ({ result }) => Number(perm(result.state, 'foe')?.damage) === 1 ? null : `foe damage ${perm(result.state, 'foe')?.damage}` },
  { name: 'assemble', text: 'Assemble a contraption.', check: ({ result }) => {
    const assembled = (result.state.battlefield || []).some((entry: any) => /contraption/i.test(String(entry?.card?.type_line || entry?.card?.name || '')));
    return assembled ? null : 'assemble did not put a Contraption in';
  } },
  { name: 'planeswalk', text: 'Planeswalk.', check: ({ result }) => result.state.currentPlane?.name === 'The Aether Flues' ? null : 'planeswalk did not turn up the next plane' },
  { name: 'set in motion', text: 'Set this scheme in motion.', check: ({ result }) => result.appliedSteps.some((step: any) => step.kind === 'set_in_motion') ? null : 'scheme was not set in motion' },
  { name: 'abandon', text: 'Abandon this scheme.', check: ({ result }) => (
    (result.state.ongoingSchemes || []).length === 0 && (result.state.schemeDeck || []).length === 1
  ) ? null : 'scheme was not abandoned onto the scheme deck' },
  { name: 'airbend', text: 'Airbend target creature.', check: ({ result }) => perm(result.state, 'foe') ? 'foe stayed on the battlefield' : null },
  { name: 'earthbend', text: 'Earthbend 2.', ctx: { targetPermanentId: 'land', targetCreatureId: 'land' }, check: ({ result }) => {
    const land = perm(result.state, 'land');
    return Number(land?.counters?.['+1/+1'] || 0) === 2 ? null : `land counters ${JSON.stringify(land?.counters)}`;
  } },
  { name: 'waterbend', text: 'Waterbend {1}.', check: ({ result }) => chose(result) ? null : 'waterbend did not ask which permanent pays for {1}' },
  { name: 'harness', text: 'Harness this permanent.', check: ({ result }) => perm(result.state, 'src')?.harnessed === true ? null : 'source was not harnessed' },
  { name: 'empower jace', text: 'Empower Jace 1.', check: ({ result }) => tokenNamed(result.state, /jace/i).some((entry: any) => Number(entry.counters?.loyalty || entry.loyalty || 0) >= 1) ? null : 'no Jace token with loyalty' },
  { name: 'assimilate', text: 'Assimilate target creature.', check: ({ result }) => {
    const foe = perm(result.state, 'foe');
    const borg = /borg/i.test(String(foe?.card?.type_line || ''));
    return foe?.controller === 'p1' && Number(foe?.counters?.['+1/+1'] || 0) >= 1 && borg ? null : 'target was not assimilated';
  } },
  { name: 'open an attraction', text: 'Open an Attraction.', check: ({ result }) => gaps(result).length === 0 ? null : 'opening an empty Attraction deck was a gap' },
  { name: 'roll to visit your attractions', text: 'Roll to visit your Attractions.', check: ({ result }) => gaps(result).length === 0 ? null : 'visiting with no Attractions was a gap' },
  { name: 'face a villainous choice', text: 'You face a villainous choice — You gain 1 life, or you draw a card.', check: ({ result }) => (
    chose(result) && player(result.state, 'p1').life === 40
  ) ? null : 'villainous choice did not ask before changing life' },
  { name: 'vote', text: 'Each player votes for a creature.', check: ({ result }) => chose(result) ? null : 'vote did not ask' },
  { name: 'cast', text: '', check: () => null },
  { name: 'play', text: '', check: () => null },
  { name: 'activate', text: '', check: () => null },
  { name: 'meld', text: '', check: () => null },
];

/** Actions whose rules outcome is still missed. Remove a name when its row starts passing. */
export const KNOWN_KEYWORD_ACTION_DEFECTS: readonly string[] = [];

const GAME_ACTION_ROWS = new Set(['cast', 'play', 'activate', 'meld', 'fateseal']);

function fatesealAsks(): string | null {
  const program = buildEffectProgramFromOracleIR({
    id: 'fateseal-situation',
    controllerId: 'p1',
    sourceId: 'src',
    sourceName: 'Source',
    steps: [{
      kind: 'fateseal',
      who: { kind: 'you' },
      target: { kind: 'target_opponent' },
      amount: { kind: 'number', value: 1 },
      raw: 'Fateseal 1.',
    } as any],
  });
  const asks = program.steps.some((step: any) => (
    step.kind === 'choice' && String(step.choiceRequest?.type || '').toLowerCase() === 'fateseal'
  ));
  return asks ? null : 'fateseal did not ask which cards go on the bottom';
}

function clashAsks(): string | null {
  const program = buildEffectProgramFromOracleIR({
    id: 'clash-situation',
    controllerId: 'p1',
    sourceId: 'src',
    sourceName: 'Source',
    steps: [{
      kind: 'clash',
      who: { kind: 'you' },
      opponent: { kind: 'target_opponent' },
      raw: 'Clash with an opponent.',
    } as any],
  });
  const asks = program.steps.some((step: any) => (
    step.kind === 'choice' && String(step.choiceRequest?.type || '').toLowerCase() === 'clash'
  ));
  return asks ? null : 'clash did not ask where the revealed cards go';
}

export function runKeywordActionSituations(): KeywordSituationResult[] {
  const byName = new Map(ACTION_CASES.map((entry) => [entry.name, entry]));
  return COMPREHENSIVE_RULES_KEYWORD_ACTIONS.map((name) => {
    const entry = byName.get(name);
    if (!entry) return { name, ok: false, detail: 'no situation row' };
    if (name === 'fateseal') {
      const detail = fatesealAsks();
      return { name, ok: detail == null, detail: detail || 'asks which of the opponent\'s cards go on the bottom' };
    }
    if (name === 'clash') {
      const detail = clashAsks();
      return { name, ok: detail == null, detail: detail || 'asks whether the revealed card goes on the bottom' };
    }
    if (GAME_ACTION_ROWS.has(name) && !entry.text) {
      return { name, ok: true, detail: 'this action is the game doing something, covered by cast, play, activate, and meld flows' };
    }
    try {
      const ran = runText(entry.text, entry.ctx, entry.allowOptional);
      const detail = entry.check(ran);
      return { name, ok: detail == null, detail: detail || entry.text };
    } catch (err) {
      return { name, ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  });
}

export function keywordActionSituationSummary(results = runKeywordActionSituations()) {
  const failed = results.filter((row) => !row.ok);
  const known = new Set(KNOWN_KEYWORD_ACTION_DEFECTS);
  return {
    results,
    failed,
    unexpected: failed.filter((row) => !known.has(row.name)),
    fixed: KNOWN_KEYWORD_ACTION_DEFECTS.filter((name) => !failed.some((row) => row.name === name)),
    missing: COMPREHENSIVE_RULES_KEYWORD_ACTIONS.filter((name) => !results.some((row) => row.name === name)),
  };
}
