import { describe, expect, it } from 'vitest';
import {
  filterAlternateCostsForCastZone,
  parseAlternateCosts,
  resolveEffectiveManaCostForCastStep,
} from '../src/components/CastSpellModal';

describe('resolveEffectiveManaCostForCastStep', () => {
  it('parses warp alternate cost from oracle text', () => {
    const oracleText =
      'Flying, lifelink\nIf one or more tokens would be created under your control, twice that many of those tokens are created instead.\nWarp {1}{W} (You may cast this card from your hand for its warp cost. Exile this creature at the beginning of the next end step, then you may cast it from exile on a later turn.)';
    const costs = parseAlternateCosts(oracleText, '{3}{W}{W}', 'Exalted Sunborn');
    const warp = costs.find((cost) => cost.id === 'warp');
    expect(warp).toMatchObject({
      id: 'warp',
      label: 'Warp',
      manaCost: '{1}{W}',
    });
    expect(costs.some((cost) => cost.id === 'normal')).toBe(true);
  });

  it('treats the queued normal mana cost as authoritative instead of reducing it again', () => {
    expect(resolveEffectiveManaCostForCastStep({
      selectedManaCost: '{W}',
      queuedManaCost: '{W}',
      selectedCostId: 'normal',
      costAdjustment: {
        originalManaCost: '{1}{W}',
        adjustedManaCost: '{W}',
        genericReduction: 1,
        coloredReductions: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
        genericTax: 0,
        reductionMessages: ['Banneret: -{1}'],
        taxMessages: [],
        sources: [{ kind: 'reduction', message: 'Banneret: -{1}' }],
        kind: 'reduction',
      },
    })).toBe('{W}');
  });

  it('treats a forced free-cast payment line as {0} even if the queued cost is printed', () => {
    expect(resolveEffectiveManaCostForCastStep({
      selectedManaCost: '{4}{R}',
      queuedManaCost: '{4}{R}',
      selectedCostId: 'free',
      forcedAlternateCostId: 'free',
      costAdjustment: {
        originalManaCost: '{4}{R}',
        adjustedManaCost: '{4}{R}',
        genericReduction: 0,
        coloredReductions: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
        genericTax: 0,
        reductionMessages: [],
        taxMessages: [],
        sources: [],
        kind: 'reduction',
      },
    })).toBe('{0}');
  });

  it('treats a forced alternate-cost payment line from the server as authoritative', () => {
    expect(resolveEffectiveManaCostForCastStep({
      selectedManaCost: '{1}{U}',
      queuedManaCost: '{1}{U}',
      selectedCostId: 'miracle',
      forcedAlternateCostId: 'miracle',
      costAdjustment: {
        originalManaCost: '{2}{U}',
        adjustedManaCost: '{1}{U}',
        genericReduction: 1,
        coloredReductions: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
        genericTax: 0,
        reductionMessages: ['Cost reduction: -{1}'],
        taxMessages: [],
        sources: [{ kind: 'reduction', message: 'Cost reduction: -{1}' }],
        kind: 'reduction',
      },
    })).toBe('{1}{U}');
  });

  it('still applies reductions when the user switches to a different alternate cost in the modal', () => {
    expect(resolveEffectiveManaCostForCastStep({
      selectedManaCost: '{1}{R}',
      queuedManaCost: '{R}',
      selectedCostId: 'miracle',
      costAdjustment: {
        originalManaCost: '{1}{R}',
        adjustedManaCost: '{R}',
        genericReduction: 1,
        coloredReductions: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
        genericTax: 0,
        reductionMessages: ['Ruby Medallion: -{1}'],
        taxMessages: [],
        sources: [{ kind: 'reduction', message: 'Ruby Medallion: -{1}' }],
        kind: 'reduction',
      },
    })).toBe('{R}');
  });

  it('parses self-WUBRG alternate cost from oracle text', () => {
    const oracleText = 'You may pay {W}{U}{B}{R}{G} rather than pay this spell\'s mana cost.';
    const costs = parseAlternateCosts(oracleText, '{7}', 'Bringer of the White Dawn');
    expect(costs.find((cost) => cost.id === 'wubrg_self')).toMatchObject({
      id: 'wubrg_self',
      manaCost: '{W}{U}{B}{R}{G}',
    });
  });

  it('reduces warp cost when Pearl Medallion is on the battlefield', () => {
    expect(resolveEffectiveManaCostForCastStep({
      selectedManaCost: '{1}{W}',
      queuedManaCost: '{4}{W}',
      selectedCostId: 'warp',
      costAdjustment: {
        originalManaCost: '{3}{W}{W}',
        adjustedManaCost: '{4}{W}',
        genericReduction: 1,
        coloredReductions: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
        genericTax: 0,
        reductionMessages: ['Pearl Medallion: -{1} (white)'],
        taxMessages: [],
        sources: [{ kind: 'reduction', message: 'Pearl Medallion: -{1} (white)' }],
        kind: 'reduction',
      },
    })).toBe('{W}');
  });

  it('applies generic taxes when the user switches to a different alternate cost in the modal', () => {
    expect(resolveEffectiveManaCostForCastStep({
      selectedManaCost: '{1}{U}',
      queuedManaCost: '{2}{U}',
      selectedCostId: 'miracle',
      costAdjustment: {
        originalManaCost: '{1}{U}',
        adjustedManaCost: '{2}{U}',
        genericReduction: 0,
        coloredReductions: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
        genericTax: 1,
        reductionMessages: [],
        taxMessages: ['Sphere of Resistance: +{1}'],
        sources: [{ kind: 'increase', message: 'Sphere of Resistance: +{1}' }],
        kind: 'increase',
      },
    })).toBe('{2}{U}');
  });

  it('surfaces common keyword alternate costs from oracle text', () => {
    const costs = parseAlternateCosts(
      [
        'Flashback {3}{U}',
        'Overload {6}{R}',
        'Surge {1}{R}',
        'Spectacle {R}',
        'Mutate {2}{G}{G}',
        'Dash {1}{R}',
        'Evoke {1}{U}',
        'Madness {B}',
        'Miracle {U}',
        'Prowl {1}{B}',
        'Bestow {3}{W}',
        'Emerge {6}{U}',
        'Blitz {2}{B}',
        'Sneak {1}{R}',
        'Warp {2}{U}',
        'Disturb {2}{B}',
      ].join('\n'),
      '{4}',
      'Keyword Soup',
    );

    const ids = costs.map((c) => c.id);
    for (const id of [
      'normal',
      'flashback',
      'overload',
      'surge',
      'spectacle',
      'mutate',
      'dash',
      'evoke',
      'madness',
      'miracle',
      'prowl',
      'bestow',
      'emerge',
      'blitz',
      'sneak',
      'warp',
      'disturb',
    ]) {
      expect(ids).toContain(id);
    }
  });

  it('hides flashback when casting from hand and keeps it for graveyard casts', () => {
    const costs = parseAlternateCosts(
      'Draw a card.\nFlashback {2}{U}',
      '{1}{U}',
      'Think Twice',
    );
    expect(costs.some((cost) => cost.id === 'flashback')).toBe(true);
    expect(filterAlternateCostsForCastZone(costs, 'hand').some((cost) => cost.id === 'flashback')).toBe(false);
    expect(filterAlternateCostsForCastZone(costs, undefined).some((cost) => cost.id === 'flashback')).toBe(false);
    expect(filterAlternateCostsForCastZone(costs, 'graveyard').map((cost) => cost.id)).toEqual(['flashback']);
  });

  it('hides jump-start / retrace / harmonize from non-graveyard cast zones', () => {
    const costs = [
      { id: 'normal', label: 'Normal', manaCost: '{1}{U}', isDefault: true },
      { id: 'jump-start', label: 'Jump-start', manaCost: '{1}{U}' },
      { id: 'retrace', label: 'Retrace', manaCost: '{1}{U}' },
      { id: 'harmonize', label: 'Harmonize', manaCost: '{1}{U}' },
    ];
    const handIds = filterAlternateCostsForCastZone(costs, 'hand').map((c) => c.id);
    expect(handIds).toEqual(['normal']);
    expect(filterAlternateCostsForCastZone(costs, 'graveyard').map((c) => c.id)).toEqual([
      'jump-start',
      'retrace',
      'harmonize',
    ]);
  });

  it('offers Mayhem only from the graveyard and describes Web-slinging', () => {
    const costs = parseAlternateCosts(
      'Mayhem {1}{R} (You may cast this card from your graveyard for its mayhem cost if you discarded it this turn.)\nWeb-slinging {W} (You may return a tapped creature you control to its owner\'s hand rather than pay this spell\'s mana cost.)',
      '{4}{R}',
      'Generic keyword card',
    );

    expect(filterAlternateCostsForCastZone(costs, 'hand').map((cost) => cost.id)).not.toContain('mayhem');
    expect(filterAlternateCostsForCastZone(costs, 'graveyard').map((cost) => cost.id)).toContain('mayhem');
    expect(costs.find((cost) => cost.id === 'web_slinging')).toMatchObject({
      manaCost: '{W}',
      additionalCost: expect.stringContaining('tapped creature'),
    });
  });

  it('offers Free Cast for commander-gated free spells with a clear description', () => {
    const costs = parseAlternateCosts(
      'If you control a commander, you may cast this spell without paying its mana cost.\nCounter target noncreature spell.',
      '{2}{U}',
      'Fierce Guardianship',
    );
    expect(costs.find((c) => c.id === 'free')).toMatchObject({
      id: 'free',
      manaCost: '{0}',
      description: 'Cast for free (you control a commander)',
    });
  });

  it('does not treat "cast that card" free-cast effects as an alternate cost on this spell', () => {
    const neera =
      "Whenever you cast a spell, you may put it on the bottom of its owner's library. If you do, reveal cards from the top of your library until you reveal a nonland card. You may cast that card without paying its mana cost. Then put all revealed cards not cast this way on the bottom of your library in a random order. This ability triggers only once each turn.";
    const costs = parseAlternateCosts(neera, '{4}{U}{R}', 'Neera, Wild Mage');
    expect(costs.map((c) => c.id)).toEqual(['normal']);

    const cascadeReminder =
      'Cascade (When you cast this spell, exile cards from the top of your library until you exile a nonland card that costs less. You may cast it without paying its mana cost. Put the exiled cards on the bottom of your library in a random order.)\nHaste';
    expect(parseAlternateCosts(cascadeReminder, '{2}{R}{G}', 'Bloodbraid Elf').some((c) => c.id === 'free')).toBe(false);

    const possibilityStorm =
      'Whenever a player casts a spell from their hand, that player exiles it, then exiles cards from the top of their library until they exile a card that shares a card type with it. That player may cast that card without paying its mana cost. Then they put all cards exiled with this enchantment on the bottom of their library in a random order.';
    expect(parseAlternateCosts(possibilityStorm, '{3}{R}{R}', 'Possibility Storm').map((c) => c.id)).toEqual(['normal']);
  });

  it('offers Force of Will style alternate cost', () => {
    const costs = parseAlternateCosts(
      'You may pay 1 life and exile a blue card from your hand rather than pay this spell\'s mana cost.\nCounter target spell.',
      '{3}{U}{U}',
      'Force of Will',
    );
    expect(costs.find((c) => c.id === 'force_of_will')).toMatchObject({
      id: 'force_of_will',
      manaCost: '{0}',
    });
  });
});

describe('More Than Meets the Eye alternate cost', () => {
  it('offers the converted cast for the printed keyword cost', () => {
    const oracle = 'More Than Meets the Eye {R}{W} (You may cast this card converted for {R}{W}.)';
    const costs = parseAlternateCosts(oracle, '{2}{R}{W}', 'Arcee, Sharpshooter');
    expect(costs.find((cost) => cost.id === 'more-than-meets-the-eye')).toMatchObject({
      id: 'more-than-meets-the-eye',
      manaCost: '{R}{W}',
    });
  });
});

describe('Impending alternate cost', () => {
  it('offers Impending N as an alternate cast option with the impending mana cost', () => {
    const oracle =
      'Impending 4-{2}{W}{W} (If you cast this spell for its impending cost, it enters with four time counters and is not a creature until the last is removed.)\n' +
      'Whenever this permanent enters or attacks, create two 2/1 white Insect creature tokens with flying.';
    const costs = parseAlternateCosts(oracle, '{5}{W}{W}', 'Overlord of the Mistmoors');
    const impending = costs.find((cost) => cost.id === 'impending');
    expect(impending).toMatchObject({
      id: 'impending',
      label: 'Impending 4',
      manaCost: '{2}{W}{W}',
    });
  });
});
