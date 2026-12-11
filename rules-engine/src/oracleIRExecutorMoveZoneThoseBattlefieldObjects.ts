/**
 * Origin parent: oracleIRExecutorMoveZoneGuardsUnsupportedSelectorEarlyOut.ts
 * Cluster: "Return those creatures / those permanents to their owners' hands"
 * when those objects are already on the battlefield (the spell's chosen targets,
 * or permanents a previous step named). Cards in a graveyard, hand, exile, or
 * library stay on the existing "those cards" path.
 * Public entry: tryReturnThoseBattlefieldObjectsToOwnersHands
 */
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import { moveBattlefieldPermanentsByIdToOwnersHands } from './oracleIRExecutorBattlefieldOps';
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';
import { getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';

function whatText(step: MoveZoneGuardArgs['step']): string {
  return String((step.what as { text?: string; raw?: string } | undefined)?.text
    || (step.what as { raw?: string } | undefined)?.raw
    || '')
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase();
}

export function tryReturnThoseBattlefieldObjectsToOwnersHands(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  if (args.contextualBoundCardIds.length > 0) return undefined;
  if (args.step.to !== 'hand') return undefined;
  const what = whatText(args.step);
  const creatures = /^(?:each of )?those creatures$/.test(what);
  const permanents = /^(?:each of )?those permanents$/.test(what);
  if (!creatures && !permanents) return undefined;

  const onBoard = new Map<string, unknown>();
  for (const permanent of (args.nextState.battlefield || []) as unknown[]) {
    const id = String((permanent as { id?: string })?.id || '').trim();
    if (id) onBoard.set(id, permanent);
  }

  const wanted: string[] = [];
  const seen = new Set<string>();
  const consider = (id: unknown) => {
    const normalized = String(id || '').trim();
    if (!normalized || seen.has(normalized) || !onBoard.has(normalized)) return;
    if (creatures && !hasExecutorClass(onBoard.get(normalized), 'creature')) return;
    seen.add(normalized);
    wanted.push(normalized);
  };

  for (const id of getChosenObjectIds(args.ctx)) consider(id);
  for (const id of args.ctx.lastAntecedentBattlefieldPermanentIds || []) consider(id);
  const selectorAntecedents = (args.ctx.selectorContext as { lastAntecedentBattlefieldPermanentIds?: readonly string[] } | undefined)
    ?.lastAntecedentBattlefieldPermanentIds;
  for (const id of selectorAntecedents || []) consider(id);
  if (wanted.length === 0) return undefined;

  const moved = moveBattlefieldPermanentsByIdToOwnersHands(args.nextState, wanted, args.ctx);
  if (moved.log.length === 0) return undefined;
  return args.finalizeAppliedResult({
    state: moved.state,
    log: moved.log,
    movedPermanentIds: wanted,
    lastMovedBattlefieldPermanentIds: wanted,
  });
}
