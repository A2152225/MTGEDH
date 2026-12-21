import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { parseSimpleBattlefieldSelector } from '../src/oracleIRExecutorBattlefieldParser.js';
import {
  parseMoveZoneAllFromYourHand,
  parseMoveZoneMassBattlefieldCreatureBounce,
  parseMoveZoneSingleTargetFromYourGraveyard,
  parseMoveZoneSingleCardExiledWithIt,
  parseMoveZoneUpToTypedCardsFromAmongThem,
} from '../src/oracleIRExecutorZoneOps.js';
import { normalizeExileTargetReferenceText } from '../src/oracleIRExecutorBattlefieldExileZoneHelpers.js';

describe('generic canary-hole follow-ons', () => {
  it('splits sacrifice-it comma draw into sacrifice plus draw', () => {
    const ir = parseOracleTextToIR(
      'When the fourth plan counter is put on this enchantment, sacrifice it, draw a card, and put a +1/+1 counter on each creature you control.',
      'Political Triumph',
    );
    const kinds = ir.abilities.flatMap((ability) => ability.steps.map((step) => step.kind));
    expect(kinds).toContain('sacrifice');
    expect(kinds).toContain('draw');
    const sacrifice = ir.abilities
      .flatMap((ability) => ability.steps)
      .find((step) => step.kind === 'sacrifice') as { what?: { text?: string } } | undefined;
    expect(String(sacrifice?.what?.text || '').toLowerCase()).toBe('it');
  });

  it('parses all the cards from your hand as a mass hand selector', () => {
    expect(
      parseMoveZoneAllFromYourHand({ kind: 'raw', text: 'all the cards from your hand' }),
    ).toEqual({ cardType: 'any' });
  });

  it('parses each chosen creature as a mass bounce selector', () => {
    expect(
      parseMoveZoneMassBattlefieldCreatureBounce({ kind: 'raw', text: 'each chosen creature' }),
    ).toEqual({ chosenCreaturesOnly: true });
  });

  it('parses singular target attacking creature as attackingOnly', () => {
    expect(parseSimpleBattlefieldSelector({ kind: 'raw', text: 'target attacking creature' })).toMatchObject({
      types: ['creature'],
      attackingOnly: true,
    });
  });

  it('parses discard-all of a chosen color without an unknown amount', () => {
    const ir = parseOracleTextToIR(
      'Choose a color. Target player reveals their hand and discards all cards of that color.',
      'Persecute',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.map((step) => step.kind)).toEqual(['choose_color', 'reveal_hand', 'discard']);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.find((step) => step.kind === 'discard')).toMatchObject({
      amount: { kind: 'all' },
    });
  });

  it('parses draw unless target opponent sacrifices or pays life', () => {
    const ir = parseOracleTextToIR(
      'draw a card unless target opponent sacrifices a creature of their choice or pays 3 life.',
      'Indulgent Tormentor',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.find((step) => step.kind === 'unless_sacrifices')).toMatchObject({
      who: expect.objectContaining({ kind: 'target_opponent' }),
    });
  });

  it('parses up to one target opponent may also copy that spell', () => {
    const ir = parseOracleTextToIR(
      'up to one target opponent may also copy that spell. They may choose new targets for that copy.',
      'Parnesse, the Subtle Brush',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'copy_spell')).toBe(true);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
  });

  it('lowers additional lands this turn to a this-turn grant', () => {
    const ir = parseOracleTextToIR('You may play up to three additional lands this turn.', 'Summer Bloom');
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'grant_static_ability'
      || (step.kind === 'grant_cast_permission' && (step as any).duration === 'this_turn'))).toBe(true);
  });

  it('keeps Explore this-turn additional land as a grant (not reminder-pruned)', () => {
    const ir = parseOracleTextToIR(
      'You may play an additional land this turn.\nDraw a card.',
      'Explore',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'grant_static_ability'
      || (step.kind === 'grant_cast_permission' && (step as any).duration === 'this_turn'))).toBe(true);
    expect(steps.some((step) => step.kind === 'draw')).toBe(true);
  });

  it('parses typed flash this turn after a Convoke leftover', () => {
    const ir = parseOracleTextToIR(
      'Convoke You may cast sorcery spells this turn as though they had flash.',
      'Complete the Circuit',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'grant_temporary_ability')).toBe(true);
  });

  it('parses the owner of target nonland permanent library placement', () => {
    const ir = parseOracleTextToIR(
      'Convoke The owner of target nonland permanent puts it into their library second from the top or on the bottom.',
      'Temporal Cleansing',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'move_zone')).toBe(true);
  });

  it('parses until-eot target creature becomes a colored type with base P/T', () => {
    const ir = parseOracleTextToIR(
      'Until end of turn, target creature becomes a white Rabbit with base power and toughness 0/1.',
      'Metamorphic Blast',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'animate_permanent')).toBe(true);
  });

  it('parses it becomes night', () => {
    const ir = parseOracleTextToIR('It becomes night.', 'Unnatural Moonrise');
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'set_day_night' && (step as { to?: string }).to === 'night')).toBe(true);
  });

  it('parses when you next cast this turn as a delayed trigger', () => {
    const ir = parseOracleTextToIR(
      'When you next cast an instant or sorcery spell this turn, copy that spell twice.',
      'Complete the Circuit',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'schedule_delayed_trigger')).toBe(true);
  });

  it('prunes leftover choose-new-targets for copies you control', () => {
    const ir = parseOracleTextToIR(
      'Tempting offer — Choose target instant or sorcery spell. Each opponent may copy that spell and may choose new targets for the copy they control. You copy that spell once plus an additional time for each opponent who copied the spell this way. You may choose new targets for the copies you control.',
      'Tempt with Mayhem',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'tempting_offer')).toBe(true);
  });

  it('parses this spell cannot be countered after a Kicker leftover', () => {
    const ir = parseOracleTextToIR(
      "Kicker {8}{R} This spell can't be countered. Urza's Rage deals 3 damage to any target.",
      "Urza's Rage",
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'grant_static_ability' || step.kind === 'deal_damage')).toBe(true);
  });

  it('parses Teamwork leftover glued onto named-source damage', () => {
    const ir = parseOracleTextToIR(
      'Teamwork 2 Helicarrier Strike deals 2 damage to target attacking or blocking creature. If this spell was cast using teamwork, it deals 4 damage to that creature instead.',
      'Helicarrier Strike',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'conditional' || step.kind === 'deal_damage')).toBe(true);
  });

  it('strips a trailing Reinforce keyword so reminder add-counter is not a spell step', () => {
    const ir = parseOracleTextToIR(
      'Destroy target creature with flying. Reinforce 2-{2}{G} ({2}{G}, Discard this card: Put two +1/+1 counters on target creature.)',
      'Fowl Strike',
    );
    // The reminder text must not leak into the spell's own steps...
    const spellSteps = ir.abilities.filter((ability) => ability.type === 'spell').flatMap((ability) => ability.steps || []);
    expect(spellSteps.map((step) => step.kind)).toContain('destroy');
    expect(spellSteps.some((step) => step.kind === 'add_counter')).toBe(false);
    // ...while the Reinforce keyword ability itself keeps its real discard activation and add_counter effect.
    const reinforce = ir.abilities.filter((ability) => ability.type === 'keyword');
    expect(reinforce).toHaveLength(1);
    expect(reinforce[0]).toMatchObject({ cost: '{2}{G}, Discard this card' });
    expect(reinforce[0]?.steps.map((step) => step.kind)).toEqual(['add_counter']);
  });

  it('normalizes Devoid off an exile target before matching', () => {
    expect(normalizeExileTargetReferenceText('Devoid Exile target nonbasic land').toLowerCase()).toBe(
      'target nonbasic land',
    );
  });

  it('parses choose-up-to-that-many modal bullets as choose_mode', () => {
    const ir = parseOracleTextToIR(
      'Choose up to that many — • Net — Target creature can\'t block this turn. • Explosive — Hawkeye deals 2 damage to target player. • Boomerang — Discard a card, then draw a card.',
      'Hawkeye, Master Marksman',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.map((step) => step.kind)).toEqual(['choose_mode']);
  });

  it('treats GY exile with time counters as a suspend rider, not a GY filter', () => {
    expect(
      parseMoveZoneSingleTargetFromYourGraveyard({
        kind: 'raw',
        text: 'target nonland card from your graveyard with two time counters on it',
      }),
    ).toEqual(expect.objectContaining({ cardType: 'nonland' }));
    expect(
      parseMoveZoneSingleTargetFromYourGraveyard({
        kind: 'raw',
        text: 'target nonland card from your graveyard with two time counters on it',
      })?.requiredCounter,
    ).toBeUndefined();
  });

  it('parses a random card exiled with it and up-to from among revealed cards', () => {
    expect(
      parseMoveZoneSingleCardExiledWithIt({ kind: 'raw', text: 'a card exiled with it at random' }),
    ).toBe(true);
    expect(
      parseMoveZoneUpToTypedCardsFromAmongThem({
        kind: 'raw',
        text: 'up to two creature cards from among the revealed cards',
      }),
    ).toEqual({ maxCount: 2, cardType: 'creature' });
  });

  it('folds Shower of Coals threshold instead-damage onto those targets', () => {
    const ir = parseOracleTextToIR(
      'Shower of Coals deals 2 damage to each of up to three targets.\nThreshold — Shower of Coals deals 4 damage to each of those permanents and/or players instead if there are seven or more cards in your graveyard.',
      'Shower of Coals',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      kind: 'conditional',
      condition: { raw: 'there are seven or more cards in your graveyard' },
    });
    expect((steps[0] as { steps?: Array<{ amount?: { value?: number } }> }).steps?.[0]?.amount).toMatchObject({ value: 4 });
    expect((steps[0] as { elseSteps?: Array<{ amount?: { value?: number } }> }).elseSteps?.[0]?.amount).toMatchObject({ value: 2 });
  });

  it('folds Sundering Stroke seven-red instead-damage onto the divided spell', () => {
    const ir = parseOracleTextToIR(
      'Sundering Stroke deals 7 damage divided as you choose among one, two, or three targets. If at least seven red mana was spent to cast this spell, instead Sundering Stroke deals 7 damage to each of those permanents and/or players.',
      'Sundering Stroke',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'conditional')).toBe(true);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
  });

  it('asks Mega Flare to choose up to one creature each opponent controls', () => {
    const ir = parseOracleTextToIR(
      'Kicker {3}{R}{R}\nIf this spell was kicked, create a 6/6 red Dragon creature token with flying.\nFor each opponent, choose up to one target creature that player controls. Mega Flare deals damage equal to the greatest power among creatures you control to each of the chosen creatures.',
      'Mega Flare',
    );
    const steps = ir.abilities.filter((ability) => ability.type === 'spell').flatMap((ability) => ability.steps || []);
    expect(steps.map((step) => step.kind)).toEqual(['conditional', 'choose_target_creature', 'deal_damage']);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
  });

  it('binds Spiteful Repossession Treasures to damage dealt this way', () => {
    const ir = parseOracleTextToIR(
      'Spiteful Repossession deals damage to each opponent who controls more lands than you equal to the difference. Then create a number of Treasure tokens equal to the damage dealt this way.',
      'Spiteful Repossession',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'deal_damage')).toBe(true);
    expect(steps.some((step) => step.kind === 'create_token')).toBe(true);
  });

  it('folds Bolg excess-damage amass onto the when-you-do trigger', () => {
    const ir = parseOracleTextToIR(
      "When Bolg enters, you may sacrifice another creature. When you do, Bolg deals damage equal to that creature's power to another target creature. If excess damage was dealt this way, amass Goblins X, where X is that excess damage.",
      'Bolg of the North',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    const delayed = steps.find((step) => step.kind === 'schedule_delayed_trigger') as unknown as { effect?: string; steps?: Array<{ kind?: string; amount?: { subject?: string } }> } | undefined;
    expect(String(delayed?.effect || '')).toMatch(/amass Goblins X/i);
    expect(delayed?.steps?.some((step) => step.kind === 'deal_damage' && step.amount?.subject === 'the_sacrificed_creature')).toBe(true);
    expect(delayed?.steps?.some((step) => step.kind === 'conditional')).toBe(true);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
  });

  it('parses Cone of Cold freeze and enter-tapped d20 bands', () => {
    const ir = parseOracleTextToIR(
      "Roll a d20.\n1—9 | Tap all creatures your opponents control.\n10—19 | Tap all creatures your opponents control. Those creatures don't untap during their controllers' next untap steps.\n20 | Tap all creatures your opponents control. Those creatures don't untap during their controllers' next untap steps. Until your next turn, creatures your opponents control enter tapped.",
      'Cone of Cold',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    const table = steps.find((step) => step.kind === 'die_roll_results') as unknown as { results?: Array<{ steps?: Array<{ kind?: string }> }> } | undefined;
    const nested = (table?.results || []).flatMap((band) => band.steps || []);
    expect(nested.some((step) => step.kind === 'unknown')).toBe(false);
    expect(nested.some((step) => step.kind === 'skip_next_untap')).toBe(true);
    expect(nested.some((step) => step.kind === 'grant_static_ability')).toBe(true);
  });

  it('parses Power of Persuasion library-choice d20 band', () => {
    const ir = parseOracleTextToIR(
      "Choose target creature an opponent controls, then roll a d20.\n1—9 | Return it to its owner's hand.\n10—19 | Its owner puts it on their choice of the top or bottom of their library.\n20 | Gain control of it until the end of your next turn.",
      'Power of Persuasion',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    const table = steps.find((step) => step.kind === 'die_roll_results') as unknown as { results?: Array<{ steps?: Array<{ kind?: string }> }> } | undefined;
    const nested = (table?.results || []).flatMap((band) => band.steps || []);
    expect(nested.some((step) => step.kind === 'unknown')).toBe(false);
    expect(nested.filter((step) => step.kind === 'move_zone').length).toBeGreaterThanOrEqual(2);
    expect(nested.some((step) => step.kind === 'gain_control')).toBe(true);
  });

  it('lowers Equal Treatment this-turn damage replacement and still draws', () => {
    const ir = parseOracleTextToIR(
      'If any source would deal 1 or more damage to a permanent or player this turn, it deals 2 damage to that permanent or player instead.\nDraw a card.',
      'Equal Treatment',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'grant_static_ability')).toBe(true);
    expect(steps.some((step) => step.kind === 'draw')).toBe(true);
  });

  it('folds Vengeance Mission instead life onto the quest-counter threshold', () => {
    const ir = parseOracleTextToIR(
      'Whenever a creature dies, put a quest counter on this enchantment. Target opponent loses 1 life. That player loses 2 life instead if there are seven or more quest counters on this enchantment.',
      'Vengeance Mission',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.some((step) => step.kind === 'add_counter')).toBe(true);
    expect(steps.some((step) => step.kind === 'conditional')).toBe(true);
  });

  it('binds Gollum life loss to opponents dealt combat damage this game', () => {
    const ir = parseOracleTextToIR(
      'At the beginning of your end step, each opponent dealt combat damage this game by a creature named Gollum, Obsessed Stalker loses life equal to the amount of life you gained this turn.',
      'Gollum, Obsessed Stalker',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    const lose = steps.find((step) => step.kind === 'lose_life') as { who?: { kind?: string }; amount?: { kind?: string } } | undefined;
    expect(lose?.who?.kind).toBe('raw');
    expect(lose?.amount?.kind).toBe('reference_amount');
  });

  it('keeps Olinda odor grants without leftover quoted life-loss dumps', () => {
    const ir = parseOracleTextToIR(
      'Whenever Olinda enters or attacks, for each opponent, put an odor counter on up to one target creature that player controls without an odor counter on it. Each of those creatures has "At the beginning of your upkeep, you lose 2 life" for as long as it has an odor counter on it.',
      'Olinda the Oblivious',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    const grant = steps.find((step) => step.kind === 'grant_static_ability') as unknown as { steps?: Array<{ amount?: { kind?: string } }> } | undefined;
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(grant?.steps?.every((step) => step.amount?.kind !== 'unknown')).toBe(true);
  });

  it('keeps Shelob Food copies without leftover quoted life-gain dumps', () => {
    const ir = parseOracleTextToIR(
      'Whenever another creature dealt damage this turn by a Spider you controlled dies, create a token that\'s a copy of that creature, except it\'s a Food artifact with "{2}, {T}, Sacrifice this token: You gain 3 life," and it loses all other card types.',
      'Shelob, Child of Ungoliant',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    const token = steps.find((step) => step.kind === 'create_token') as { steps?: unknown[] } | undefined;
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(token?.steps).toBeUndefined();
  });

  it('rebuilds Typhoid Mary random-or-choose modes', () => {
    const ir = parseOracleTextToIR(
      'Whenever Typhoid Mary attacks, choose one at random. If you discarded a card this turn, you choose one instead.\n• Mary — Create a Treasure token.\n• Typhoid Mary — Draw a card.\n• Bloody Mary — Each opponent loses 2 life and you gain 2 life.',
      'Typhoid Mary, Fractured',
    );
    const steps = ir.abilities.flatMap((ability) => ability.steps || []);
    const wrapper = steps.find((step) => step.kind === 'conditional') as unknown as { steps?: Array<{ modes?: unknown[] }>; elseSteps?: Array<{ atRandom?: boolean; modes?: unknown[] }> } | undefined;
    expect(wrapper?.steps?.[0]?.modes).toHaveLength(3);
    expect(wrapper?.elseSteps?.[0]?.atRandom).toBe(true);
    expect(wrapper?.elseSteps?.[0]?.modes).toHaveLength(3);
  });
});
