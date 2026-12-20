import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

const LIVE = {
  harbinger: {
    name: "Garruk's Harbinger",
    oracle: "Hexproof from black\nWhenever this creature deals combat damage to a player or planeswalker, look at that many cards from the top of your library. You may reveal a creature card or Garruk planeswalker card from among them and put it into your hand. Put the rest on the bottom of your library in a random order.",
  },
  arbiter: {
    name: 'Silent Arbiter',
    oracle: 'No more than one creature can attack each combat.\nNo more than one creature can block each combat.',
  },
  leonin: {
    name: 'Stalking Leonin',
    oracle: "When this creature enters, secretly choose an opponent.\nReveal the player you chose: Exile target creature that's attacking you if it's controlled by the chosen player. Activate only once.",
  },
  crown: {
    name: 'Crown of Fury',
    oracle: 'Enchant creature\nEnchanted creature gets +1/+0 and has first strike.\nSacrifice this Aura: Enchanted creature and other creatures that share a creature type with it get +1/+0 and gain first strike until end of turn.',
  },
  teferi: {
    name: 'Teferi, Master of Time',
    oracle: "You may activate loyalty abilities of Teferi on any player's turn any time you could cast an instant.\n[+1]: Draw a card, then discard a card.\n[−3]: Target creature you don't control phases out. (Treat it and anything attached to it as though they don't exist until its controller's next turn.)\n[−10]: Take two extra turns after this one.",
  },
  liliana: {
    name: 'Liliana of the Veil',
    oracle: '[+1]: Each player discards a card.\n[−2]: Target player sacrifices a creature.\n[−6]: Separate all permanents target player controls into two piles. That player sacrifices all permanents in the pile of their choice.',
  },
  zendikon: {
    name: 'Wind Zendikon',
    oracle: "Enchant land\nEnchanted land is a 2/2 blue Elemental creature with flying. It's still a land.\nWhen enchanted land dies, return that card to its owner's hand.",
  },
  solemnity: {
    name: 'Solemnity',
    oracle: "Players can't get counters.\nCounters can't be put on artifacts, creatures, enchantments, or lands.",
  },
  illuminator: {
    name: 'Erdwal Illuminator',
    oracle: 'Flying\nWhenever you investigate for the first time each turn, investigate an additional time.',
  },
  beleren: {
    name: 'Space Beleren',
    oracle: "Space sculptor (Space Beleren divides the battlefield into alpha, beta, and gamma sectors. If a creature isn't assigned to a sector, its controller assigns it to one. Opponents assign first.)\n[+1]: Creatures in each sector can be blocked this turn only by creatures in the same sector.\n[−1]: Put a +1/+1 counter on each creature in the sector of your choice.\n[−5]: Destroy all creatures in the sector of your choice.",
  },
  mazarbul: {
    name: 'Book of Mazarbul',
    oracle: "(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — Amass Orcs 1. (Put a +1/+1 counter on an Army you control. It's also an Orc. If you don't control an Army, create a 0/0 black Orc Army creature token first.)\nII — Amass Orcs 2.\nIII — Creatures you control get +1/+0 and gain menace until end of turn.",
  },
  mnemonic: {
    name: 'Mnemonic Deluge',
    oracle: 'Exile target instant or sorcery card from a graveyard. Copy that card three times. You may cast the copies without paying their mana costs. Exile Mnemonic Deluge.',
  },
  caparocti: {
    name: 'Caparocti Sunborn',
    oracle: 'Whenever Caparocti Sunborn attacks, you may tap two untapped artifacts and/or creatures you control. If you do, discover 3. (Exile cards from the top of your library until you exile a nonland card with mana value 3 or less. Cast it without paying its mana cost or put it into your hand. Put the rest on the bottom in a random order.)',
  },
  kraken: {
    name: 'Icebreaker Kraken',
    oracle: "Affinity for snow lands (This spell costs {1} less to cast for each snow land you control.)\nWhen this creature enters, artifacts and creatures target opponent controls don't untap during that player's next untap step.\nReturn three snow lands you control to their owner's hand: Return this creature to its owner's hand.",
  },
  retether: {
    name: 'Retether',
    oracle: "Return each Aura card from your graveyard to the battlefield. Only creatures can be enchanted this way. (Aura cards that can't enchant a creature on the battlefield remain in your graveyard.)",
  },
  unification: {
    name: 'Unification',
    oracle: '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — The owner of up to one target creature draws two cards, then shuffles that creature into their library.\nII — You may put a Spacecraft card from your hand or graveyard onto the battlefield.\nIII — You and target opponent each draw two cards.',
  },
  predition: {
    name: 'Tree of Perdition',
    oracle: "Defender\n{T}: Exchange target opponent's life total with this creature's toughness.",
  },
  scroll: {
    name: 'Scroll of Fate',
    oracle: "{T}: Manifest a card from your hand. (Put that card onto the battlefield face down as a 2/2 creature. Turn it face up any time for its mana cost if it's a creature card.)",
  },
  mountain: {
    name: "The Mountain-king's Return",
    oracle: '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — Recruit. (Draw a card, then discard a card. If you discarded a nonland card, create a 1/1 white Human Soldier creature token.)\nII — Return target creature card with mana value 3 or less from your graveyard to the battlefield.\nIII — Put a +1/+1 counter on up to one target creature.',
  },
  wave: {
    name: 'Breaking Wave',
    oracle: 'You may cast this spell as though it had flash if you pay {2} more to cast it. (You may cast it any time you could cast an instant.)\nSimultaneously untap all tapped creatures and tap all untapped creatures.',
  },
  ninja: {
    name: 'Ninja of the Deep Hours',
    oracle: 'Ninjutsu {1}{U} ({1}{U}, Return an unblocked attacker you control to hand: Put this card onto the battlefield from your hand tapped and attacking.)\nWhenever this creature deals combat damage to a player, you may draw a card.',
  },
  backup: {
    name: 'Saiba Cryptomancer',
    oracle: "Flash\nBackup 1 (When this creature enters, put a +1/+1 counter on target creature. If that's another creature, it gains the following ability until end of turn.)\nHexproof",
  },
  prototype: {
    name: 'Combat Thresher',
    oracle: 'Prototype {2}{W} — 1/1 (You may cast this spell with different mana cost, color, and size. It keeps its abilities and types.)\nDouble strike\nWhen this creature enters, draw a card.',
  },
  cascade: {
    name: 'Maelstrom Wanderer',
    oracle: 'Creatures you control have haste.\nCascade, cascade (When you cast this spell, exile cards from the top of your library until you exile a nonland card that costs less. You may cast it without paying its mana cost. Put the exiled cards on the bottom in a random order. Then do it again.)',
  },
  prejudice: {
    name: 'Invoke Prejudice',
    oracle: "Whenever an opponent casts a creature spell that doesn't share a color with a creature you control, counter that spell unless that player pays {X}, where X is its mana value.",
  },
  shinobi: {
    name: 'Panglacial Shinobi',
    oracle: "Library ninjutsu {1}{U} ({1}{U}, Shuffle an unblocked attacker you control into its owner's library: Put this card onto the battlefield from your library tapped and attacking. Activate only while searching your library.)\nWhenever Panglacial Shinobi deals combat damage to a player, draw a card.",
  },
  dairy: {
    name: 'Dairy Cow',
    oracle: 'Grazing type (This creature enters the battlefield with five milk counters on it for each Forest and/or Plant you control.)',
  },
  fludge: {
    name: 'Fludge, Gunk Guardian',
    oracle: 'Whenever Fludge, Gunk Guardian or another Slug, Ooze, Fungus, or Mutant enters the battlefield under your control, each opponent shuffles three Gunk cards into their library. (Gunk is a colorless sorcery card with no mana cost that has cycling {4}.)',
  },
  magik: {
    name: 'Magik, Illyana Rasputin // Darkchild, Demon Uncaged',
    oracle: "At the beginning of your upkeep, exile the top card of your library. You may play that card this turn.\nAt the beginning of your end step, if you've sacrificed two or more permanents this turn, you may transform Magik.\nAt the beginning of your upkeep, exile cards from the top of your library until you exile a nonland card. You may play those cards this turn.\nPay 4 life: Darkchild gains indestructible until end of turn. Tap her.",
  },
  attorney: {
    name: 'Demonic Attorney',
    oracle: "Remove this card from your deck before playing if you're not playing for ante.\nEach player antes the top card of their library.",
  },
  ultimatum: {
    name: 'Colorless Ultimatum',
    oracle: 'Each opponent exiles half the cards in their library, rounded up. Until end of turn, creatures you control gain annihilator 1.',
  },
};

function stepsOf(name: string, oracle: string): any[] {
  const ir = parseOracleTextToIR(oracle, name);
  const out: any[] = [];
  const walk = (steps: readonly any[]) => {
    for (const step of steps || []) {
      out.push(step);
      if (Array.isArray(step.steps)) walk(step.steps);
      if (Array.isArray(step.elseSteps)) walk(step.elseSteps);
      if (Array.isArray(step.modes)) {
        for (const mode of step.modes) walk(mode.steps || []);
      }
    }
  };
  for (const ability of ir.abilities || []) walk(ability.steps || []);
  return out;
}

function residualOrUnknown(steps: readonly any[]): any[] {
  return steps.filter((step) => {
    if (step.kind === 'unknown') return true;
    if (step.kind !== 'grant_static_ability') return false;
    const target = String(step.target?.text || step.target?.raw || '');
    return /residual/i.test(target);
  });
}

describe('remaining static residual rewrites', () => {
  it('rewrites leftover staticish dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      expect(residualOrUnknown(stepsOf(card.name, card.oracle)), card.name).toEqual([]);
    }
  });

  it('lowers leftover action dumps onto executable steps', () => {
    expect(stepsOf(LIVE.leonin.name, LIVE.leonin.oracle).some((step) => step.kind === 'choose_opponent')).toBe(true);
    expect(stepsOf(LIVE.teferi.name, LIVE.teferi.oracle).filter((step) => step.kind === 'take_extra_turn')).toHaveLength(2);
    expect(stepsOf(LIVE.liliana.name, LIVE.liliana.oracle).some((step) => step.kind === 'separate_into_piles')).toBe(true);
    expect(stepsOf(LIVE.illuminator.name, LIVE.illuminator.oracle).some((step) => step.kind === 'investigate')).toBe(true);
    expect(stepsOf(LIVE.mazarbul.name, LIVE.mazarbul.oracle).some((step) => step.kind === 'add_types')).toBe(true);
    expect(stepsOf(LIVE.mnemonic.name, LIVE.mnemonic.oracle).some((step) => step.kind === 'copy_spell')).toBe(true);
    expect(stepsOf(LIVE.caparocti.name, LIVE.caparocti.oracle).some((step) => step.kind === 'impulse_exile_top')).toBe(true);
    expect(stepsOf(LIVE.kraken.name, LIVE.kraken.oracle).some((step) => step.kind === 'skip_next_untap')).toBe(true);
    expect(stepsOf(LIVE.unification.name, LIVE.unification.oracle).some((step) => step.kind === 'draw' && Number(step.amount?.value) === 2)).toBe(true);
    expect(stepsOf(LIVE.scroll.name, LIVE.scroll.oracle).some((step) => step.kind === 'move_zone' && step.entersFaceDown)).toBe(true);
    expect(stepsOf(LIVE.mountain.name, LIVE.mountain.oracle).some((step) => step.kind === 'discard')).toBe(true);
    expect(stepsOf(LIVE.wave.name, LIVE.wave.oracle).filter((step) => step.kind === 'tap_or_untap')).toHaveLength(2);
  });

  it('retargets leftover replacement dumps onto real grant targets', () => {
    const retether = stepsOf(LIVE.retether.name, LIVE.retether.oracle).find((step) => /only creatures can be enchanted/i.test(String(step.raw || '')));
    expect(String(retether?.target?.text || '')).toBe('this permanent');
    const tree = stepsOf(LIVE.predition.name, LIVE.predition.oracle);
    expect(tree.some((step) => step.kind === 'exchange_life' || String(step.target?.text || '') === 'this permanent')).toBe(true);
  });

  it('retargets leftover static dumps onto real grant targets', () => {
    const harbinger = stepsOf(LIVE.harbinger.name, LIVE.harbinger.oracle).find((step) => /hexproof from black/i.test(String(step.raw || '')));
    expect(String(harbinger?.target?.text || '')).toBe('this permanent');
    const arbiter = stepsOf(LIVE.arbiter.name, LIVE.arbiter.oracle).filter((step) => step.kind === 'grant_static_ability');
    expect(arbiter.every((step) => String(step.target?.text || '') === 'creatures')).toBe(true);
    const zendikon = stepsOf(LIVE.zendikon.name, LIVE.zendikon.oracle).find((step) => /enchanted land is a 2\/2/i.test(String(step.raw || '')));
    expect(String(zendikon?.target?.text || '')).toMatch(/enchanted land/i);
    const ninja = stepsOf(LIVE.ninja.name, LIVE.ninja.oracle).find((step) => /ninjutsu/i.test(String(step.raw || '')));
    expect(String(ninja?.target?.text || '')).toBe('this card');
    const backup = stepsOf(LIVE.backup.name, LIVE.backup.oracle).find((step) => /backup 1/i.test(String(step.raw || '')));
    expect(String(backup?.target?.text || '')).toBe('this permanent');
    const cascade = stepsOf(LIVE.cascade.name, LIVE.cascade.oracle).find((step) => /then do it again/i.test(String(step.raw || '')));
    expect(cascade?.kind).toBe('grant_static_ability');
    expect(String(cascade?.target?.text || '')).toBe('this card');
  });

  it('rewrites leftover non-commander residual dumps', () => {
    expect(residualOrUnknown(stepsOf(LIVE.prejudice.name, LIVE.prejudice.oracle))).toEqual([]);
    expect(stepsOf(LIVE.prejudice.name, LIVE.prejudice.oracle).some((step) => step.kind === 'counter_spell')).toBe(true);
    expect(residualOrUnknown(stepsOf(LIVE.shinobi.name, LIVE.shinobi.oracle))).toEqual([]);
    expect(residualOrUnknown(stepsOf(LIVE.dairy.name, LIVE.dairy.oracle))).toEqual([]);
    const dairy = stepsOf(LIVE.dairy.name, LIVE.dairy.oracle).find((step) => /grazing type/i.test(String(step.raw || '')));
    expect(String(dairy?.target?.text || '')).toBe('this permanent');
    const fludge = stepsOf(LIVE.fludge.name, LIVE.fludge.oracle).find((step) => /each opponent shuffles three gunk/i.test(String(step.raw || '')));
    expect(String(fludge?.target?.text || '')).toBe('each opponent');
    expect(residualOrUnknown(stepsOf(LIVE.magik.name, LIVE.magik.oracle))).toEqual([]);
    expect(stepsOf(LIVE.magik.name, LIVE.magik.oracle).some((step) => step.kind === 'tap_or_untap')).toBe(true);
    expect(residualOrUnknown(stepsOf(LIVE.attorney.name, LIVE.attorney.oracle))).toEqual([]);
    const attorney = stepsOf(LIVE.attorney.name, LIVE.attorney.oracle).find((step) => /each player antes/i.test(String(step.raw || '')));
    expect(String(attorney?.target?.text || '')).toBe('each player');
    expect(residualOrUnknown(stepsOf(LIVE.ultimatum.name, LIVE.ultimatum.oracle))).toEqual([]);
    expect(stepsOf(LIVE.ultimatum.name, LIVE.ultimatum.oracle).some((step) => step.kind === 'exile_top')).toBe(true);
  });
});
