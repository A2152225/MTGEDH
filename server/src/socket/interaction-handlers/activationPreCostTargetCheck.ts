/**
 * CR 602.2b: an activated ability's targets are chosen before its costs are paid. Reject an activation
 * with no legal target before any cost handler taps, spends mana or logs "paid ... to activate".
 */
import type { PlayerID } from "../../../../shared/src/index.js";
import { reviewActivatedAbilityTargets } from "../../../../rules-engine/src/aiActivatedAbilityTargets.js";
import { canPermanentBeTargetedByPlayer, parseTargetRequirements } from "../../rules-engine/targeting.js";
import { permanentMatchesTargetTypes } from "../permanentTargetTypeFilter.js";
import { buildActivatedAbilityValidTargets } from "../resolutionActivatedAbilityTargetingUtils.js";
import { buildDependentPlayerObjectTargets, parseDependentPlayerObjectTarget } from "./activatedDependentPlayerTargets.js";
import type { ActivateBattlefieldAbilityContext } from "./interactionActivateBattlefieldAbilityContext.js";
import { isModalChooseModesEffectText } from "../../state/modules/inferTriggeredAbilityTargetMetadata.js";

/** Number of legal targets for the ability's first target requirement, or null when it has none to check. */
export function countActivationLegalTargets(
  game: any,
  pid: string,
  permanentId: string,
  cardName: string,
  permanent: any,
  abilityText: string,
  requiresTap: boolean,
): { legal: number; required: number } | null {
  const text = String(abilityText || '');
  if (isModalChooseModesEffectText(text)) return null;
  if (!/\btargets?\b/i.test(text)) return null;
  const board = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  const review = reviewActivatedAbilityTargets(game.state as any, pid as PlayerID, text, board, String(permanentId || ''));
  if (review.requiresTarget && review.legal.length === 0) return { legal: 0, required: 1 };
  const reqs = parseTargetRequirements(text, { gameState: game.state, controllerId: pid, sourceName: cardName, sourcePermanent: permanent });
  const types = Array.isArray(reqs.targetTypes) ? reqs.targetTypes.map((type) => String(type || '').toLowerCase()) : [];
  const required = Number(reqs.minTargets || 0);
  if (!reqs.needsTargets || types.length === 0 || required <= 0) return null;
  if (types.some((type) => type.startsWith('graveyard_'))) return null;
  const dependent = parseDependentPlayerObjectTarget(text);
  const legal = dependent
    ? buildDependentPlayerObjectTargets(game, pid, dependent).length
    : buildActivatedAbilityValidTargets(game, pid, reqs, { sourcePermanentId: permanentId, abilityText: text, sourceTapCost: requiresTap }).length;
  return { legal, required };
}

/** Fight needs a different legal creature. An empty board must refuse before any cost is paid. */
export function activationHasLegalFightTarget(
  game: any,
  pid: string,
  sourceId: string,
  controller: 'you' | 'opponent' | 'any',
): boolean {
  const board: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  return board.some((perm) => {
    if (!perm?.id || String(perm.id) === String(sourceId)) return false;
    if (!/\bcreature\b/i.test(String(perm.card?.type_line || ''))) return false;
    if (controller === 'you' && String(perm.controller) !== String(pid)) return false;
    if (controller === 'opponent' && String(perm.controller) === String(pid)) return false;
    return canPermanentBeTargetedByPlayer(perm, game.state, pid as any);
  });
}

/** Tap/untap target abilities with nothing legal refuse instead of opening an empty prompt. "Up to" still needs at least one option. */
export function activationHasEnoughTapUntapTargets(
  game: any,
  pid: string,
  sourceId: string,
  params: { types?: string[]; count?: number; excludeSource?: boolean; controller?: 'you' | 'opponent' | 'any' },
  effectText: string,
): boolean {
  const board: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  const who = params.controller || 'any';
  const legal = board.filter((perm) => {
    if (!perm?.id) return false;
    if (params.excludeSource && String(perm.id) === String(sourceId)) return false;
    if (who === 'you' && String(perm.controller) !== String(pid)) return false;
    if (who === 'opponent' && String(perm.controller) === String(pid)) return false;
    if (!permanentMatchesTargetTypes(perm, params.types || [], false)) return false;
    return canPermanentBeTargetedByPlayer(perm, game.state, pid as any);
  }).length;
  if (legal === 0) return false;
  if (/\bup to\b/i.test(effectText)) return true;
  return legal >= Math.max(1, Number(params.count) || 1);
}

export function rejectActivationWithoutLegalTargets(
  ctx: ActivateBattlefieldAbilityContext,
  abilityText: string,
  requiresTap: boolean,
): boolean {
  if (ctx.splitSecondLockActive) return false;
  const counted = countActivationLegalTargets(ctx.game, String(ctx.pid), String(ctx.permanentId), ctx.cardName, ctx.permanent, abilityText, requiresTap);
  if (!counted || counted.legal >= counted.required) return false;
  ctx.socket.emit('error', {
    code: 'NO_VALID_TARGETS',
    message: `${ctx.cardName}'s ability has no legal target.`,
  });
  return true;
}
