import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

type UnlessPaysMana = Extract<OracleEffectStep, { kind: 'unless_pays_mana' }>;

export function isCounterUnlessPaysStep(step: OracleEffectStep | undefined): boolean {
  if (!step || step.kind !== 'unless_pays_mana') return false;
  const nested = Array.isArray((step as any).steps) ? (step as any).steps as OracleEffectStep[] : [];
  return nested.some((entry) => entry?.kind === 'counter_spell');
}

function findStackObject(state: GameState, id: unknown): any | undefined {
  const wanted = String(id || '').trim();
  if (!wanted) return undefined;
  const stack = (state.stack || []) as any[];
  return stack.find((item) => String(item?.id || '').trim() === wanted)
    || stack.find((item) => String(item?.card?.id || '').trim() === wanted);
}

/**
 * The stack object whose controller pays when an effect counters a spell or ability
 * "unless its controller pays". Earlier reveals, discards, or other targets in the same
 * effect must not change which object "its" refers to.
 */
export function resolveCounterUnlessPaysStackObject(
  state: GameState,
  step: UnlessPaysMana,
  ctx: OracleIRExecutionContext,
): any | undefined {
  if (!isCounterUnlessPaysStep(step)) return undefined;
  if (step.who?.kind !== 'controller_of_referenced_object') return undefined;
  const bound = String(ctx.targetSpellId || ctx.selectorContext?.targetSpellId || '').trim();
  if (bound) return findStackObject(state, bound);

  const chosen = [
    ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext!.chosenObjectIds! : []),
  ].map((id) => String(id || '').trim()).filter(Boolean);
  const sourceId = String(ctx.sourceId || '').trim();
  const chosenStack = chosen
    .map((id) => findStackObject(state, id))
    .filter((item) => item && String(item.id) !== sourceId && String(item.card?.id || '') !== sourceId);
  if (chosenStack.length === 1) return chosenStack[0];

  // A continuation after a preceding choice may lose the binding; the resolving
  // stack object still records the targets announced when it was cast or activated.
  const stack = (state.stack || []) as any[];
  const source = stack.find((item) => sourceId && (
    String(item?.id || '') === sourceId
    || String(item?.card?.id || '') === sourceId
  ));
  if (source && Array.isArray(source.targets)) {
    const targets = source.targets
      .map((target: any) => findStackObject(state, target && typeof target === 'object' ? (target.id ?? target.targetId) : target))
      .filter((item: any) => item && item !== source);
    if (targets.length === 1) return targets[0];
  }
  return undefined;
}

export function resolveCounterUnlessPaysPlayer(
  state: GameState,
  step: UnlessPaysMana,
  ctx: OracleIRExecutionContext,
): PlayerID | undefined {
  const item = resolveCounterUnlessPaysStackObject(state, step, ctx);
  if (!item) return undefined;
  const controller = String(item.controller || item.controllerId || item.owner || '').trim();
  if (!controller) return undefined;
  return (state.players || []).some((player) => String(player?.id || '').trim() === controller)
    ? controller as PlayerID
    : undefined;
}
