import { describe, expect, it } from 'vitest';
import type { GameState } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const CARDS: Array<{ name: string; oracle: string; residualRaws: string[] }> = [
  { name: 'Atris, Oracle of Half-Truths', oracle: 'When Atris enters, target opponent looks at the top three cards of your library and separates them into a face-down pile and a face-up pile. Put one pile into your hand and the other into your graveyard.', residualRaws: ['looks at the top three cards'] },
  { name: "Braids's Frightful Return", oracle: 'III — Target opponent may sacrifice a nonland, nontoken permanent of their choice. If they don\'t, they lose 2 life and you draw a card.', residualRaws: ['may sacrifice a nonland'] },
  { name: 'Choice of Damnations', oracle: 'Target opponent chooses a number. You may have that player lose that much life. If you don\'t, that player sacrifices all but that many permanents of their choice.', residualRaws: ['chooses a number'] },
  { name: 'Clash of Elements', oracle: 'Choose target nonland permanent. Its owner may put it on top of their library. If they do, Clash of Elements deals 2 damage to them. If they didn\'t put the card on top of their library, they put it on the bottom.', residualRaws: ['may put it on top'] },
  { name: 'Covenant of Minds', oracle: 'Reveal the top three cards of your library. Target opponent may choose to put those cards into your hand. If they don\'t, put those cards into your graveyard and draw five cards.', residualRaws: ['put those cards into your hand'] },
  { name: 'Door to Nothingness', oracle: 'Target player loses the game.', residualRaws: ['loses the game'] },
  { name: 'Dubious Challenge', oracle: 'Look at the top ten cards of your library, exile up to two creature cards from among them, then shuffle. Target opponent may choose one of the exiled cards and put it onto the battlefield under their control. Put the rest onto the battlefield under your control.', residualRaws: ['may choose one of the exiled cards'] },
  { name: 'Empty City Ruse', oracle: 'Target opponent skips all combat phases of their next turn.', residualRaws: ['skips all combat'] },
  { name: 'Extract Brain', oracle: 'Target opponent chooses X cards from their hand. Look at those cards. You may cast a spell from among them without paying its mana cost.', residualRaws: ['chooses X cards'] },
  { name: 'False Peace', oracle: 'Target player skips all combat phases of their next turn.', residualRaws: ['skips all combat'] },
  { name: "Fortune's Favor", oracle: 'Target opponent looks at the top four cards of your library and separates them into a face-down pile and a face-up pile. Put one pile into your hand and the other into your graveyard.', residualRaws: ['looks at the top four'] },
  { name: 'Gix, Yawgmoth Praetor', oracle: 'Whenever a creature deals combat damage to one of your opponents, its controller may pay 1 life. If they do, they draw a card.', residualRaws: ['may pay 1 life'] },
  { name: "Liar's Pendulum", oracle: '{2}, {T}: Choose a card name. Target opponent guesses whether a card with that name is in your hand. You may reveal your hand. If you do and your opponent guessed wrong, draw a card.', residualRaws: ['guesses whether'] },
  { name: 'Mikey & Mona, Mutant Sitters', oracle: 'When Mikey & Mona enter, choose one or both. Each mode must target a different player.\n• Target player chooses a creature they control and puts two +1/+1 counters on it.\n• Target player returns a creature or land card from their graveyard to their hand.', residualRaws: ['puts two +1/+1 counters'] },
  { name: 'Mind Funeral', oracle: 'Target opponent reveals cards from the top of their library until four land cards are revealed. That player puts all cards revealed this way into their graveyard.', residualRaws: ['until four land'] },
  { name: 'Moment of Silence', oracle: 'Target player skips their next combat phase this turn.', residualRaws: ['next combat phase this turn'] },
  { name: 'Monomania', oracle: 'Target player chooses a card in their hand and discards the rest.', residualRaws: ['discards the rest'] },
  { name: 'Ob Nixilis Reignited', oracle: '−8: Target opponent gets an emblem with "Whenever a player draws a card, you lose 2 life."', residualRaws: ['gets an emblem'] },
  { name: 'Oracle en-Vec', oracle: "{T}: Target opponent chooses any number of creatures they control. During that player's next turn, the chosen creatures attack if able, and other creatures can't attack.", residualRaws: ['chooses any number of creatures'] },
  { name: 'Phyrexian Grimoire', oracle: '{4}, {T}: Target opponent chooses one of the top two cards of your graveyard. Exile that card and put the other one into your hand.', residualRaws: ['top two cards of your graveyard'] },
  { name: 'Rakdos, Patron of Chaos', oracle: "At the beginning of your end step, target opponent may sacrifice two nonland, nontoken permanents of their choice. If they don't, you draw two cards.", residualRaws: ['may sacrifice two'] },
  { name: 'Ral Zarek, Guest Lecturer', oracle: '−7: Flip five coins. Target opponent skips their next X turns, where X is the number of coins that came up heads.', residualRaws: ['skips their next X turns'] },
  { name: 'Rowan Kenrith', oracle: '−8: Target player gets an emblem with "Whenever you activate an ability that isn\'t a mana ability, copy it. You may choose new targets for the copy."', residualRaws: ['gets an emblem'] },
  { name: 'Scrounge', oracle: 'Target opponent chooses an artifact card in their graveyard. Put that card onto the battlefield under your control.', residualRaws: ['artifact card in their graveyard'] },
  { name: 'Shrouded Lore', oracle: "Target opponent chooses a card in your graveyard. You may pay {B}. If you do, repeat this process except that opponent can't choose a card already chosen for Shrouded Lore. Then put the last chosen card into your hand.", residualRaws: ['chooses a card in your graveyard'] },
  { name: 'Star Athlete', oracle: "Whenever this creature attacks, choose up to one target nonland permanent. Its controller may sacrifice it. If they don't, this creature deals 5 damage to that player.", residualRaws: ['may sacrifice it'] },
  { name: 'Strategic Betrayal', oracle: 'Target opponent exiles a creature they control and their graveyard.', residualRaws: ['exiles a creature they control'] },
  { name: 'Suncleanser', oracle: "When this creature enters, choose one —\n• Remove all counters from target creature.\n• Target opponent loses all counters. That player can't get counters for as long as this creature remains on the battlefield.", residualRaws: ['loses all counters'] },
  { name: 'Synthesis Pod', oracle: "{1}{U}, {T}: Target opponent reveals cards from the top of their library until they reveal a card with mana value equal to 1 plus the exiled spell's mana value. Exile that card, then that player shuffles.", residualRaws: ['1 plus the exiled spell'] },
  { name: 'The Beamtown Bullies', oracle: '{T}: Target opponent whose turn it is puts target nonlegendary creature card from your graveyard onto the battlefield under their control.', residualRaws: ['whose turn it is'] },
  { name: 'Thought Dissector', oracle: '{X}, {T}: Target opponent reveals cards from the top of their library until an artifact card or X cards are revealed, whichever comes first.', residualRaws: ['artifact card or X cards'] },
  { name: 'Thran Tome', oracle: '{5}, {T}: Reveal the top three cards of your library. Target opponent chooses one of those cards. Put that card into your graveyard, then draw two cards.', residualRaws: ['chooses one of those cards'] },
  { name: 'Ulamog, the Defiler', oracle: 'When you cast this spell, target opponent exiles the top half of their library, rounded up.', residualRaws: ['top half of their library'] },
  { name: 'Vexing Arcanix', oracle: '{3}, {T}: Target player chooses a card name, then reveals the top card of their library.', residualRaws: ['chooses a card name'] },
  { name: 'Vulcan Mind-Meld', oracle: 'Target opponent looks at the top card of your library, then exiles it face down.', residualRaws: ['looks at the top card of your library'] },
  { name: 'Will Kenrith', oracle: '−8: Target player gets an emblem with "Whenever you cast an instant or sorcery spell, copy it. You may choose new targets for the copy."', residualRaws: ['gets an emblem'] },
  { name: 'Witch Hunt', oracle: 'At the beginning of your end step, target opponent chosen at random gains control of this enchantment.', residualRaws: ['chosen at random'] },
  { name: 'Wumpus Aberration', oracle: "When you cast this spell, if {C} wasn't spent to cast it, target opponent may put a creature card from their hand onto the battlefield.", residualRaws: ['may put a creature card from their hand'] },
];

function flattenSteps(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flattenSteps(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flattenSteps(step.elseSteps));
    if (Array.isArray(step.modes)) {
      for (const mode of step.modes) out.push(...flattenSteps(mode.steps || []));
    }
  }
  return out;
}

function makeState(): GameState {
  return {
    id: 'g',
    format: 'commander',
    players: [
      { id: 'p1', name: 'P1', seat: 0, life: 40, library: [], hand: [{ id: 'h1', name: 'Forest', type_line: 'Basic Land — Forest' }], graveyard: [], exile: [] } as any,
      { id: 'p2', name: 'P2', seat: 1, life: 40, library: [
        { id: 'l1', name: 'Island', type_line: 'Basic Land — Island' },
        { id: 'c1', name: 'Bear', type_line: 'Creature — Bear', cmc: 2 },
        { id: 'l2', name: 'Swamp', type_line: 'Basic Land — Swamp' },
        { id: 'l3', name: 'Mountain', type_line: 'Basic Land — Mountain' },
        { id: 'l4', name: 'Plains', type_line: 'Basic Land — Plains' },
      ], hand: [{ id: 'oh1', name: 'Shock', type_line: 'Instant' }, { id: 'oh2', name: 'Opt', type_line: 'Instant' }], graveyard: [{ id: 'g1', name: 'Dead', type_line: 'Creature — Zombie' }], exile: [] } as any,
    ],
    startingLife: 40,
    life: { p1: 40, p2: 40 },
    turnPlayer: 'p1',
    turnNumber: 3,
    priority: 'p1',
    stack: [],
    battlefield: [
      { id: 'opp_bear', controller: 'p2', owner: 'p2', tapped: false, summoningSickness: false, counters: {}, card: { id: 'opp_bear_card', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      { id: 'witch', controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id: 'witch_card', name: 'Witch Hunt', type_line: 'Enchantment' } },
    ],
    commandZone: {},
    winner: null,
    status: 'playing',
  } as any;
}

describe('targeted opponent/player residual rewrites', () => {
  it('rewrites the 38 residual cards off grant_static dumps', () => {
    for (const card of CARDS) {
      const ir = parseOracleTextToIR(card.oracle, card.name);
      const steps = flattenSteps(ir.abilities.flatMap((ability) => ability.steps || []));
      for (const fragment of card.residualRaws) {
        const match = steps.find((step) => String(step.raw || '').toLowerCase().includes(fragment.toLowerCase()));
        expect(match, `${card.name} missing step for ${fragment}`).toBeTruthy();
        expect(['grant_static_ability', 'unknown'], `${card.name} still residual: ${match?.kind} ${match?.raw}`).not.toContain(match.kind);
      }
    }
  });

  it('Empty City Ruse stamps all-combat skip for the opponent', () => {
    const steps = parseOracleTextToIR('Target opponent skips all combat phases of their next turn.', 'Empty City Ruse').abilities.flatMap((a) => a.steps || []);
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1', targetOpponentId: 'p2', targetPlayerId: 'p2' } as any, { haltOnPlayerChoiceRequired: true });
    const skips = ((result.state as any).skipNextCombatPhaseEffects || []) as any[];
    expect(skips.some((effect) => effect.playerId === 'p2' && effect.allCombatPhases === true)).toBe(true);
  });

  it('Door to Nothingness makes the targeted player lose', () => {
    const steps = parseOracleTextToIR('Target player loses the game.', 'Door to Nothingness').abilities.flatMap((a) => a.steps || []);
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1', targetPlayerId: 'p2' } as any);
    expect((result.state.players.find((p) => p.id === 'p2') as any)?.hasLost).toBe(true);
    expect((result.state.players.find((p) => p.id === 'p1') as any)?.hasLost).not.toBe(true);
    expect(result.replayMutations?.some((mutation) => mutation.kind === 'setPlayerHasLost' && mutation.playerId === 'p2')).toBe(true);
  });

  it('Ulamog exiles the top half of the opponent library', () => {
    const steps = parseOracleTextToIR('When you cast this spell, target opponent exiles the top half of their library, rounded up.', 'Ulamog, the Defiler').abilities.flatMap((a) => a.steps || []);
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1', targetOpponentId: 'p2' } as any);
    const p2 = result.state.players.find((p) => p.id === 'p2') as any;
    expect((p2.exile || []).length).toBe(3);
    expect((p2.library || []).length).toBe(2);
  });

  it('Mind Funeral mills until four lands', () => {
    const steps = parseOracleTextToIR('Target opponent reveals cards from the top of their library until four land cards are revealed. That player puts all cards revealed this way into their graveyard.', 'Mind Funeral').abilities.flatMap((a) => a.steps || []);
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1', targetOpponentId: 'p2', targetPlayerId: 'p2' } as any);
    const p2 = result.state.players.find((p) => p.id === 'p2') as any;
    expect((p2.library || []).length).toBe(0);
    expect((p2.graveyard || []).length).toBeGreaterThan(1);
  });

  it('Rakdos decline is a choice and "they don\'t" can fire after resume', () => {
    const steps = parseOracleTextToIR("Target opponent may sacrifice two nonland, nontoken permanents of their choice. If they don't, you draw two cards.", 'Rakdos, Patron of Chaos').abilities.flatMap((a) => a.steps || []);
    const halted = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1', targetOpponentId: 'p2' } as any, { haltOnPlayerChoiceRequired: true });
    expect(halted.automationGaps?.some((gap) => gap.stepKind === 'targeted_player_action')).toBe(true);
    const declined = applyOracleIRStepsToGameState(
      makeState(),
      steps,
      { controllerId: 'p1', targetOpponentId: 'p2', selectorContext: { targetedPlayerActionDeclined: true } } as any,
      { haltOnPlayerChoiceRequired: true },
    );
    expect(declined.appliedSteps.some((step) => step.kind === 'draw')).toBe(true);
  });

  it('Strategic Betrayal exiles a creature and graveyard', () => {
    const steps = parseOracleTextToIR('Target opponent exiles a creature they control and their graveyard.', 'Strategic Betrayal').abilities.flatMap((a) => a.steps || []);
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1', targetOpponentId: 'p2' } as any);
    expect(((result.state.battlefield || []) as any[]).some((perm) => perm.id === 'opp_bear')).toBe(false);
    const p2 = result.state.players.find((p) => p.id === 'p2') as any;
    expect((p2.graveyard || []).length).toBe(0);
    expect((p2.exile || []).length).toBeGreaterThan(0);
  });

  it('Covenant of Minds decline puts the revealed cards into the graveyard before drawing', () => {
    const steps = flattenSteps(parseOracleTextToIR(
      "Reveal the top three cards of your library. Target opponent may choose to put those cards into your hand. If they don't, put those cards into your graveyard and draw five cards.",
      'Covenant of Minds',
    ).abilities.flatMap((a) => a.steps || []));
    expect(steps.some((step) => step.kind === 'move_zone' && /graveyard/i.test(String(step.toRaw || step.to || '')))).toBe(true);
  });

  it("Braids III decline still loses 2 life", () => {
    const steps = flattenSteps(parseOracleTextToIR(
      "III — Target opponent may sacrifice a nonland, nontoken permanent of their choice. If they don't, they lose 2 life and you draw a card.",
      "Braids's Frightful Return",
    ).abilities.flatMap((a) => a.steps || []));
    expect(steps.some((step) => step.kind === 'lose_life')).toBe(true);
  });

  it('Vulcan Mind-Meld looks at the top two of their library', () => {
    const ir = parseOracleTextToIR(
      'Target opponent looks at the top card of your library, then exiles it face down. You look at the top two cards of their library, then exile them face down.',
      'Vulcan Mind-Meld',
    );
    const steps = flattenSteps(ir.abilities.flatMap((a) => a.steps || []));
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'look_top')).toBe(true);
  });

  it('Vexing Arcanix otherwise puts the revealed card into the graveyard', () => {
    const steps = flattenSteps(parseOracleTextToIR(
      '{3}, {T}: Target player chooses a card name, then reveals the top card of their library. If that card has the chosen name, that player puts it into their hand. Otherwise, they put it into their graveyard and this artifact deals 2 damage to them.',
      'Vexing Arcanix',
    ).abilities.flatMap((a) => a.steps || []));
    const named = steps.find((step) => step.kind === 'conditional');
    expect((named?.elseSteps || []).some((step: any) => step.kind === 'move_zone')).toBe(true);
  });

  it('Wumpus Aberration may-put fires when {C} was not spent', () => {
    const steps = parseOracleTextToIR(
      "When you cast this spell, if {C} wasn't spent to cast it, target opponent may put a creature card from their hand onto the battlefield.",
      'Wumpus Aberration',
    ).abilities.flatMap((a) => a.steps || []);
    const result = applyOracleIRStepsToGameState(
      makeState(),
      steps,
      { controllerId: 'p1', targetOpponentId: 'p2', sourceManaColorsSpent: ['W'] } as any,
      { haltOnPlayerChoiceRequired: true },
    );
    expect(result.automationGaps?.some((gap) => gap.stepKind === 'targeted_player_action')).toBe(true);
  });

  it('Beamtown Bullies delays the exile until the next end step', () => {
    const ir = parseOracleTextToIR(
      '{T}: Target opponent whose turn it is puts target nonlegendary creature card from your graveyard onto the battlefield under their control. It gains haste. Goad it. At the beginning of the next end step, exile it.',
      'The Beamtown Bullies',
    );
    const topLevel = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(topLevel.some((step) => step.kind === 'schedule_delayed_trigger')).toBe(true);
    expect(topLevel.some((step) => step.kind === 'exile')).toBe(false);
  });

  it('Ob Nixilis gives the opponent an emblem', () => {
    const steps = parseOracleTextToIR('Target opponent gets an emblem with "Whenever a player draws a card, you lose 2 life."', 'Ob Nixilis Reignited').abilities.flatMap((a) => a.steps || []);
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1', targetOpponentId: 'p2' } as any);
    const p2 = result.state.players.find((p) => p.id === 'p2') as any;
    expect((p2.emblems || []).length).toBe(1);
  });
});
