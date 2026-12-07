/**
 * Chosen creature ids in the order they were chosen (targets order first).
 *
 * "You choose target creature an opponent controls, and that opponent chooses
 * target creature. ... destroy the creature you chose / the creature your
 * opponent chose" (Mogg Assassin): the creature you chose is the first chosen
 * target, and it is controlled by an opponent, so it must not be filtered by
 * controller. The creature your opponent chose is the second.
 */
import type { BattlefieldPermanent } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds';
import { permanentMatchesType } from './oracleIRExecutorBattlefieldOps';

function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((id) => String(id || '').trim()).filter(Boolean) : [];
}

export function orderedChosenCreatureIds(
  ctx: OracleIRExecutionContext,
  battlefield: readonly BattlefieldPermanent[],
): string[] {
  const ordered = Array.from(new Set([
    ...idList(ctx.selectorContext?.chosenObjectIds),
    ...idList((ctx as any).chosenObjectIds),
    ...idList((ctx as any).targets),
    ...idList((ctx as any).targetIds),
    ...collectBoundBattlefieldIds(ctx),
  ]));
  return ordered.filter((id) => {
    const perm = battlefield.find((p: any) => String((p as any)?.id || '').trim() === id);
    return Boolean(perm) && permanentMatchesType(perm as any, 'creature');
  });
}
