import { beforeAll, describe, expect, it } from 'vitest';
import { initDb } from '../src/db/index.js';
import { sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

describe('AM-56 Wave 1: direct-IR routing for choose_pile, look_choose_from_top, and connive', () => {
  beforeAll(() => {
    initDb();
  });

  it('Brilliant Ultimatum routes choose_pile to direct IR and resolves without automation gap', async () => {
    const res = await sweepOneCard({
      id: 'am56-brilliant-ultimatum',
      name: 'Brilliant Ultimatum',
      set: 'ala',
      mana_cost: '{W}{W}{U}{U}{U}{B}{B}',
      cmc: 7,
      colors: ['W', 'U', 'B'],
      type_line: 'Sorcery',
      oracle_text:
        'Exile the top five cards of your library. An opponent separates those cards into two piles. You may play lands and cast spells from one of those piles. If you cast a spell this way, you cast it without paying its mana cost.',
    } as any, { index: 1 } as any);
    expect(res.class).toBe('ok');
    const castPhase = res.phases.find((p) => p.phase === 'cast');
    expect(castPhase?.notes?.some((n) => n.startsWith('gap:'))).toBeFalsy();
  });

  it('Dubious Challenge routes look_choose_from_top to direct IR and resolves without automation gap', async () => {
    const res = await sweepOneCard({
      id: 'am56-dubious-challenge',
      name: 'Dubious Challenge',
      set: 'kld',
      mana_cost: '{3}{G}',
      cmc: 4,
      colors: ['G'],
      type_line: 'Sorcery',
      oracle_text:
        'Look at the top ten cards of your library, exile up to two creature cards from among them, then shuffle. Target opponent may choose one of the exiled cards and put it onto the battlefield under their control. Put the rest onto the battlefield under your control.',
    } as any, { index: 2 } as any);
    expect(res.class).toBe('ok');
    const castPhase = res.phases.find((p) => p.phase === 'cast');
    expect(castPhase?.notes?.some((n) => n.startsWith('gap:'))).toBeFalsy();
  });

  it('Change of Plans routes connive to direct IR and resolves without automation gap', async () => {
    const res = await sweepOneCard({
      id: 'am56-change-of-plans',
      name: 'Change of Plans',
      set: 'snc',
      mana_cost: '{X}{1}{U}',
      cmc: 2,
      colors: ['U'],
      type_line: 'Instant',
      oracle_text:
        "Each of X target creatures you control connive. You may have any number of them phase out. (To have a creature connive, draw a card, then discard a card. If you discarded a nonland card, put a +1/+1 counter on that creature. Treat phased-out permanents and anything attached to them as though they don't exist until their controller's next turn.)",
    } as any, { index: 3 } as any);
    expect(res.class).toBe('ok');
    const castPhase = res.phases.find((p) => p.phase === 'cast');
    expect(castPhase?.notes?.some((n) => n.startsWith('gap:'))).toBeFalsy();
  });
});
