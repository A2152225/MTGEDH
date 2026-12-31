// "Exile all creatures. Each player creates a 0/0 ... token and puts a number of +1/+1 counters on it
// equal to the total power of creatures they controlled that were exiled this way." (Oversimplify)
// The stat is read before the removal (last known information) and each new token gets the total of
// the creatures its own controller had. Delegates each placement to the normal add_counter handler.
// Public: prepareRemovedThisWayCounters.
import type { OracleEffectStep } from './oracleIR';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';
import { readCurrentPower, readCurrentToughness } from './oracleIRExecutorCurrentPowerToughness';
import { permanentIsCreature } from './oracleIRExecutorCreatureStepUtils-handlers/oracleIRExecutorCreatureBattlefieldLookup';
import { cleanText, followingSteps, getScratch, noopStep, setScratch } from './oracleIRLinkedStepUtils';

const PER_PLAYER = /total (power|toughness) of (?:the )?creatures they controlled that were (exiled|destroyed|sacrificed) this way/;
const PRODUCER: Record<string, string> = { exiled: 'exile', destroyed: 'destroy', sacrificed: 'sacrifice' };

function perPlayerMatch(step: any): RegExpMatchArray | null {
  if (step?.kind !== 'add_counter' || !step.amount || step.amount.kind === 'number') return null;
  return cleanText(step.amount.raw).match(PER_PLAYER) ?? cleanText(step.raw).match(PER_PLAYER);
}

type Snapshot = Array<{ id: string; controller: string; value: number }>;

/** "... an X/X ... token ..., where X is the total power of the sacrificed creatures" (Corpse Cobble). */
function bindSacrificedTotalToken(loop: MainLoopStepFamilyCtx, step: any): OracleEffectStep {
  const where = /,?\s*where x is the total (power|toughness) of the sacrificed creatures/i;
  const match = String(step.raw || '').match(where);
  if (!match || typeof step.token !== 'string' || !/\bX\/X\b/.test(step.token)) return step;
  const stat: 'power' | 'toughness' = match[1].toLowerCase() === 'power' ? 'power' : 'toughness';
  const sacrificed = loop.lastSacrificedPermanents || loop.currentCtx.lastSacrificedPermanents || [];
  const total = Math.max(0, sacrificed.reduce((sum: number, entry: any) => sum + (Number(entry?.[stat]) || 0), 0));
  const size = total + '/' + total;
  return { ...step, token: step.token.replace(/\bX\/X\b/, size), raw: String(step.raw).replace(where, '').replace(/\bX\/X\b/, size) };
}

/** "Destroy all creatures target opponent controls. ... deals damage to that player equal to their total power." */
function theirTotalMatch(step: any): RegExpMatchArray | null {
  if (step?.kind !== 'deal_damage' || step.amount?.kind !== 'reference_amount') return null;
  return cleanText(step.amount.raw).match(/^their total (power|toughness)$/);
}

function bindTheirTotalDamage(loop: MainLoopStepFamilyCtx, step: any): OracleEffectStep | undefined {
  if (step.kind === 'destroy' || step.kind === 'exile') {
    const match = followingSteps(loop).map(theirTotalMatch).find(Boolean);
    if (!match || !/^(?:all|each) creatures?\b/.test(cleanText(step.target?.text))) return step;
    const read = match[1] === 'power' ? readCurrentPower : readCurrentToughness;
    const ctx: any = loop.currentCtx;
    const player = String(ctx.targetPlayerId || ctx.selectorContext?.targetPlayerId || '');
    const scoped = /\btarget (?:player|opponent) controls$/.test(cleanText(step.target?.text)) && player;
    const snapshot: Snapshot = ((loop.nextState.battlefield || []) as any[]).filter(permanentIsCreature)
      .filter((perm) => !scoped || String(perm.controller) === player)
      .map((perm) => ({ id: String(perm.id), controller: String(perm.controller), value: Number(read(loop.nextState, perm, ctx)) || 0 }));
    setScratch(loop, 'theirTotal', { snapshot, scoped: Boolean(scoped) });
    return step;
  }
  const tracked = theirTotalMatch(step) ? getScratch<{ snapshot: Snapshot; scoped: boolean }>(loop, 'theirTotal') : undefined;
  if (!tracked) return step;
  const remaining = new Set(((loop.nextState.battlefield || []) as any[]).map((perm) => String(perm.id)));
  const value = Math.max(0, tracked.snapshot.filter((e) => tracked.scoped || !remaining.has(e.id)).reduce((sum, e) => sum + e.value, 0));
  if (value === 0) return noopStep(loop, step, 'No damage: ' + step.raw);
  return { ...step, amount: { kind: 'number', value }, raw: String(step.raw).replace(/deals damage to (.+?) equal to their total (?:power|toughness)/i, 'deals ' + value + ' damage to $1') };
}

export function prepareRemovedThisWayCounters(loop: MainLoopStepFamilyCtx, step: OracleEffectStep): OracleEffectStep | undefined {
  const total = bindTheirTotalDamage(loop, step);
  if (total !== step) return total;
  if (step.kind === 'create_token') return bindSacrificedTotalToken(loop, step);
  if (step.kind === 'exile' || step.kind === 'destroy' || step.kind === 'sacrifice') {
    const match = followingSteps(loop).map(perPlayerMatch).find((m) => m && PRODUCER[m[2]] === step.kind);
    if (!match) return step;
    const read = match[1] === 'power' ? readCurrentPower : readCurrentToughness;
    const snapshot: Snapshot = ((loop.nextState.battlefield || []) as any[]).filter(permanentIsCreature).map((perm) => ({
      id: String(perm.id), controller: String(perm.controller), value: Number(read(loop.nextState, perm, loop.currentCtx)) || 0,
    }));
    setScratch(loop, 'removed', { snapshot });
    return step;
  }
  const current: any = step;
  const tracked = getScratch<{ snapshot: Snapshot; totals?: Record<string, number> }>(loop, 'removed');
  if (!tracked) return step;
  const board = (loop.nextState.battlefield || []) as any[];
  if (!tracked.totals) {
    const remaining = new Set(board.map((perm) => String(perm.id)));
    tracked.totals = {};
    for (const entry of tracked.snapshot) {
      if (!remaining.has(entry.id)) tracked.totals[entry.controller] = (tracked.totals[entry.controller] ?? 0) + entry.value;
    }
  }
  if (!perPlayerMatch(current)) return step;

  const created = (loop.lastCreatedTokenIds || []).map(String);
  let state = loop.nextState;
  const log: string[] = [];
  for (const id of created) {
    const token = board.find((perm) => String(perm.id) === id);
    const value = Math.max(0, tracked.totals[String(token?.controller)] ?? 0);
    if (!token || value === 0) continue;
    const one = {
      ...current, amount: { kind: 'number', value }, target: { kind: 'raw', text: 'those tokens' }, raw: 'put ' + value + ' ' + current.counter + ' counters on those tokens',
    } as OracleEffectStep;
    const result = loop.recurse(state, [one], {
      ...loop.currentCtx, lastCreatedTokenIds: [id], lastMovedBattlefieldPermanentIds: [id], lastAntecedentBattlefieldPermanentIds: [id],
      lastReferencedPermanentId: id, selectorContext: { ...(loop.currentCtx.selectorContext || {}), chosenObjectIds: [id] },
    } as any, loop.options);
    if (!result.appliedSteps.length) return step;
    state = result.state;
    log.push(...result.log);
    loop.absorbExecutionReplayMutations(result);
  }
  setScratch(loop, 'removed', undefined);
  loop.applyHandledStepResult(step, { applied: true, state, log: log.length ? log : ['No counters to put: ' + current.raw] });
  return undefined;
}
