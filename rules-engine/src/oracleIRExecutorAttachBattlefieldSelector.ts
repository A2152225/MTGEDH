// Extracted from oracleIRExecutorAttachStepHandlers.ts (40KB headroom).
// Resolves the battlefield permanent an attach step attaches to (or, for "attach it", the attachment),
// including the "target creature other than enchanted creature" bound-target case.

import type { BattlefieldPermanent, GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { parseSimpleBattlefieldSelector } from './oracleIRExecutorBattlefieldParser';
import { permanentMatchesFilteredBattlefieldDescriptor } from './oracleIRFilteredBattlefieldDescriptors';
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';
import { canPermanentLegallyAttachTo } from './oracleIRExecutorAttachLegality';
import { resolveSelfEnterTriggerAttachIt } from './oracleIRExecutorAttachSelfEnterIt';
import { resolveAttachTargetOtherThanEnchantedCreature } from './oracleIRExecutorAttachOtherThanEnchantedTarget';

export function getControllerId(ctx: OracleIRExecutionContext): PlayerID {
  return (String(ctx.controllerId || '').trim() || ctx.controllerId) as PlayerID;
}

export function getChosenObjectIds(ctx: OracleIRExecutionContext): readonly string[] {
  return Array.isArray(ctx.selectorContext?.chosenObjectIds)
    ? ctx.selectorContext.chosenObjectIds.map(id => String(id || '').trim()).filter(Boolean)
    : [];
}

export function normalizeAttachText(value: string): string {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveBattlefieldPermanentBySelector(
  state: GameState,
  selectorText: string,
  ctx: OracleIRExecutionContext,
  lastMovedBattlefieldPermanentIds: readonly string[]
): string | 'player_choice_required' | '' {
  const normalized = normalizeAttachText(selectorText);
  const battlefield = [...((state.battlefield || []) as BattlefieldPermanent[])];
  const controllerId = getControllerId(ctx);
  const chosenObjectIds = getChosenObjectIds(ctx);

  if (normalized === 'that creature' || normalized === 'that permanent') {
    const movedIds = lastMovedBattlefieldPermanentIds.map((id) => String(id || '').trim()).filter(Boolean);
    const matchingMoved = movedIds.filter((id) => {
      const perm = battlefield.find((entry) => String((entry as any)?.id || '').trim() === id) as any;
      if (!perm) return false;
      return hasExecutorClass(perm, normalized === 'that creature' ? 'creature' : 'permanent');
    });
    if (matchingMoved.length === 1) return matchingMoved[0];
    if (matchingMoved.length > 1) return 'player_choice_required';
    return String(ctx.targetCreatureId || ctx.targetPermanentId || '').trim();
  }

  if (normalized === 'it') {
    const movedIds = lastMovedBattlefieldPermanentIds.map((id) => String(id || '').trim()).filter(Boolean);
    if (movedIds.length === 1) return movedIds[0];
    if (movedIds.length > 1) return 'player_choice_required';
    const contextualTargetId = String(ctx.targetCreatureId || ctx.targetPermanentId || '').trim();
    return contextualTargetId || resolveSelfEnterTriggerAttachIt(state, ctx);
  }

  if (normalized === 'the chosen creature') {
    const chosenCreatures = chosenObjectIds.filter(id => {
      const perm = battlefield.find(entry => String((entry as any)?.id || '').trim() === id) as any;
      return Boolean(perm && hasExecutorClass(perm, 'creature'));
    });
    if (chosenCreatures.length === 1) return chosenCreatures[0];
    if (chosenCreatures.length > 1) return 'player_choice_required';
    if (chosenObjectIds.length === 1) return chosenObjectIds[0];
    if (chosenObjectIds.length > 1) return 'player_choice_required';
    return String(ctx.targetCreatureId || ctx.targetPermanentId || '').trim();
  }

  if (normalized === 'this creature' || normalized === 'this permanent') {
    return String(ctx.sourceId || '').trim();
  }

  if (normalized === 'target creature' || normalized === 'target creature you control') {
    const youControlOnly = normalized === 'target creature you control';
    const matches = battlefield.filter(
      perm => (!youControlOnly || (perm as any)?.controller === controllerId) && hasExecutorClass(perm as any, 'creature')
    );
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length >= 1) {
      const sorted = [...preferred].sort((left, right) =>
        String((left as any)?.id || '').trim().localeCompare(String((right as any)?.id || '').trim())
      );
      return String((sorted[0] as any)?.id || '').trim();
    }
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return String(ctx.targetCreatureId || ctx.targetPermanentId || '').trim();
  }

  if (normalized === 'her') {
    return String(ctx.targetCreatureId || ctx.targetPermanentId || '').trim();
  }

  if (/^target land you control$/.test(normalized) || /^target land$/.test(normalized)) {
    const matches = battlefield.filter(
      perm => (perm as any)?.controller === controllerId && hasExecutorClass(perm as any, 'land')
    );
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length >= 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return '';
  }

  if (/^target non-([a-z]+) creature you control$/.test(normalized)) {
    const excluded = String(normalized.match(/^target non-([a-z]+) creature you control$/)?.[1] || '').toLowerCase();
    const matches = battlefield.filter(
      perm =>
        (perm as any)?.controller === controllerId &&
        hasExecutorClass(perm as any, 'creature') &&
        !new RegExp(`\\b${excluded.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(
          String((perm as any)?.type_line || (perm as any)?.card?.type_line || ''),
        )
    );
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return '';
  }

  const targetSubtypeYouControl = normalized.match(/^target ([a-z][a-z -]+) you control$/);
  if (targetSubtypeYouControl) {
    const subtype = String(targetSubtypeYouControl[1] || '').trim().toLowerCase();
    if (subtype === 'land') return '';
    const matches = battlefield.filter(
      perm =>
        (perm as any)?.controller === controllerId &&
        hasExecutorClass(perm as any, 'creature') &&
        String((perm as any)?.type_line || (perm as any)?.card?.type_line || '')
          .toLowerCase()
          .includes(subtype)
    );
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    return 'player_choice_required';
  }

  if (/^target legendary creature you control$/.test(normalized)) {
    const matches = battlefield.filter(
      perm =>
        (perm as any)?.controller === controllerId &&
        hasExecutorClass(perm as any, 'creature') &&
        String((perm as any)?.type_line || (perm as any)?.card?.type_line || '')
          .toLowerCase()
          .includes('legendary')
    );
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return '';
  }

  if (/^target knight you control$/.test(normalized)) {
    const matches = battlefield.filter(
      perm =>
        (perm as any)?.controller === controllerId &&
        hasExecutorClass(perm as any, 'creature') &&
        String((perm as any)?.type_line || (perm as any)?.card?.type_line || '')
          .toLowerCase()
          .includes('knight')
    );
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return '';
  }

  if (/^up to one target creature you control$/.test(normalized)) {
    const matches = battlefield.filter(
      perm => (perm as any)?.controller === controllerId && hasExecutorClass(perm as any, 'creature')
    );
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return '';
  }

  if (/^target attacking creature$/.test(normalized)) {
    const attackersByPlayer = ((state as any)?.attackersDeclaredThisCombatByPlayer || {}) as Record<string, string[]>;
    const attackerIds = new Set(
      (Array.isArray(attackersByPlayer[controllerId]) ? attackersByPlayer[controllerId] : [])
        .map(id => String(id || '').trim())
        .filter(Boolean)
    );
    const matches = battlefield.filter(perm => {
      const permId = String((perm as any)?.id || '').trim();
      return attackerIds.has(permId) || (perm as any)?.isAttacking === true;
    });
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 0) return String((matches[0] as any)?.id || '').trim();
    const fallback = String(ctx.targetCreatureId || ctx.targetPermanentId || '').trim();
    return fallback || '';
  }

  if (/^another creature$/.test(normalized)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const excludeList = Array.isArray((ctx.selectorContext as any)?.excludeAttachTargetIds)
      ? ((ctx.selectorContext as any).excludeAttachTargetIds as unknown[]).map(id => String(id || '').trim()).filter(Boolean)
      : [];
    const anchorId = excludeList.length > 0 ? String(ctx.targetPermanentId || ctx.targetCreatureId || '').trim() : sourceId;
    const excludedIds = new Set([anchorId, ...excludeList].filter(Boolean));
    const attachmentPerm = excludeList.length === 1
      ? battlefield.find(perm => String((perm as any)?.id || '').trim() === excludeList[0])
      : undefined;
    const matches = battlefield.filter(perm => {
      const permId = String((perm as any)?.id || '').trim();
      if (!permId || excludedIds.has(permId)) return false;
      if (!hasExecutorClass(perm as any, 'creature')) return false;
      if (attachmentPerm && !canPermanentLegallyAttachTo(attachmentPerm, perm)) return false;
      return true;
    });
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return excludeList.length > 0 ? '' : String(ctx.targetCreatureId || '').trim();
  }

  if (/^another permanent with the same controller$/.test(normalized)) {
    const anchorId = String(ctx.targetPermanentId || ctx.targetCreatureId || '').trim();
    const anchor = battlefield.find(perm => String((perm as any)?.id || '').trim() === anchorId) as any;
    const anchorController = String(anchor?.controller || controllerId).trim();
    const excludedIds = new Set(
      [
        anchorId,
        ...(Array.isArray((ctx.selectorContext as any)?.excludeAttachTargetIds)
          ? (ctx.selectorContext as any).excludeAttachTargetIds
          : []),
      ]
        .map(id => String(id || '').trim())
        .filter(Boolean)
    );
    const excludeList = Array.isArray((ctx.selectorContext as any)?.excludeAttachTargetIds)
      ? ((ctx.selectorContext as any).excludeAttachTargetIds as unknown[]).map(id => String(id || '').trim()).filter(Boolean)
      : [];
    const attachmentPerm = excludeList.length === 1
      ? battlefield.find(perm => String((perm as any)?.id || '').trim() === excludeList[0])
      : undefined;
    const matches = battlefield.filter(perm => {
      const permId = String((perm as any)?.id || '').trim();
      if (!permId || excludedIds.has(permId)) return false;
      if (String((perm as any)?.controller || '').trim() !== anchorController) return false;
      if (attachmentPerm && !canPermanentLegallyAttachTo(attachmentPerm, perm)) return false;
      return true;
    });
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return '';
  }

  if (/^another permanent of that type$/.test(normalized)) {
    const anchorId = String(ctx.targetPermanentId || ctx.targetCreatureId || '').trim();
    const anchor = battlefield.find(perm => String((perm as any)?.id || '').trim() === anchorId) as any;
    const excludedIds = new Set(
      [
        anchorId,
        ...(Array.isArray((ctx.selectorContext as any)?.excludeAttachTargetIds)
          ? (ctx.selectorContext as any).excludeAttachTargetIds
          : []),
      ]
        .map(id => String(id || '').trim())
        .filter(Boolean)
    );
    const hostIsCreature = Boolean(anchor && hasExecutorClass(anchor as any, 'creature'));
    const hostIsLand = Boolean(anchor && hasExecutorClass(anchor as any, 'land'));
    const excludeList = Array.isArray((ctx.selectorContext as any)?.excludeAttachTargetIds)
      ? ((ctx.selectorContext as any).excludeAttachTargetIds as unknown[]).map(id => String(id || '').trim()).filter(Boolean)
      : [];
    const attachmentPerm = excludeList.length === 1
      ? battlefield.find(perm => String((perm as any)?.id || '').trim() === excludeList[0])
      : undefined;
    const matches = battlefield.filter(perm => {
      const permId = String((perm as any)?.id || '').trim();
      if (!permId || excludedIds.has(permId)) return false;
      if (attachmentPerm && !canPermanentLegallyAttachTo(attachmentPerm, perm)) return false;
      if (hostIsCreature) return hasExecutorClass(perm as any, 'creature');
      if (hostIsLand) return hasExecutorClass(perm as any, 'land');
      return false;
    });
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
    return '';
  }

  const otherThanEnchanted = resolveAttachTargetOtherThanEnchantedCreature(normalized, battlefield, ctx, chosenObjectIds);
  if (otherThanEnchanted !== undefined) return otherThanEnchanted;

  const selector = parseSimpleBattlefieldSelector({ kind: 'raw', text: selectorText } as any);
  if (selector) {
    const matches = battlefield.filter(perm => {
      const permanentId = String((perm as any)?.id || '').trim();
      if (selector.filteredDescriptor) return permanentMatchesFilteredBattlefieldDescriptor(perm, selector.filteredDescriptor, battlefield)
        && (selector.controllerFilter === 'any' || (selector.controllerFilter === 'you' ? (perm as any)?.controller === controllerId : (perm as any)?.controller !== controllerId))
        && !(selector.excludeSourceId && permanentId === String(ctx.sourceId || '').trim());
      if (selector.controllerFilter === 'you' && (perm as any)?.controller !== controllerId) return false;
      if (selector.excludeSourceId && permanentId === String(ctx.sourceId || '').trim()) return false;
      if (selector.types.includes('creature') && !hasExecutorClass(perm as any, 'creature')) return false;
      if (selector.types.includes('land') && !hasExecutorClass(perm as any, 'land')) return false;
      if (selector.types.includes('permanent') || selector.types.length === 0) return true;
      return selector.types.some(type => hasExecutorClass(perm as any, type));
    });
    const preferred = matches.filter(perm => chosenObjectIds.includes(String((perm as any)?.id || '').trim()));
    if (preferred.length === 1) return String((preferred[0] as any)?.id || '').trim();
    if (matches.length === 1) return String((matches[0] as any)?.id || '').trim();
    if (matches.length > 1) return 'player_choice_required';
  }

  return '';
}
