/**
 * Origin parent: oracleIRExecutorBattlefieldGrantStaticAbilityStep.ts
 * Cluster: "unlock a locked door of [up to one] target Room you control"
 *   (Ghostly Keybearer).
 * Public: tryApplyUnlockRoomDoorGrant
 * Leaf must not import oracleIRExecutorMainLoop.ts or oracleIRExecutorBattlefieldStepHandlers.ts.
 */

import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds';

function grantEffectText(step: Extract<OracleEffectStep, { kind: 'grant_static_ability' }>): string {
  return [
    ...(Array.isArray(step.effectText) ? step.effectText : []),
    ...(Array.isArray(step.abilities) ? step.abilities : []),
    String(step.raw || ''),
  ].join(' ');
}

function isUnlockRoomDoorGrant(step: Extract<OracleEffectStep, { kind: 'grant_static_ability' }>): boolean {
  return /\bunlock a locked door of (?:up to one )?target room you control\b/i.test(grantEffectText(step));
}

function isRoomPermanent(permanent: BattlefieldPermanent | undefined): boolean {
  return /\broom\b/i.test(String((permanent as { card?: { type_line?: string }; type_line?: string } | undefined)?.card?.type_line
    || (permanent as { type_line?: string } | undefined)?.type_line
    || ''));
}

function roomHasLockedDoor(permanent: BattlefieldPermanent): boolean {
  const unlocked = Array.isArray((permanent as { unlockedDoors?: unknown }).unlockedDoors)
    ? ((permanent as unknown as { unlockedDoors: unknown[] }).unlockedDoors)
      .map((entry) => Number(entry))
      .filter((n) => n === 0 || n === 1)
    : null;
  if (unlocked) return unlocked.length < 2;
  return (permanent as { doorLocked?: boolean }).doorLocked === true;
}

function unlockRoomDoorOnPermanent(permanent: BattlefieldPermanent): BattlefieldPermanent {
  const faces = Array.isArray((permanent as { card?: { card_faces?: unknown[] } }).card?.card_faces)
    ? (permanent as { card: { card_faces: Array<{ type_line?: string }> } }).card.card_faces
    : [];
  const dualDoor = faces.length >= 2 && faces.slice(0, 2).every((face) => /\broom\b/i.test(String(face?.type_line || '')));
  if (dualDoor) {
    const unlocked = Array.isArray((permanent as { unlockedDoors?: unknown }).unlockedDoors)
      ? ((permanent as unknown as { unlockedDoors: unknown[] }).unlockedDoors)
        .map((entry) => Number(entry))
        .filter((n): n is 0 | 1 => n === 0 || n === 1)
      : [];
    const nextDoor = ([0, 1] as const).find((faceIndex) => !unlocked.includes(faceIndex));
    if (nextDoor == null) return permanent;
    const unlockedDoors = [...unlocked, nextDoor];
    return {
      ...permanent,
      unlockedDoors,
      unlockedDoorCount: unlockedDoors.length,
      doorLocked: unlockedDoors.length < 2,
      justUnlockedDoor: true,
    } as BattlefieldPermanent;
  }
  return {
    ...permanent,
    doorLocked: false,
    justUnlockedDoor: true,
  } as BattlefieldPermanent;
}

export function tryApplyUnlockRoomDoorGrant(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'grant_static_ability' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  if (!isUnlockRoomDoorGrant(step)) return null;

  const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
  const controllerId = String(ctx.controllerId || '').trim();
  const optional = /\bup to one target room you control\b/i.test(grantEffectText(step));
  const boundIds = collectBoundBattlefieldIds(ctx);
  const boundRooms = battlefield.filter((permanent) => {
    const id = String(permanent?.id || '').trim();
    if (!id || !boundIds.includes(id) || !isRoomPermanent(permanent)) return false;
    if (controllerId && String(permanent.controller || '').trim() !== controllerId) return false;
    return roomHasLockedDoor(permanent);
  });
  const legalRooms = battlefield.filter((permanent) => {
    if (!isRoomPermanent(permanent) || !roomHasLockedDoor(permanent)) return false;
    if (controllerId && String(permanent.controller || '').trim() !== controllerId) return false;
    return true;
  });

  if (boundRooms.length === 0) {
    if (optional && ctx.interactivePlayerChoices === true && legalRooms.length > 0) {
      return {
        applied: false,
        message: `Skipped unlock-door grant (needs player choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    if (optional) {
      return { applied: true, state, log: ['Chose no Room to unlock'] };
    }
    if (legalRooms.length === 1 && ctx.interactivePlayerChoices !== true) {
      boundRooms.push(legalRooms[0]!);
    } else if (legalRooms.length === 0) {
      return { applied: true, state, log: ['No locked Room to unlock'] };
    } else {
      return {
        applied: false,
        message: `Skipped unlock-door grant (needs player choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
  }

  const targetId = String(boundRooms[0]?.id || '').trim();
  const nextBattlefield = battlefield.map((permanent) =>
    String(permanent?.id || '').trim() === targetId ? unlockRoomDoorOnPermanent(permanent) : permanent,
  );
  return {
    applied: true,
    state: { ...(state as GameState), battlefield: nextBattlefield } as GameState,
    log: [`Unlocked a locked door of ${targetId}`],
  };
}
