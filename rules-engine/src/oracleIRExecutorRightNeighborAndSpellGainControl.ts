// Extracted from oracleIRExecutorBattlefieldGainControlSteps.ts (file-size split, no behavior change).
// "Each player gains control of a nonland permanent ... controlled by the player to their right" and
// gain-control of a spell on the stack.

import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { resolveOracleIrBoundTargetSpellId } from './oracleIrTargetBinding';
import { getStackItems } from './stackOperations';

export function tryApplyRightNeighborAndSpellGainControl(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'gain_control' }>,
  ctx: OracleIRExecutionContext,
  raw: string,
): BattlefieldStepHandlerResult | undefined {
  if (/each player gains control of a nonland permanent of your choice controlled by the player to their right/.test(raw)) {
    const playerIds = (state.players || []).map((player: any) => String(player?.id || '').trim()).filter(Boolean);
    if (playerIds.length < 2) {
      return {
        applied: false,
        message: `Skipped gain-control (unsupported player selector): ${step.raw}`,
        reason: 'unsupported_player_selector',
      };
    }
    const chosenIds = new Set(
      (Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : [])
        .map(id => String(id || '').trim())
        .filter(Boolean)
    );
    const battlefield = [...((state.battlefield || []) as BattlefieldPermanent[])];
    const nextBattlefield = battlefield.map((permanent: any) => {
      const permanentId = String(permanent?.id || '').trim();
      const currentController = String(permanent?.controller || '').trim();
      if (!currentController || permanentMatchesType(permanent, 'land')) return permanent;
      const playerIndex = playerIds.indexOf(currentController);
      if (playerIndex < 0) return permanent;
      const gainingPlayerId = playerIds[(playerIndex + playerIds.length - 1) % playerIds.length];
      if (!gainingPlayerId || gainingPlayerId === currentController) return permanent;
      if (chosenIds.size > 0 && !chosenIds.has(permanentId)) return permanent;
      return { ...permanent, controller: gainingPlayerId, summoningSickness: true };
    });
    return {
      applied: true,
      state: { ...(state as any), battlefield: nextBattlefield } as GameState,
      log: ['Each player gained control of a nonland permanent from the player to their right'],
    };
  }

  const gainControlWhatText = step.what?.kind === 'raw' ? String(step.what.text || '').trim() : '';
  if (/\bspell\b/i.test(gainControlWhatText)) {
    const resolvedSpellControllers = resolvePlayers(state, step.newController, ctx);
    if (resolvedSpellControllers.length !== 1) {
      return {
        applied: false,
        message: `Skipped gain-control (unsupported player selector): ${step.raw}`,
        reason: 'unsupported_player_selector',
      };
    }
    const spellController = String(resolvedSpellControllers[0] || '').trim();
    if (!spellController) {
      return {
        applied: false,
        message: `Skipped gain-control (unsupported player selector): ${step.raw}`,
        reason: 'unsupported_player_selector',
      };
    }

    const stack = [...getStackItems((state as any)?.stack)];
    const sourceId = String(ctx.sourceId || '').trim();
    const boundSpellId = resolveOracleIrBoundTargetSpellId(ctx);
    const chosenIds = (Array.isArray(ctx.selectorContext?.chosenObjectIds)
      ? ctx.selectorContext.chosenObjectIds
      : []
    ).map((id) => String(id || '').trim()).filter(Boolean);
    const chosenStackId = chosenIds.find((id) =>
      stack.some((item) => String((item as any)?.id || '').trim() === id && id !== sourceId)
    );
    const otherSpells = stack.filter((item) => {
      const id = String((item as any)?.id || '').trim();
      if (!id || id === sourceId) return false;
      const type = String((item as any)?.type || 'spell').trim().toLowerCase();
      return !type || type === 'spell';
    });
    const targetSpellId = boundSpellId || chosenStackId || (otherSpells.length === 1
      ? String((otherSpells[0] as any)?.id || '').trim()
      : '');

    if (!targetSpellId) {
      return {
        applied: false,
        message: `Skipped gain-control (no deterministic target spell): ${step.raw}`,
        reason: otherSpells.length > 1 ? 'player_choice_required' : 'no_deterministic_target',
        ...(otherSpells.length > 1
          ? {
              options: {
                classification: 'player_choice' as const,
                metadata: {
                  candidateSpellIds: otherSpells
                    .map((item) => String((item as any)?.id || '').trim())
                    .filter(Boolean),
                },
              },
            }
          : {}),
      };
    }

    const spellIndex = stack.findIndex(
      (item) => String((item as any)?.id || '').trim() === targetSpellId
    );
    if (spellIndex < 0) {
      return {
        applied: false,
        message: `Skipped gain-control (target spell not on stack): ${step.raw}`,
        reason: 'impossible_action',
      };
    }

    const targetSpell = { ...(stack[spellIndex] as any) };
    targetSpell.controller = spellController;
    if (targetSpell.controllerId !== undefined) {
      targetSpell.controllerId = spellController;
    }
    stack[spellIndex] = targetSpell;

    const nextState = Array.isArray((state as any)?.stack)
      ? { ...(state as any), stack }
      : (state as any)?.stack && typeof (state as any).stack === 'object'
        ? { ...(state as any), stack: { ...((state as any).stack as object), objects: stack } }
        : { ...(state as any), stack };

    return {
      applied: true,
      state: nextState as GameState,
      log: [`${targetSpellId} changes controller to ${spellController}`],
    };
  }
  return undefined;
}
