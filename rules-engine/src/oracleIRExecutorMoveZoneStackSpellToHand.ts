// Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
// Cluster: move_zone to hand when the target is a spell still on the stack
// (Sink into Stupor: "Return target spell or nonland permanent an opponent
// controls to its owner's hand."). Removes that spell so it does not resolve.
// Public entry symbol: tryApplyMoveZoneStackSpellToHand.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { tryReturnEnchantedGraveyardCreature } from './oracleIRExecutorMoveZoneEnchantedGraveyardCreature';
import { resolveOracleIrBoundTargetSpellId } from './oracleIrTargetBinding';
import { getControllerId } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';

function whatNamesATargetSpell(whatText: string): 'explicit' | 'pronoun' | null {
  if (/\btarget\s+spell\b/i.test(whatText)) return 'explicit';
  const normalized = whatText.replace(/\u2019/g, "'").trim().toLowerCase();
  if (normalized === 'it' || normalized === 'that spell' || normalized === 'the spell') return 'pronoun';
  return null;
}

function isStackSpellEntry(entry: any): boolean {
  const type = String(entry?.type || '').trim().toLowerCase();
  if (type === 'triggered_ability' || type === 'activated_ability' || type === 'ability' || type === 'mana_ability') {
    return false;
  }
  if (type === 'spell') return true;
  return Boolean(entry?.card) && type !== 'land';
}

function stackEntryMatchesId(entry: any, wantedId: string): boolean {
  if (!wantedId) return false;
  const id = String(entry?.id || '').trim();
  const cardId = String(entry?.card?.id || '').trim();
  return id === wantedId || cardId === wantedId;
}

export function tryApplyMoveZoneStackSpellToHand(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx: OracleIRExecutionContext,
): MoveZoneStepHandlerResult | undefined {
  const enchantedReturn = tryReturnEnchantedGraveyardCreature(state, step, ctx);
  if (enchantedReturn) return enchantedReturn;
  if (step.to !== 'hand' && step.to !== 'library') return undefined;
  const whatText = String(
    (step.what as { text?: string; raw?: string } | undefined)?.text
      || (step.what as { raw?: string } | undefined)?.raw
      || step.raw
      || '',
  ).trim();
  const naming = whatNamesATargetSpell(whatText);
  if (!naming) return undefined;

  const targetSpellId = resolveOracleIrBoundTargetSpellId(ctx);
  if (!targetSpellId) return undefined;

  const stack = Array.isArray((state as any).stack) ? [...((state as any).stack as any[])] : [];
  const spellIndex = stack.findIndex(
    (entry) => isStackSpellEntry(entry) && stackEntryMatchesId(entry, targetSpellId),
  );
  if (spellIndex < 0) {
    // "return it" can mean a permanent or a card already in a zone. Only an
    // explicit "target spell" is stuck when that spell is gone.
    if (naming === 'pronoun') return undefined;
    return {
      applied: false,
      message: `Skipped move zone (target spell unavailable): ${step.raw}`,
      reason: 'impossible_action',
      options: { persist: false },
    };
  }

  const spell = stack[spellIndex];
  const controllerId = getControllerId(ctx);
  const spellController = String(spell?.controller || spell?.card?.controller || '').trim();
  if (/\ban opponent controls\b/i.test(whatText) && spellController && controllerId && spellController === controllerId) {
    return {
      applied: false,
      message: `Skipped move zone (target spell is not an opponent's): ${step.raw}`,
      reason: 'impossible_action',
      options: { persist: false },
    };
  }

  const ownerId = String(
    spell?.owner
      || spell?.ownerId
      || spell?.card?.owner
      || spell?.controller
      || controllerId,
  ).trim() as PlayerID;
  const destZone = step.to === 'library' ? 'library' : 'hand';
  const placement = String(step.libraryPlacement || (ctx as any).libraryPlacement || ctx.selectorContext?.libraryPlacement || 'top').trim().toLowerCase() === 'bottom' ? 'bottom' : 'top';
  const card = {
    ...(spell?.card && typeof spell.card === 'object' ? spell.card : {}),
    id: String(spell?.card?.id || `${targetSpellId}-card`),
    name: String(spell?.card?.name || spell?.name || 'Returned Spell'),
    type_line: String(spell?.card?.type_line || 'Instant'),
    owner: ownerId,
    zone: destZone,
  };
  const updatedPlayers = (state.players || []).map((player: any) => {
    if (String(player?.id || '').trim() !== ownerId) return player;
    if (destZone === 'library') {
      const existingLib = Array.isArray(player?.library) ? [...player.library] : [];
      const nextLib = placement === 'bottom' ? [...existingLib, card] : [card, ...existingLib];
      return { ...player, library: nextLib };
    }
    const hand = Array.isArray(player?.hand) ? [...player.hand, card] : [card];
    return { ...player, hand };
  });
  const existingZones = (state as any).zones && typeof (state as any).zones === 'object' ? { ...(state as any).zones } : undefined;
  if (existingZones && existingZones[ownerId] && destZone === 'library') {
    const zLib = Array.isArray(existingZones[ownerId].library) ? [...existingZones[ownerId].library] : [];
    existingZones[ownerId] = {
      ...existingZones[ownerId],
      library: placement === 'bottom' ? [...zLib, card] : [card, ...zLib],
    };
  }
  const updatedStack = stack.filter((_, index) => index !== spellIndex);
  const spellName = String(card.name || 'spell');
  // The copy bridge runs after this step. Keep the stack object so a copy of
  // this spell can still be pushed once the original is in its owner's hand.
  const returnedSnapshots = {
    ...((state as any).oracleIrReturnedStackSpellSnapshots || {}),
    [String(spell?.id || targetSpellId)]: spell,
  };

  return buildAppliedResult({
    state: {
      ...(state as any),
      stack: updatedStack,
      players: updatedPlayers,
      ...(existingZones ? { zones: existingZones } : {}),
      oracleIrReturnedStackSpellSnapshots: returnedSnapshots,
    } as GameState,
    log: [destZone === 'library' ? `Put ${spellName} on ${placement} of its owner's library` : `Returned ${spellName} to its owner's hand`],
    movedCards: [card],
    fromZone: 'stack',
    toZone: destZone,
  }, ctx);
}
