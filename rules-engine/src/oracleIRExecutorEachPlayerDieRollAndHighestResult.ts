/**
 * rules-engine/src/oracleIRExecutorEachPlayerDieRollAndHighestResult.ts
 *
 * Cluster: "each player rolls a dN" and the follow-up "if one or more opponents had the highest result,
 * this creature can't attack those players or planeswalkers they control this combat" (Chaos Dragon).
 *
 * - applyEachPlayerRollDieStep: every player still in the game rolls; each result is stamped on
 *   state.lastDieRollByPlayer[playerId] (the same ledger single-player rolls use), and the opponents whose
 *   result equals the highest result among all rollers are recorded on state.lastEachPlayerDieRoll.
 * - evaluateOpponentHadHighestRollResult: reads that record (undefined when no each-player roll happened).
 * - tryApplyCantAttackHighestRollOpponentsGrant: marks the source creature with a per-player
 *   cantAttackPlayers entry (until: 'this_combat') for each of those opponents. Combat legality already
 *   refuses an attack against a defending player listed there; entries expire when the turn or combat
 *   phase changes.
 *
 * Public: applyEachPlayerRollDieStep, evaluateOpponentHadHighestRollResult,
 *   tryApplyCantAttackHighestRollOpponentsGrant, isThisCombatAttackRestrictionExpired.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { resolvePlayers } from './oracleIRExecutorPlayerResolvePlayers';
import { performDieRoll } from './dieRoll';

type EachPlayerRollRecord = {
  readonly sides: number;
  readonly controllerId: string;
  readonly results: Record<string, number>;
  readonly highest: number;
  readonly opponentsWithHighest: readonly string[];
  readonly turnNumber: number;
};

function readForcedDieResults(ctx: OracleIRExecutionContext | undefined): number[] {
  const raw = (ctx as any)?.dieRollResults ?? (ctx as any)?.selectorContext?.dieRollResults;
  if (!Array.isArray(raw)) return [];
  return raw.map((value) => Number(value)).filter((value) => Number.isFinite(value));
}

function combatIndex(state: GameState, controllerId: string): number {
  const value = Number((state as any)?.combatPhasesThisTurn?.[controllerId]);
  return Number.isFinite(value) ? value : 0;
}

export function applyEachPlayerRollDieStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'roll_die' }>,
  controllerId: PlayerID | undefined,
  ctx: OracleIRExecutionContext,
): { state: GameState; log: string[]; applied: boolean } | null {
  const whoKind = String((step.who as any)?.kind || '');
  if (whoKind !== 'each_player' && whoKind !== 'each_opponent') return null;
  if (!controllerId) return null;
  const players = resolvePlayers(state, step.who, ctx).map((id) => String(id));
  if (players.length === 0) return null;
  const sides = Math.max(2, Number(step.sides) || 6);
  const forced = readForcedDieResults(ctx);
  const results: Record<string, number> = {};
  players.forEach((playerId, index) => {
    const forcedValue = forced.length > 0 ? forced[Math.min(index, forced.length - 1)] : undefined;
    const value = forcedValue !== undefined && forcedValue >= 1 && forcedValue <= sides
      ? forcedValue
      : Number((performDieRoll(playerId as PlayerID, sides) as any).result);
    results[playerId] = value;
  });
  const values = Object.values(results);
  const highest = Math.max(...values);
  const opponentsWithHighest = players.filter((playerId) => playerId !== String(controllerId) && results[playerId] === highest);
  const next: any = { ...(state as any) };
  next.lastDieRollByPlayer = { ...(next.lastDieRollByPlayer || {}) };
  const timestamp = Date.now();
  for (const playerId of players) {
    next.lastDieRollByPlayer[playerId] = { sides, count: 1, result: results[playerId], results: [results[playerId]], timestamp };
  }
  const record: EachPlayerRollRecord = {
    sides,
    controllerId: String(controllerId),
    results,
    highest,
    opponentsWithHighest,
    turnNumber: Number((state as any)?.turnNumber ?? 0) || 0,
  };
  next.lastEachPlayerDieRoll = record;
  const summary = players.map((playerId) => playerId + '=' + results[playerId]).join(', ');
  return {
    state: next as GameState,
    log: ['[oracle-ir] each player rolled d' + sides + ': ' + summary],
    applied: true,
  };
}

export function evaluateOpponentHadHighestRollResult(
  state: GameState,
  controllerId: string | undefined,
): boolean | undefined {
  const record = (state as any)?.lastEachPlayerDieRoll as EachPlayerRollRecord | undefined;
  if (!record || !record.results) return undefined;
  if (controllerId && record.controllerId && record.controllerId !== String(controllerId)) return undefined;
  return Array.isArray(record.opponentsWithHighest) && record.opponentsWithHighest.length > 0;
}

export function tryApplyCantAttackHighestRollOpponentsGrant(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'grant_static_ability' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  if (!/^this creature can't attack those players or planeswalkers they control this combat\.?$/.test(raw)) return null;
  const record = (state as any)?.lastEachPlayerDieRoll as EachPlayerRollRecord | undefined;
  const sourceId = String(ctx.sourceId || '').trim();
  const controllerId = String(ctx.controllerId || '').trim();
  const opponents = record && Array.isArray(record.opponentsWithHighest) ? record.opponentsWithHighest : [];
  if (!sourceId || opponents.length === 0) {
    return { applied: true, state, log: ['No opponent had the highest result: ' + step.raw] };
  }
  let stamped = false;
  const battlefield = ((state.battlefield || []) as any[]).map((perm: any) => {
    if (String(perm?.id || '').trim() !== sourceId) return perm;
    stamped = true;
    const cantAttackPlayers = { ...(perm.cantAttackPlayers || {}) };
    for (const playerId of opponents) {
      cantAttackPlayers[playerId] = {
        until: 'this_combat',
        turnNumber: Number((state as any)?.turnNumber ?? 0) || 0,
        combatPhase: combatIndex(state, controllerId),
        sourceId,
      };
    }
    return { ...perm, cantAttackPlayers };
  });
  if (!stamped) return { applied: true, state, log: ['Source left the battlefield: ' + step.raw] };
  return {
    applied: true,
    state: { ...(state as any), battlefield } as GameState,
    log: ['This creature can\'t attack ' + opponents.join(', ') + ' or planeswalkers they control this combat'],
  };
}

/** True when a cantAttackPlayers entry limited to "this combat" belongs to an earlier turn or combat. */
export function isThisCombatAttackRestrictionExpired(entry: any, state: any, attackerControllerId?: string): boolean {
  if (!entry || typeof entry !== 'object' || entry.until !== 'this_combat') return false;
  const turn = Number(state?.turnNumber ?? 0) || 0;
  if (Number(entry.turnNumber ?? 0) !== turn) return true;
  const controller = String(attackerControllerId || '').trim();
  if (entry.combatPhase !== undefined && controller) {
    const current = Number(state?.combatPhasesThisTurn?.[controller]);
    if (Number.isFinite(current) && current !== Number(entry.combatPhase)) return true;
  }
  return false;
}
