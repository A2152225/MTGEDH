import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { inferTriggeredAbilityTargetMetadata } from '../src/state/modules/inferTriggeredAbilityTargetMetadata.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "put X +1/+1 counters on target Symbiote" (Venom, Deadly Devourer's reflexive trigger): a lone creature
// subtype after "target" names a creature target restricted to that subtype.
const EFFECT = "put X +1/+1 counters on target Symbiote, where X is the exiled card's toughness.";
type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function pendingSteps(gameId: string): any[] {
  return ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[])
    .filter((step) => !(step.completed === true || step.resolved === true || String(step.status || '') === 'completed'));
}
function creature(id: string, name: string, typeLine: string, controller: string) {
  return {
    id, name, type_line: typeLine, zone: 'battlefield', controller, owner: controller, tapped: false, power: 2, toughness: 2,
    card: { id, name, type_line: typeLine, mana_cost: '{1}{B}', power: '2', toughness: '2', oracle_text: '' },
  };
}
async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try { truncateEventsForUndo(gameId, 0); } catch { /* fresh game */ }
  await deleteGame(gameId);
}
async function setup(gameId: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId);
  g.gameId = gameId;
  games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.battlefield = [
    creature('venom', 'Venom, Deadly Devourer', 'Legendary Creature \u2014 Symbiote Villain', 'p1'),
    creature('bear', 'Grizzly Bears', 'Creature \u2014 Bear', 'p1'),
    creature('opp_sym', 'Opposing Symbiote', 'Creature \u2014 Symbiote', 'p2'),
  ];
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  Object.assign(g.state, { turnPlayer: 'p1', priority: 'p1', activePlayer: 'p1', phase: 'precombatMain', step: 'MAIN1', oracleAutomationGaps: [] });
  g.state.stack = [{
    id: 'st_venom_reflexive', type: 'triggered_ability', controller: 'p1', source: 'venom', sourceId: 'venom',
    permanentId: 'venom', sourceName: 'Venom, Deadly Devourer', name: 'Venom, Deadly Devourer', triggerType: 'reflexive',
    effect: EFFECT, description: EFFECT, targets: [], ...inferTriggeredAbilityTargetMetadata(EFFECT),
  }];
  return g;
}

describe('trigger "target <creature subtype>" is a creature target of that subtype', () => {
  it('infers a creature target that requires the subtype', () => {
    const meta: any = inferTriggeredAbilityTargetMetadata(EFFECT);
    expect(meta.targetType).toBe('creature');
    expect(meta.targetFilterRequiredTypeWords).toEqual(['symbiote']);
  });

  it('does not treat a subtype graveyard card or a subtype disjunction as a lone subtype target', () => {
    expect((inferTriggeredAbilityTargetMetadata('return target Elf card from your graveyard to your hand.') as any).targetFilterRequiredTypeWords).toBeUndefined();
    expect((inferTriggeredAbilityTargetMetadata('target Goblin or Elf gets +1/+1 until end of turn.') as any).targetFilterRequiredTypeWords).toBeUndefined();
  });

  for (const primary of ['1', '0']) {
    describe(`IR primary=${primary}`, () => {
      beforeAll(async () => {
        process.env.ORACLE_IR_SPELL_PRIMARY = primary;
        process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
        await initDb();
        initializePriorityResolutionHandler(io);
      });

      it('prompts with only the Symbiote creatures', async () => {
        const gameId = `test_trigger_subtype_target_${primary}`;
        const g = await setup(gameId);
        resolveTopOfStack(g);
        const steps = pendingSteps(gameId);
        const debug = `steps=${JSON.stringify(steps)} stack=${JSON.stringify(g.state.stack)} gaps=${JSON.stringify(g.state.oracleAutomationGaps)}`;
        const prompt = steps.find((s: any) => Array.isArray(s.validTargets));
        expect(prompt, debug).toBeTruthy();
        const ids = ((prompt?.validTargets || []) as any[]).map((t: any) => String(t?.id || t || '')).sort();
        expect(ids, debug).toEqual(['opp_sym', 'venom']);
        await resetGame(gameId);
      });
    });
  }
});
