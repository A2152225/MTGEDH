// client/src/utils/combatControlAttackLimits.test.ts
// AM-40: attacker caps, per-player bans and multi-attacker deterrent warnings in the
// combat-control (Master Warcraft) attacker picker.
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CombatControlModal } from '../components/CombatControlModal';
import { buildAttackDefenders } from './attackDefenders';
import {
  buildCombatControlAttackLimits,
  toggleControlledAttacker,
  retargetControlledAttacker,
  controlledAttackerUnavailableReason,
} from '../components/CombatControlModal-handlers/combatControlAttackLimits';

const players = [{ id: 'p1', name: 'A2' }, { id: 'p2', name: 'Bob' }, { id: 'p3', name: 'Cara' }];
const creature = (id: string, controller = 'p1', extra: Record<string, unknown> = {}) => ({
  id, controller, tapped: false, card: { name: id, type_line: 'Creature - Bear', oracle_text: '' }, ...extra,
});
const perm = (id: string, controller: string, name: string, oracle: string, type = 'Artifact', extra: Record<string, unknown> = {}) => ({
  id, controller, tapped: false, card: { name, type_line: type, oracle_text: oracle }, ...extra,
});
const CRAWLSPACE = 'No more than two creatures can attack you each combat.';
const MIRRI = "As long as Mirri is tapped, no more than one creature can attack you each combat.";
const ARBITER = 'No more than one creature can attack each combat.\nNo more than one creature can block each combat.';
const WANDERER = 'No more than one creature can attack The Eternal Wanderer each combat.\n+1: Exile up to one target artifact or creature.';
const TOMIK_LAW = 'Flying\nPlaneswalkers you control have "No more than one creature can attack this planeswalker each combat."';
const TOMIK_DETER = 'Flying, vigilance\nWhenever an opponent attacks with creatures, if two or more of those creatures are attacking you and/or planeswalkers you control, that opponent loses 3 life and you draw a card.';
const MANGARA = 'Lifelink\nWhenever an opponent attacks with creatures, if two or more of those creatures are attacking you and/or planeswalkers you control, draw a card.';

const attackers = [creature('a1'), creature('a2'), creature('a3'), creature('a4')];
const sel = (entries: Array<[string, string]>) => new Map<string, string>(entries);
const defendersFor = (bf: any[]) => buildAttackDefenders(players, bf, 'p1') as any[];

function limitsFor(bf: any[], selected: Map<string, string>) {
  return buildCombatControlAttackLimits({
    battlefield: bf, defenders: defendersFor(bf), players, state: { turnPlayer: 'p1' }, selected, active: true,
  });
}

function render(bf: any[], extra: Record<string, unknown> = {}, mode: 'attackers' | 'blockers' = 'attackers') {
  return renderToStaticMarkup(React.createElement(CombatControlModal as any, {
    open: true,
    mode,
    combatControl: { sourceName: 'Master Warcraft', controllerId: 'p1', controlsAttackers: true, controlsBlockers: true },
    allCreatures: bf,
    currentAttackers: [],
    defenders: defendersFor(bf),
    players,
    currentPlayerId: 'p1',
    attackLimitState: { turnPlayer: 'p1' },
    onConfirm: () => {},
    ...extra,
  }));
}

const confirmDisabled = (html: string) => {
  const m = html.match(/<button([^>]*)>Confirm Attackers/);
  return Boolean(m && /\sdisabled(=|\s|>)/.test(m[1]));
};

describe('AM-40 combat control attack limits (helpers)', () => {
  it('Silent Arbiter: global cap blocks adding a second attacker', () => {
    const bf = [...attackers, perm('sa', 'p3', 'Silent Arbiter', ARBITER, 'Artifact Creature - Construct')];
    const l = limitsFor(bf, sel([]));
    const one = toggleControlledAttacker(l, sel([]), 'a1');
    expect(Array.from(one.entries())).toEqual([['a1', 'p2']]);
    expect(toggleControlledAttacker(l, one, 'a2').size).toBe(1);
    expect(controlledAttackerUnavailableReason(l, one, 'a2')).toMatch(/Max 1 attacker \(Silent Arbiter\)/);
    expect(toggleControlledAttacker(l, one, 'a1').size).toBe(0);
  });

  it('Crawlspace: per-defender cap, other defenders stay open', () => {
    const bf = [...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)];
    const l = limitsFor(bf, sel([]));
    const two = sel([['a1', 'p2'], ['a2', 'p2']]);
    expect(retargetControlledAttacker(l, two, 'a3', 'p2')).toBe(two);
    const three = toggleControlledAttacker(l, two, 'a3');
    expect(three.get('a3')).toBe('p3');
    const evald = limitsFor(bf, sel([['a1', 'p2'], ['a2', 'p2'], ['a3', 'p2']])).evaluation!;
    expect(evald.violations.join(' ')).toMatch(/No more than 2 creatures can attack Bob/);
  });

  it('Mirri: tapped cap applies', () => {
    const bf = [...attackers, perm('mi', 'p2', 'Mirri, Weatherlight Duelist', MIRRI, 'Legendary Creature - Cat Warrior', { tapped: true })];
    const l = limitsFor(bf, sel([['a1', 'p2']]));
    expect(retargetControlledAttacker(l, sel([['a1', 'p2'], ['a2', 'p3']]), 'a2', 'p2').get('a2')).toBe('p3');
  });

  it('Chaos Dragon: cantAttackPlayers picks the first legal target and disables the banned one', () => {
    const bf = [creature('cd', 'p1', { cantAttackPlayers: { p2: true } }), ...attackers.slice(1)];
    const l = limitsFor(bf, sel([]));
    expect(toggleControlledAttacker(l, sel([]), 'cd').get('cd')).toBe('p3');
    const opts = l.targetOptions('cd');
    expect(opts.find((o) => o.id === 'p2')?.reason).toMatch(/can't attack/);
    expect(opts.find((o) => o.id === 'p3')?.reason).toBeNull();
    const evald = limitsFor(bf, sel([['cd', 'p2']])).evaluation!;
    expect(evald.violations.length).toBe(1);
  });

  it('The Eternal Wanderer: planeswalker target cap and planeswalker options listed', () => {
    const bf = [...attackers, perm('ew', 'p2', 'The Eternal Wanderer', WANDERER, 'Legendary Planeswalker - Wanderer')];
    const l = limitsFor(bf, sel([]));
    expect(l.defenders.map((d) => d.id)).toContain('ew');
    const one = sel([['a1', 'ew']]);
    expect(limitsFor(bf, one).targetOptions('a2').find((o) => o.id === 'ew')?.reason).toMatch(/Max 1 attacker vs The Eternal Wanderer/);
    expect(retargetControlledAttacker(l, sel([['a1', 'ew'], ['a2', 'p2']]), 'a2', 'ew').get('a2')).toBe('p2');
    expect(retargetControlledAttacker(l, one, 'a1', 'p2').get('a1')).toBe('p2');
    expect(limitsFor(bf, sel([['a1', 'ew'], ['a2', 'ew']])).evaluation!.violations.join(' ')).toMatch(/Eternal Wanderer/);
  });

  it('granted planeswalker cap (Tomik, Orzhov Lawmage pattern)', () => {
    const bf = [...attackers,
      perm('tk', 'p2', 'Tomik, Orzhov Lawmage', TOMIK_LAW, 'Legendary Creature - Human Wizard'),
      perm('pw', 'p2', 'Some Walker', '+1: Draw a card.', 'Legendary Planeswalker - Jace')];
    const l = limitsFor(bf, sel([['a1', 'pw']]));
    expect(l.targetOptions('a2').find((o) => o.id === 'pw')?.reason).toMatch(/Max 1 attacker/);
  });

  it('Tomik / Mangara deterrents warn without blocking', () => {
    const bf = [...attackers,
      perm('tw', 'p2', 'Tomik, Wielder of Law', TOMIK_DETER, 'Legendary Creature - Human Wizard'),
      perm('mg', 'p3', 'Mangara, the Diplomat', MANGARA, 'Legendary Creature - Human Cleric')];
    const e = limitsFor(bf, sel([['a1', 'p2'], ['a2', 'p2']])).evaluation!;
    expect(e.deterrents.some((d) => /Tomik/.test(d.sourceName) && d.active)).toBe(true);
    expect(e.deterrents.some((d) => /Mangara/.test(d.sourceName) && !d.active)).toBe(true);
    expect(e.violations).toEqual([]);
  });
});

describe('AM-40 CombatControlModal attacker picker', () => {
  it('shows global, per-defender and per-planeswalker cap lines in attacker mode', () => {
    expect(render([...attackers, perm('sa', 'p3', 'Silent Arbiter', ARBITER, 'Artifact Creature - Construct')])).toContain('Max 1 attacker (Silent Arbiter)');
    expect(render([...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)])).toContain('Max 2 attackers vs Bob (Crawlspace)');
    expect(render([...attackers, perm('ew', 'p2', 'The Eternal Wanderer', WANDERER, 'Legendary Planeswalker - Wanderer')])).toContain('vs The Eternal Wanderer (Bob)');
  });

  it('does not show attack limits in blocker mode', () => {
    const html = render([...attackers, perm('sa', 'p3', 'Silent Arbiter', ARBITER, 'Artifact Creature - Construct')], {}, 'blockers');
    expect(html).not.toContain('attack-limits-banner');
  });

  it('lists planeswalker targets in the target selector', () => {
    const bf = [...attackers, perm('ew', 'p2', 'The Eternal Wanderer', WANDERER, 'Legendary Planeswalker - Wanderer')];
    const html = render(bf, { initialSelectedAttackers: { a1: 'p2' } });
    expect(html).toMatch(/<option[^>]*value="ew"/);
  });

  it('illegal selection shows the red banner and disables Confirm', () => {
    const bf = [...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)];
    const html = render(bf, { initialSelectedAttackers: { a1: 'p2', a2: 'p2', a3: 'p2' } });
    expect(html).toContain('Illegal Attack:');
    expect(confirmDisabled(html)).toBe(true);
    const ok = render(bf, { initialSelectedAttackers: { a1: 'p2', a2: 'p2' } });
    expect(ok).not.toContain('Illegal Attack:');
    expect(confirmDisabled(ok)).toBe(false);
  });

  it('greys out capped targets and creatures with no legal target; auto-picks legal target for bans', () => {
    const bf = [...attackers, perm('cs', 'p2', 'Crawlspace', CRAWLSPACE)];
    const html = render(bf, { initialSelectedAttackers: { a1: 'p2', a2: 'p2', a3: 'p3' } });
    expect(html).toMatch(/<option[^>]*value="p2"[^>]*disabled/);
    const chaos = [creature('cd', 'p1', { cantAttackPlayers: { p2: true } })];
    const html2 = render(chaos);
    expect(html2).toContain('data-default-target="p3"');
  });

  it('shows the amber deterrent warning for Tomik, Wielder of Law', () => {
    const bf = [...attackers, perm('tw', 'p2', 'Tomik, Wielder of Law', TOMIK_DETER, 'Legendary Creature - Human Wizard')];
    const html = render(bf, { initialSelectedAttackers: { a1: 'p2', a2: 'p2' } });
    expect(html).toContain('2+ attackers triggers Tomik, Wielder of Law');
    expect(confirmDisabled(html)).toBe(false);
  });
});
