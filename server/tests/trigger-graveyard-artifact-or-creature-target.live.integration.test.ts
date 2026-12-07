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

// "Return target artifact or creature card from your graveyard" (Restoration Gearsmith, Interceptor
// Mechan, Dukhara Scavenger, Dune Drifter): the target may be an artifact card OR a creature card.
const EFFECT = 'return target artifact or creature card from your graveyard to your hand.';
type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function pendingSteps(gameId: string): any[] {
  return ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[])
    .filter((step) => !(step.completed === true || step.resolved === true || String(step.status || '') === 'completed'));
}
function gyCard(id: string, name: string, typeLine: string) {
  return { id, name, type_line: typeLine, owner: 'p1', mana_cost: '{2}', cmc: 2, zone: 'graveyard', oracle_text: '' };
}
async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try { truncateEventsForUndo(gameId, 0); } catch { /* fresh game */ }
  await deleteGame(gameId);
}
async function setup(gameId: string, graveyard: any[]) {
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
  g.state.battlefield = [{
    id: 'gearsmith', name: 'Restoration Gearsmith', type_line: 'Creature \u2014 Human Artificer', zone: 'battlefield',
    controller: 'p1', owner: 'p1', tapped: false, power: 3, toughness: 4,
    card: { id: 'gearsmith', name: 'Restoration Gearsmith', type_line: 'Creature \u2014 Human Artificer', mana_cost: '{2}{W}{B}', power: '3', toughness: '4', oracle_text: `When this creature enters, ${EFFECT}` },
  }];
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard, graveyardCount: graveyard.length, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  Object.assign(g.state, { turnPlayer: 'p1', priority: 'p1', activePlayer: 'p1', phase: 'precombatMain', step: 'MAIN1', oracleAutomationGaps: [] });
  g.state.stack = [{
    id: 'st_gearsmith_etb', type: 'triggered_ability', controller: 'p1', source: 'gearsmith', sourceId: 'gearsmith',
    permanentId: 'gearsmith', sourceName: 'Restoration Gearsmith', name: 'Restoration Gearsmith', triggerType: 'etb',
    effect: EFFECT, description: EFFECT, targets: [], ...inferTriggeredAbilityTargetMetadata(EFFECT),
  }];
  return g;
}

describe('trigger graveyard target "artifact or creature card" is a type disjunction', () => {
  it('infers both card types, with no bogus required qualifier words', () => {
    const meta: any = inferTriggeredAbilityTargetMetadata(EFFECT);
    expect(meta.targetZone).toBe('graveyard');
    expect([...(meta.targetFilterTypes || [])].sort()).toEqual(['artifact', 'creature']);
    expect(meta.targetFilterRequiredTypeWords).toBeUndefined();
  });

  for (const primary of ['1', '0']) {
    describe(`IR primary=${primary}`, () => {
      beforeAll(async () => {
        process.env.ORACLE_IR_SPELL_PRIMARY = primary;
        process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
        await initDb();
        initializePriorityResolutionHandler(io);
      });

      it('offers the artifact card and the creature card, not the instant', async () => {
        const gameId = `test_gy_artifact_or_creature_${primary}`;
        const g = await setup(gameId, [
          gyCard('gy_wand', 'Executioner\'s Wand', 'Artifact'),
          gyCard('gy_bear', 'Grizzly Bears', 'Creature \u2014 Bear'),
          gyCard('gy_bolt', 'Lightning Bolt', 'Instant'),
        ]);
        resolveTopOfStack(g);
        const steps = pendingSteps(gameId);
        const debug = `steps=${JSON.stringify(steps)} stack=${JSON.stringify(g.state.stack)}`;
        const prompt = steps.find((s: any) => String(s.type || '').toLowerCase().includes('graveyard'));
        expect(prompt, debug).toBeTruthy();
        const ids = ((prompt?.validTargets || []) as any[]).map((t: any) => String(t?.id || '')).sort();
        expect(ids, debug).toEqual(['gy_bear', 'gy_wand']);
        await resetGame(gameId);
      });

      it('with only noncreature, nonartifact cards the trigger has no legal target and does nothing', async () => {
        const gameId = `test_gy_artifact_or_creature_none_${primary}`;
        const g = await setup(gameId, [gyCard('gy_bolt', 'Lightning Bolt', 'Instant')]);
        resolveTopOfStack(g);
        expect(pendingSteps(gameId)).toEqual([]);
        expect(g.state.stack || []).toEqual([]);
        expect(((g.state.zones.p1.graveyard || []) as any[]).map((c: any) => c.id)).toEqual(['gy_bolt']);
        await resetGame(gameId);
      });
    });
  }
});
