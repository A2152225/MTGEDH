import { it, vi } from 'vitest';
import fs from 'fs';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { collectOracleEffectSteps } from '../src/state/modules/trigger-runtime-wiring.js';
import { buildOracleIRExecutionContext } from '../../rules-engine/src/oracleIRExecutorExecutionContext.js';
const CASES: [string, string][] = [
  ['Aeromoeba', "switch this creature's power and toughness until end of turn."],
  ['Mannichi, the Fevered Dream', "switch each creature's power and toughness until end of turn."],
  ['Dwarven Thaumaturgist', "switch target creature's power and toughness until end of turn."],
  ['Reef Shaman', 'target land becomes the basic land type of your choice until end of turn.'],
  ["Gaea's Liege", 'target land becomes a Forest until this creature leaves the battlefield.'],
  ['Uruk-hai Berserker', 'the Ring tempts you.'],
  ['Unsettling Twins', 'manifest dread.'],
  ['They Came from the Pipes', 'manifest dread twice.'],
  ['Conductive Machete', 'manifest dread, then attach this Equipment to that creature.'],
  ['Glistening Sphere', 'proliferate.'],
  ['Professor of Symbology', 'learn.'],
  ['Frantic Scapegoat', 'suspect it.'],
  ['Switcheroo', 'Exchange control of two target creatures.'],
  ['Avarice Totem', 'exchange control of this artifact and target nonland permanent.'],
  ['Complaints Clerk', 'open an Attraction.'],
  ['New Prahv Guildmage', 'detain target nonland permanent an opponent controls.'],
  ['High Perfect Morcant', 'each opponent blights 1.'],
  ['MACH-1, Swooping Scoundrel', 'surveil 1.'],
];
it('probe', () => {
  vi.stubEnv('ORACLE_IR_SPELL_PRIMARY', '1');
  const out: string[] = [];
  for (const [name, text] of CASES) {
    const lib = (pid: string) => [1,2,3,4,5].map((i) => ({ id: pid + '_lib' + i, name: 'Card' + i, type_line: i % 2 ? 'Creature — Bear' : 'Instant', oracle_text: '', power: '2', toughness: '2', mana_cost: '{1}' }));
    const perm = (id: string, ctl: string, tl: string, extra: any = {}) => ({ id, controller: ctl, owner: ctl, counters: {}, basePower: 1, baseToughness: 3, ...extra, card: { id: id + '_c', name: id, type_line: tl, oracle_text: '', power: '1', toughness: '3' } });
    const state: any = {
      players: [{ id: 'p1', name: 'P1', hand: [{ id: 'h1', name: 'Hand Card', type_line: 'Instant' }], library: lib('p1'), graveyard: [], exile: [], life: 40, counters: { poison: 1 } }, { id: 'p2', name: 'P2', hand: [], library: lib('p2'), graveyard: [], exile: [], life: 40 }],
      stack: [], turnPlayer: 'p1', phase: 'main1',
      battlefield: [perm('src', 'p1', 'Creature — Wizard', { counters: { '+1/+1': 1 } }), perm('mine2', 'p1', 'Artifact Creature — Golem'), perm('opp1', 'p2', 'Creature — Bear'), perm('opp2', 'p2', 'Creature — Elf'), perm('land1', 'p1', 'Basic Land — Island'), perm('oppland', 'p2', 'Basic Land — Mountain')],
      zones: { p1: { hand: [{ id: 'h1', name: 'Hand Card', type_line: 'Instant' }], library: lib('p1'), graveyard: [], exile: [], libraryCount: 5, handCount: 1 }, p2: { hand: [], library: lib('p2'), graveyard: [], exile: [], libraryCount: 5 } },
    };
    state.battlefield[0].card.name = name; state.battlefield[0].card.oracle_text = text;
    const ctx: any = { gameId: 'am29_probe_' + out.length, state, libraries: { p1: lib('p1'), p2: lib('p2') }, bumpSeq: vi.fn(), io: { to: () => ({ emit: vi.fn() }) } };
    const before = JSON.stringify(state);
    let line = '';
    try {
      const steps = collectOracleEffectSteps(text, name);
      const irCtx = buildOracleIRExecutionContext({ controllerId: 'p1', sourceId: 'src', sourceName: name, sourceObjectType: 'ability', selectorContext: { chosenObjectIds: ['opp1', 'mine2'], targetOpponentId: 'p2' }, targetPermanentId: 'opp1', targetCreatureId: 'opp1' } as any);
      const result: any = applyOracleIRStepsOnServer(ctx, state, steps, irCtx, { allowOptional: true }, { controller: 'p1', oracleText: text } as any);
      const after = JSON.stringify(state);
      line = 'steps=' + steps.map((s: any) => s.kind).join(',') + ' applied=' + result.appliedSteps.map((s: any) => s.kind).join(',') + ' skipped=' + result.skippedSteps.map((s: any) => s.kind).join(',') + ' gaps=' + JSON.stringify(result.automationGaps.map((g: any) => g.reasonCode)) + ' changed=' + (before !== after) + ' log=' + JSON.stringify(result.log).slice(0, 300);
    } catch (e: any) { line = 'ERR ' + String(e?.stack || e).slice(0, 300); }
    out.push('## ' + name + ' :: ' + text + '\n  ' + line);
  }
  fs.writeFileSync('D:/tmp/mtgpatch/am29_probe.txt', out.join('\n'));
});
