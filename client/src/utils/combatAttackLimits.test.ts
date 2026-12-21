import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildAttackLimitContext,
  collectGlobalMaxAttackers,
  collectMaxAttackersForDefender,
  collectMaxAttackersAgainstPermanent,
  getCantAttackPlayerReason,
  collectMultiAttackerDeterrents,
  attackAssignmentBlockReason,
  pickDefaultAttackTarget,
  addAttackersWithinLimits,
  evaluateAttackSelection,
} from './combatAttackLimits';
import { CombatSelectionModal } from '../components/CombatSelectionModal';
import { AttackTargetOptions, CombatAttackLimitsBanner, creatureUnavailableReason } from '../components/CombatSelectionModal-handlers/combatAttackLimitsBanner';
import { buildAttackDefenders } from './attackDefenders';

const players = [{ id: 'p1', name: 'A2' }, { id: 'p2', name: 'Bob' }, { id: 'p3', name: 'Cara' }];
const creature = (id: string, controller = 'p1', extra: Record<string, unknown> = {}) => ({
  id, controller, tapped: false, card: { name: id, type_line: 'Creature — Bear', oracle_text: '' }, ...extra,
});
const perm = (id: string, controller: string, name: string, oracle: string, type = 'Artifact', extra: Record<string, unknown> = {}) => ({
  id, controller, tapped: false, card: { name, type_line: type, oracle_text: oracle }, ...extra,
});
const CRAWLSPACE = 'No more than two creatures can attack you each combat.';
const MIRRI = 'First strike\nWhenever Mirri attacks, each opponent can\'t block with more than one creature this combat.\nAs long as Mirri is tapped, no more than one creature can attack you each combat.';
const ARBITER = 'No more than one creature can attack each combat.\nNo more than one creature can block each combat.';
const WANDERER = 'No more than one creature can attack The Eternal Wanderer each combat.\n+1: Exile up to one target artifact or creature.';
const TOMIK_LAW = 'Flying\nPlaneswalkers you control have "No more than one creature can attack this planeswalker each combat."\n{T}: Target creature with a +1/+1 counter on it gains flying until end of turn.';
const TOMIK_DETER = 'Affinity for planeswalkers (This spell costs {1} less to cast for each planeswalker you control.)\nFlying, vigilance\nWhenever an opponent attacks with creatures, if two or more of those creatures are attacking you and/or planeswalkers you control, that opponent loses 3 life and you draw a card.';
const MANGARA = 'Lifelink\nWhenever an opponent attacks with creatures, if two or more of those creatures are attacking you and/or planeswalkers you control, draw a card.';

const attackers = [creature('a1'), creature('a2'), creature('a3'), creature('a4')];
const sel = (entries: Array<[string, string]>) => new Map<string, string | undefined>(entries);

function ctxFor(battlefield: any[], state: Record<string, unknown> = {}) {
  const defenders = buildAttackDefenders(players, battlefield, 'p1') as any[];
  return buildAttackLimitContext({ battlefield, defenders, players, attackingPlayerId: 'p1', state });
}

describe('AM-37 attacker caps (generic oracle patterns)', () => {
  it('Crawlspace: max 2 attackers vs its controller only', () => {
    const bf = [...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)];
    expect(collectMaxAttackersForDefender(bf, 'p2')).toEqual({ max: 2, sources: ['Crawlspace'] });
    expect(collectMaxAttackersForDefender(bf, 'p3').max).toBeNull();
    const ctx = ctxFor(bf);
    const two = sel([['a1', 'p2'], ['a2', 'p2']]);
    expect(attackAssignmentBlockReason(ctx, two, 'a3', 'p2')).toMatch(/Max 2 attackers vs Bob \(Crawlspace\)/);
    expect(attackAssignmentBlockReason(ctx, two, 'a3', 'p3')).toBeNull();
    // switching an already-counted attacker elsewhere is always allowed
    expect(attackAssignmentBlockReason(ctx, two, 'a1', 'p3')).toBeNull();
    const evald = evaluateAttackSelection(ctx, sel([['a1', 'p2'], ['a2', 'p2'], ['a3', 'p2']]));
    expect(evald.violations.join(' ')).toMatch(/No more than 2 creatures can attack Bob/);
    expect(evaluateAttackSelection(ctx, two).violations).toEqual([]);
    expect(evaluateAttackSelection(ctx, two).statusLines.map((l) => l.label).join(' | ')).toContain('Max 2 attackers vs Bob (Crawlspace): 2/2');
  });

  it('Mirri: cap only while tapped', () => {
    const untapped = [...attackers, perm('mi', 'p2', 'Mirri, Weatherlight Duelist', MIRRI, 'Legendary Creature — Cat Warrior')];
    expect(collectMaxAttackersForDefender(untapped, 'p2').max).toBeNull();
    const tapped = [...attackers, perm('mi', 'p2', 'Mirri, Weatherlight Duelist', MIRRI, 'Legendary Creature — Cat Warrior', { tapped: true })];
    expect(collectMaxAttackersForDefender(tapped, 'p2')).toEqual({ max: 1, sources: ['Mirri, Weatherlight Duelist'] });
    const ctx = ctxFor(tapped);
    expect(attackAssignmentBlockReason(ctx, sel([['a1', 'p2']]), 'a2', 'p2')).toMatch(/Max 1 attacker vs Bob/);
    expect(attackAssignmentBlockReason(ctxFor(untapped), sel([['a1', 'p2']]), 'a2', 'p2')).toBeNull();
  });

  it('Silent Arbiter: global cap across all defenders', () => {
    const bf = [...attackers, perm('sa', 'p3', 'Silent Arbiter', ARBITER, 'Artifact Creature — Construct')];
    expect(collectGlobalMaxAttackers(bf)).toEqual({ max: 1, sources: ['Silent Arbiter'] });
    const ctx = ctxFor(bf);
    const one = sel([['a1', 'p2']]);
    expect(attackAssignmentBlockReason(ctx, one, 'a2', 'p3')).toMatch(/Max 1 attacker \(Silent Arbiter\)/);
    expect(attackAssignmentBlockReason(ctx, one, 'a1', 'p3')).toBeNull();
    expect(evaluateAttackSelection(ctx, sel([['a1', 'p2'], ['a2', 'p3']])).violations.join(' ')).toMatch(/No more than 1 creature can attack this combat/);
    expect(evaluateAttackSelection(ctx, one).statusLines.map((l) => l.label).join(' | ')).toContain('Max 1 attacker (Silent Arbiter): 1/1');
    const filled = addAttackersWithinLimits(ctx, new Map(), ['a1', 'a2', 'a3'], 'p2');
    expect(filled.size).toBe(1);
  });

  it('The Eternal Wanderer: per-planeswalker cap, attackers elsewhere allowed', () => {
    const bf = [...attackers, perm('pw', 'p2', 'The Eternal Wanderer', WANDERER, 'Legendary Planeswalker — The Wanderer')];
    expect(collectMaxAttackersAgainstPermanent(bf, 'pw')).toEqual({ max: 1, sources: ['The Eternal Wanderer'] });
    const ctx = ctxFor(bf);
    const one = sel([['a1', 'pw']]);
    expect(attackAssignmentBlockReason(ctx, one, 'a2', 'pw')).toMatch(/Max 1 attacker vs The Eternal Wanderer \(Bob\)/);
    expect(attackAssignmentBlockReason(ctx, one, 'a2', 'p2')).toBeNull();
    expect(evaluateAttackSelection(ctx, sel([['a1', 'pw'], ['a2', 'pw']])).violations.join(' ')).toMatch(/No more than 1 creature can attack The Eternal Wanderer/);
    expect(evaluateAttackSelection(ctx, one).statusLines.map((l) => l.label).join(' | ')).toContain('Max 1 attacker vs The Eternal Wanderer (Bob): 1/1');
  });

  it('granted planeswalker cap ("Planeswalkers you control have ...") applies to that player\'s planeswalkers', () => {
    const bf = [...attackers,
      perm('tl', 'p2', 'Tomik, Orzhov Lawmage', TOMIK_LAW, 'Legendary Creature — Human Advisor'),
      perm('pw', 'p2', 'Some Walker', '+1: Draw a card.', 'Legendary Planeswalker — X'),
      perm('pw3', 'p3', 'Other Walker', '+1: Draw a card.', 'Legendary Planeswalker — Y')];
    expect(collectMaxAttackersAgainstPermanent(bf, 'pw')).toEqual({ max: 1, sources: ['Tomik, Orzhov Lawmage'] });
    expect(collectMaxAttackersAgainstPermanent(bf, 'pw3').max).toBeNull();
  });

  it('default target skips capped or blocked defenders', () => {
    const bf = [...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)];
    const ctx = ctxFor(bf);
    expect(pickDefaultAttackTarget(ctx, sel([['a1', 'p2'], ['a2', 'p2']]), 'a3', ['p2', 'p3'])).toBe('p3');
  });
});

describe('AM-37 cantAttackPlayers (per-player attack bans)', () => {
  const dragon = creature('cd', 'p1', { cantAttackPlayers: { p2: { until: 'this_combat', turnNumber: 5, combatPhase: 1, sourceId: 'cd' } } });
  const bf = [dragon, ...attackers, perm('pw', 'p2', 'Some Walker', '', 'Legendary Planeswalker — X')];

  it('blocks the listed player and planeswalkers that player controls, this combat only', () => {
    const state = { turnNumber: 5, combatPhasesThisTurn: { p1: 1 } };
    expect(getCantAttackPlayerReason(dragon, 'p2', state)).toMatch(/can't attack Bob|can't attack that player/);
    expect(getCantAttackPlayerReason(dragon, 'p3', state)).toBeNull();
    const ctx = ctxFor(bf, state);
    expect(attackAssignmentBlockReason(ctx, new Map(), 'cd', 'p2')).toMatch(/can't attack/);
    expect(attackAssignmentBlockReason(ctx, new Map(), 'cd', 'pw')).toMatch(/can't attack/);
    expect(attackAssignmentBlockReason(ctx, new Map(), 'cd', 'p3')).toBeNull();
    expect(pickDefaultAttackTarget(ctx, new Map(), 'cd', ['p2', 'pw', 'p3'])).toBe('p3');
    expect(evaluateAttackSelection(ctx, sel([['cd', 'p2']])).violations.length).toBe(1);
  });

  it('expired this-combat entries no longer block', () => {
    expect(getCantAttackPlayerReason(dragon, 'p2', { turnNumber: 6, combatPhasesThisTurn: { p1: 1 } })).toBeNull();
    expect(getCantAttackPlayerReason(dragon, 'p2', { turnNumber: 5, combatPhasesThisTurn: { p1: 2 } })).toBeNull();
  });

  it('until-next-turn entries stay active', () => {
    const c = creature('x', 'p1', { cantAttackPlayers: { p2: { until: 'next_turn', sourcePlayer: 'p2' } } });
    expect(getCantAttackPlayerReason(c, 'p2', { turnNumber: 9 })).not.toBeNull();
  });
});

describe('AM-37 multi-attacker deterrents (non-blocking warnings)', () => {
  it('warns when 2+ attackers are aimed at the player and/or their planeswalkers', () => {
    const bf = [...attackers,
      perm('tw', 'p2', 'Tomik, Wielder of Law', TOMIK_DETER, 'Legendary Creature — Human Advisor'),
      perm('pw', 'p2', 'Some Walker', '', 'Legendary Planeswalker — X')];
    const ctx = ctxFor(bf);
    const all = collectMultiAttackerDeterrents(bf, 'p2');
    expect(all).toEqual([{ sourceName: 'Tomik, Wielder of Law', threshold: 2, defenderId: 'p2' }]);
    const one = evaluateAttackSelection(ctx, sel([['a1', 'p2']]));
    expect(one.deterrents.find((d) => d.defenderId === 'p2')?.active).toBe(false);
    const split = evaluateAttackSelection(ctx, sel([['a1', 'p2'], ['a2', 'pw']]));
    const warn = split.deterrents.find((d) => d.defenderId === 'p2');
    expect(warn?.active).toBe(true);
    expect(warn?.count).toBe(2);
    expect(warn?.label).toBe('2+ attackers triggers Tomik, Wielder of Law');
    expect(split.violations).toEqual([]);
    expect(evaluateAttackSelection(ctx, sel([['a1', 'p3'], ['a2', 'p3']])).deterrents.some((d) => d.active)).toBe(false);
  });

  it('same generic pattern on similar cards', () => {
    const bf = [...attackers, perm('mg', 'p3', 'Mangara, the Diplomat', MANGARA, 'Legendary Creature — Human Cleric')];
    expect(collectMultiAttackerDeterrents(bf, 'p3')[0]).toMatchObject({ sourceName: 'Mangara, the Diplomat', threshold: 2 });
  });
});

describe('AM-37 attack picker markup', () => {
  const render = (battlefield: any[], extra: Record<string, unknown> = {}) => renderToStaticMarkup(React.createElement(CombatSelectionModal as any, {
    open: true,
    mode: 'attackers',
    availableCreatures: battlefield.filter((p) => p.controller === 'p1'),
    battlefield,
    players,
    defenders: buildAttackDefenders(players, battlefield, 'p1'),
    isYourTurn: true,
    onConfirm: () => {},
    onSkip: () => {},
    ...extra,
  }));

  it('shows the global cap status line', () => {
    const html = render([...attackers, perm('sa', 'p3', 'Silent Arbiter', ARBITER, 'Artifact Creature — Construct')]);
    expect(html).toContain('Max 1 attacker (Silent Arbiter)');
  });

  it('shows the per-defender cap on the defender pill', () => {
    const html = render([...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)]);
    expect(html).toContain('Max 2 attackers vs Bob (Crawlspace)');
  });

  it('shows the deterrent notice for the protected defender', () => {
    const html = render([...attackers, perm('tw', 'p2', 'Tomik, Wielder of Law', TOMIK_DETER, 'Legendary Creature — Human Advisor')]);
    expect(html).toContain('2+ attackers triggers Tomik, Wielder of Law');
  });
});

describe('AM-37 attack target options', () => {
  const defenders = buildAttackDefenders(players, [], 'p1') as any[];
  const opts = (html: string) => html.match(/<option[^>]*>[^<]*<\/option>/g) || [];

  it('Chaos Dragon: the banned player option is disabled and greyed with the reason; others stay enabled', () => {
    const dragon = creature('cd', 'p1', { cantAttackPlayers: { p2: { until: 'this_combat', turnNumber: 5, combatPhase: 1 } } });
    const ctx = ctxFor([dragon, ...attackers], { turnNumber: 5, combatPhasesThisTurn: { p1: 1 } });
    const html = renderToStaticMarkup(React.createElement(AttackTargetOptions as any, {
      defenders, ctx, selected: sel([['cd', 'p3']]), creatureId: 'cd', currentTarget: 'p3',
    }));
    const [bob, cara] = opts(html);
    expect(bob).toContain('disabled=""');
    expect(bob).toContain('can&#x27;t attack');
    expect(bob).toContain('#6b7280');
    expect(cara).not.toContain('disabled=""');
  });

  it('Crawlspace: Bob is disabled for a new attacker once 2 attack Bob, but not for an attacker already on Bob', () => {
    const ctx = ctxFor([...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)]);
    const two = sel([['a1', 'p2'], ['a2', 'p2']]);
    const fresh = opts(renderToStaticMarkup(React.createElement(AttackTargetOptions as any, {
      defenders, ctx, selected: two, creatureId: 'a3',
    })));
    expect(fresh[0]).toContain('disabled=""');
    expect(fresh[0]).toContain('Max 2 attackers vs Bob (Crawlspace)');
    expect(fresh[1]).not.toContain('disabled=""');
    const own = opts(renderToStaticMarkup(React.createElement(AttackTargetOptions as any, {
      defenders, ctx, selected: two, creatureId: 'a1', currentTarget: 'p2',
    })));
    expect(own[0]).not.toContain('disabled=""');
  });

  it('creatureUnavailableReason: Silent Arbiter greys out unselected creatures once the global cap is reached', () => {
    const ctx = ctxFor([...attackers, perm('sa', 'p3', 'Silent Arbiter', ARBITER, 'Artifact Creature — Construct')]);
    expect(creatureUnavailableReason(ctx, sel([['a1', 'p2']]), 'a2', ['p2', 'p3'])).toMatch(/Max 1 attacker \(Silent Arbiter\)/);
    expect(creatureUnavailableReason(ctx, sel([['a1', 'p2']]), 'a1', ['p2', 'p3'])).toBeNull();
    expect(creatureUnavailableReason(ctx, new Map(), 'a2', ['p2', 'p3'])).toBeNull();
  });
});

describe('AM-37 limit banner', () => {
  const banner = (bf: any[], entries: Array<[string, string]>) => renderToStaticMarkup(React.createElement(CombatAttackLimitsBanner as any, {
    evaluation: evaluateAttackSelection(ctxFor(bf), sel(entries)),
  }));

  it('shows the exceeded cap and the violation explanation', () => {
    const html = banner([...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)], [['a1', 'p2'], ['a2', 'p2'], ['a3', 'p2']]);
    expect(html).toContain('Max 2 attackers vs Bob (Crawlspace): 3/2');
    expect(html).toContain('Illegal Attack:');
    expect(html).toContain('No more than 2 creatures can attack Bob');
  });

  it('deterrent warning is highlighted once 2+ attackers are aimed at the protected player, and never blocks', () => {
    const bf = [...attackers, perm('tw', 'p2', 'Tomik, Wielder of Law', TOMIK_DETER, 'Legendary Creature — Human Advisor')];
    const quiet = banner(bf, [['a1', 'p2']]);
    expect(quiet).toContain('2+ attackers triggers Tomik, Wielder of Law');
    expect(quiet).toContain('attacking is still legal');
    const html = banner(bf, [['a1', 'p2'], ['a2', 'p2']]);
    expect(html).toContain('2+ attackers triggers Tomik, Wielder of Law');
    expect(html).toContain('2 of your attackers are aimed at that player');
    expect(html).not.toContain('Illegal Attack:');
  });
});
