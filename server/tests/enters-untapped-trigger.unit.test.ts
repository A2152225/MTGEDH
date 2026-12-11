import { describe, expect, it } from 'vitest';
import { getETBTriggersForPermanent } from '../src/state/modules/triggers/etb-detection';

const QUARK = [
  'This land enters tapped unless you control two or more other lands.',
  'When this land enters untapped, choose one —',
  '• This land deals 1 damage to each opponent.',
  '• Surveil 1.',
  '{T}: Add {R}.',
].join('\n');

const SANCTUARY = [
  'When this land enters untapped, you may put target instant or sorcery card from your graveyard on top of your library.',
  '{T}: Add {U}.',
].join('\n');

function permanent(card: { name: string; oracle_text: string; type_line: string }, tapped: boolean) {
  return { id: tapped ? 'tapped' : 'untapped', controller: 'p1', tapped, card };
}

describe('when this land enters untapped', () => {
  it('keeps the effect and does not fire if that land entered tapped', () => {
    const card = { name: "Quark's Bar", oracle_text: QUARK, type_line: 'Land' };
    const open = getETBTriggersForPermanent(card, permanent(card, false));
    expect(open).toHaveLength(1);
    expect(open[0].requiresEnteredUntapped).toBe(true);
    expect(open[0].effect).toMatch(/^choose one/i);
    expect(open[0].effect).not.toMatch(/^untapped/i);
    expect(getETBTriggersForPermanent(card, permanent(card, true))).toEqual([]);
  });

  it('Mystic Sanctuary effect is the graveyard clause', () => {
    const card = { name: 'Mystic Sanctuary', oracle_text: SANCTUARY, type_line: 'Land' };
    const [trigger] = getETBTriggersForPermanent(card, permanent(card, false));
    expect(trigger.effect).toMatch(/you may put target instant or sorcery card from your graveyard/i);
    expect(trigger.requiresEnteredUntapped).toBe(true);
    expect(getETBTriggersForPermanent(card, permanent(card, true))).toEqual([]);
  });
});
