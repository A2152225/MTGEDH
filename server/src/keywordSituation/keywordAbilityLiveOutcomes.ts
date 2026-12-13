/**
 * Origin: runKeywordAbilitySituations.ts
 * Cluster: keyword abilities whose outcome is a live server rule, not an IR step.
 * Public: runKeywordAbilityLiveOutcome.
 */
import { moveResolvedInstantOrSorceryAfterResolution } from '../state/modules/stackResolveSpellZoneUtils.js';
import { untapPermanentsForPlayer } from '../state/modules/turn-handlers/turnUntapPermanents.js';
import { applyAscendCitysBlessing } from '../state/modules/game-state-effects-handlers/gameStateEffectsWinLose.js';
import { cardMayBeCastWithMayhem } from '../state/modules/keywordCastMechanics.js';
import { getSuspendCastInfo } from '../socket/game-actions-handlers/gameActionsCastFaceAndMiracleSelection.js';
import { canCastWithSneakAtCurrentTiming } from '../state/modules/sneakCastUtils.js';
import { canBlockAttacker } from '../socket/combat-handlers/combatLegalityGates.js';
import { queueSpaceSculptorSectorChoices, tryResolveSpaceSculptorAbility } from '../state/modules/spaceSculptor.js';
import { ResolutionQueueManager } from '../state/resolution/index.js';
import { applyEvent } from '../state/modules/applyEvent.js';
import { hasPartner } from '../../../rules-engine/src/casualVariants.js';
import { keywordActionBoard } from './runKeywordActionSituations.js';
import { runGapKeyword } from './keywordAbilityGapSituations.js';
import { applyOnCastKeywordsAfterSpellStacked } from '../state/modules/onCastKeywordsAfterStack.js';
import { stampPermanentEntryTimestamp } from '../../../rules-engine/src/permanentTimestamps.js';

function perm(state: any, id: string) {
  return (state.battlefield || []).find((entry: any) => entry?.id === id);
}

function withZones(state: any) {
  state.zones = {
    p1: { hand: [], graveyard: [], exile: [], library: [] },
    p2: { hand: [], graveyard: [], exile: [], library: [] },
  };
  return state;
}

function resolveSpell(oracle: string, item: any = {}) {
  const state = withZones(keywordActionBoard());
  const card = { id: 'spell', name: 'Source', oracle_text: oracle, owner: 'p1', type_line: 'Instant' };
  moveResolvedInstantOrSorceryAfterResolution({ state, isReplaying: true, bumpSeq: () => {} } as any, {
    controller: 'p1' as any,
    card,
    effectiveCard: card,
    item,
    oracleText: oracle,
  });
  return state.zones.p1.exile as any[];
}

function runParadigm(): string | null {
  const exile = resolveSpell('Paradigm');
  const card = exile.find((entry) => entry?.name === 'Source');
  return card?.paradigmActive === true ? null : 'paradigm spell was not exiled for later main phases';
}

function runRebound(): string | null {
  const exile = resolveSpell('Rebound', { castFromHand: true });
  const card = exile.find((entry) => entry?.name === 'Source');
  return card?.reboundPending === true ? null : 'rebound spell cast from hand was not exiled';
}

function runPhasing(): string | null {
  const state = keywordActionBoard();
  const source = perm(state, 'src');
  source.card.oracle_text = 'Phasing';
  source.tapped = true;
  const ctx = { state, bumpSeq: () => {} };
  untapPermanentsForPlayer(ctx as any, 'p1');
  if (!source.phasedOut) return 'phasing did not phase the permanent out';
  if (!source.tapped) return 'a phased-out permanent untapped';
  untapPermanentsForPlayer(ctx as any, 'p1');
  return source.phasedOut ? 'phasing did not phase the permanent back in' : null;
}

function runAscend(): string | null {
  const state = keywordActionBoard();
  perm(state, 'src').card.oracle_text = 'Ascend';
  const extras = Array.from({ length: 6 }, (_, index) => ({
    id: `extra-${index}`,
    controller: 'p1',
    card: { name: `Extra ${index}`, type_line: 'Creature — Soldier' },
  }));
  state.battlefield.push(...extras);
  for (const extra of extras) stampPermanentEntryTimestamp(state, extra as any);
  const granted = applyAscendCitysBlessing({ state, bumpSeq: () => {} } as any);
  const blessed = state.cityBlessing?.p1 === true && granted.includes('p1');
  return blessed ? null : `city's blessing ${Boolean(state.cityBlessing?.p1)}`;
}

function runMayhem(): string | null {
  const card = {
    oracle_text: 'Mayhem {1}{R}',
    discardedOnTurn: 4,
    discardedByPlayerId: 'p1',
  };
  const now = cardMayBeCastWithMayhem({ turnNumber: 4 }, 'p1' as any, card);
  const later = cardMayBeCastWithMayhem({ turnNumber: 5 }, 'p1' as any, card);
  return now && !later ? null : `this turn ${now} later ${later}`;
}

function runSuspend(): string | null {
  const info = getSuspendCastInfo({ oracle_text: 'Suspend 3—{1}{R}' });
  return info.hasSuspend && info.timeCounters === 3 && info.suspendCost === '{1}{R}'
    ? null
    : `suspend ${info.timeCounters} ${info.suspendCost}`;
}

function runSneak(): string | null {
  const state = keywordActionBoard();
  state.step = 'DECLARE_BLOCKERS';
  state.turnPlayer = 'p1';
  perm(state, 'src').attacking = 'p2';
  const card = { oracle_text: 'Sneak {2}{U}' };
  const allowed = canCastWithSneakAtCurrentTiming({ state }, 'p1', card);
  state.step = 'MAIN';
  const main = canCastWithSneakAtCurrentTiming({ state }, 'p1', card);
  return allowed && !main ? null : `blockers ${allowed} main ${main}`;
}

function runSpaceSculptor(): string | null {
  const state = keywordActionBoard();
  state.turnNumber = 2;
  perm(state, 'src').card.oracle_text = 'Space sculptor';
  const gameId = 'keyword-ability-space-sculptor';
  ResolutionQueueManager.removeQueue(gameId);
  const ctx = { state, gameId, bumpSeq: () => {}, isReplaying: false };
  const queued = queueSpaceSculptorSectorChoices(ctx as any);
  const step = ResolutionQueueManager.getQueue(gameId).steps.find((entry: any) => entry?.spaceSculptorSectorChoice === true);
  ResolutionQueueManager.removeQueue(gameId);
  const resolved = tryResolveSpaceSculptorAbility(ctx as any, {
    description: 'Creatures in each sector can be blocked this turn only by creatures in the same sector.',
  }, 'p1');
  perm(state, 'src').sector = 'alpha';
  perm(state, 'foe').sector = 'beta';
  const blocked = canBlockAttacker(perm(state, 'foe'), perm(state, 'src'), state.battlefield, 'p2', state);
  return queued && step && resolved && blocked.canBlock === false
    ? null
    : `queued ${queued} step ${Boolean(step)} rule ${resolved} block ${blocked.canBlock}`;
}

function runCrew(): string | null {
  const state = keywordActionBoard();
  const vehicle = perm(state, 'src');
  vehicle.card.type_line = 'Artifact — Vehicle';
  vehicle.card.oracle_text = 'Crew 2';
  applyEvent({ state, bumpSeq: () => {}, inactive: new Set(), passesInRow: { value: 0 } } as any, {
    type: 'crewVehicle',
    playerId: 'p1',
    vehicleId: 'src',
    crewerIds: ['ally'],
  } as any);
  const crewer = perm(state, 'ally');
  return vehicle.crewed === true && crewer?.tapped === true ? null : `crewed ${vehicle.crewed} tapped ${crewer?.tapped}`;
}

function runSaddle(): string | null {
  const state = keywordActionBoard();
  const mount = perm(state, 'src');
  mount.card.oracle_text = 'Saddle {2}';
  applyEvent({ state, bumpSeq: () => {}, inactive: new Set(), passesInRow: { value: 0 } } as any, {
    type: 'saddleMount',
    playerId: 'p1',
    mountId: 'src',
    crewerIds: ['ally'],
  } as any);
  const crewer = perm(state, 'ally');
  return mount.saddled === true && crewer?.tapped === true ? null : `saddled ${mount.saddled} tapped ${crewer?.tapped}`;
}

function runPartner(): string | null {
  const partner = hasPartner({ oracleText: 'Partner', typeLine: 'Legendary Creature — Human', name: 'Source' } as any);
  const ordinary = hasPartner({ oracleText: 'Flying', typeLine: 'Legendary Creature — Human', name: 'Bear' } as any);
  return partner && !ordinary ? null : `partner ${partner} ordinary ${ordinary}`;
}

export function runKeywordAbilityLiveOutcome(name: string): string | null {
  if (name === 'paradigm') return runParadigm();
  if (name === 'rebound') return runRebound();
  if (name === 'phasing') return runPhasing();
  if (name === 'ascend') return runAscend();
  if (name === 'mayhem') return runMayhem();
  if (name === 'suspend') return runSuspend();
  if (name === 'sneak') return runSneak();
  if (name === 'space sculptor') return runSpaceSculptor();
  if (name === 'crew') return runCrew();
  if (name === 'saddle') return runSaddle();
  if (name === 'partner') return runPartner();
  if (name === 'demonstrate' || name === 'casualty' || name === 'conspire') return runOnCastKeyword(name);
  return runGapKeyword(name);
}

function runOnCastKeyword(name: string): string | null {
  const state = keywordActionBoard();
  const oracle = name === 'demonstrate' ? 'Demonstrate' : name === 'casualty' ? 'Casualty 2' : 'Conspire';
  const item: any = {
    id: 'spell',
    controller: 'p1',
    card: { id: 'spell-card', name: 'Source', oracle_text: oracle, type_line: 'Sorcery' },
    oracle_text: oracle,
    casualtyPaid: name === 'casualty',
    conspirePaid: name === 'conspire',
  };
  state.stack = [item];
  const gameId = `gap-${name}`;
  try {
    ResolutionQueueManager.removeQueue(gameId);
  } catch { /* no queue yet */ }
  const game = { id: gameId, state, bumpSeq() {} };
  try {
    applyOnCastKeywordsAfterSpellStacked({ game, gameId, playerId: 'p1', stackItem: item });
  } catch { /* copy persist can fail without a database; the stack copy is the outcome */ }
  if (name === 'demonstrate') {
    const queued = ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as any);
    ResolutionQueueManager.removeQueue(gameId);
    return queued.length > 0 ? null : 'demonstrate did not ask which opponent copies the spell';
  }
  const copies = (state.stack || []).length - 1;
  return copies === 1 ? null : `${name} copies ${copies}`;
}
