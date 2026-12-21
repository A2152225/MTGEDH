import { describe, expect, it } from 'vitest';
import { decorateUnlessActionCostSelectionOptions } from './unlessActionCostOptionImages';
import { buildGenericOptionChoiceRequestFromStep } from './resolutionChoicePrimitives';

const view = {
  battlefield: [
    { id: 'perm1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature - Bear', image_uris: { small: 'bears-small', normal: 'bears-normal' } } },
  ],
  zones: {
    p1: {
      hand: [{ id: 'hand1', name: 'Shock', type_line: 'Instant', image_uris: { normal: 'shock-normal' } }],
      graveyard: [{ id: 'gy1', name: 'Llanowar Elves', type_line: 'Creature - Elf Druid', image_uris: { small: 'elves-small' } }],
      exile: [],
    },
  },
};

describe('AM-33 unless-action-cost object picker images', () => {
  it('adds thumbnails from battlefield, hand and graveyard for unlessActionCostSelection options', () => {
    const step = { unlessActionCostSelection: true };
    const options = [
      { id: 'perm1', label: 'Grizzly Bears', description: 'Grizzly Bears' },
      { id: 'hand1', label: 'Shock', description: 'Shock' },
      { id: 'gy1', label: 'Llanowar Elves', description: 'Llanowar Elves' },
    ];
    const out = decorateUnlessActionCostSelectionOptions(step, options, view);
    expect(out.map((o) => o.imageUrl)).toEqual(['bears-normal', 'shock-normal', 'elves-small']);
    expect(out[0].previewCard?.name).toBe('Grizzly Bears');
    expect(out.map((o) => o.description)).toEqual(['On the battlefield', 'In your hand', 'In your graveyard']);
    // ids and labels (what gets submitted / shown) are unchanged
    expect(out.map((o) => o.id)).toEqual(['perm1', 'hand1', 'gy1']);
    expect(out.map((o) => o.label)).toEqual(['Grizzly Bears', 'Shock', 'Llanowar Elves']);
  });

  it('leaves other option choices and unknown ids untouched', () => {
    const options = [{ id: 'perm1', label: 'Grizzly Bears' }];
    expect(decorateUnlessActionCostSelectionOptions({}, options, view)).toBe(options);
    const unknown = [{ id: 'nope', label: 'Mystery' }];
    expect(decorateUnlessActionCostSelectionOptions({ unlessActionCostSelection: true }, unknown, view)[0]).toBe(unknown[0]);
  });
});

describe('AM-33 option choice decline label', () => {
  it('passes a "Don\'t: <effect>" label on the sacrifice option through unchanged', () => {
    const step = {
      id: 's1', type: 'option_choice', sourceName: 'Yawgmoth Demon', mandatory: true,
      description: "Yawgmoth Demon: you may discard an artifact card. If you don't, sacrifice it.",
      options: [
        { id: 'pay_cost', label: 'Discard an artifact card' },
        { id: 'sacrifice', label: "Don't: sacrifice it", description: "Don't: sacrifice it" },
      ],
      minSelections: 1, maxSelections: 1,
    };
    const req = buildGenericOptionChoiceRequestFromStep(step as any, 'g', true);
    expect(req.options.map((o) => o.label)).toEqual(['Discard an artifact card', "Don't: sacrifice it"]);
    const keep = buildGenericOptionChoiceRequestFromStep({ ...step, options: [{ id: 'pay_cost', label: 'Pay {B}' }, { id: 'sacrifice', label: 'Sacrifice Yawgmoth Demon' }] } as any, 'g', true);
    expect(keep.options[1].label).toBe('Sacrifice Yawgmoth Demon');
  });
});
