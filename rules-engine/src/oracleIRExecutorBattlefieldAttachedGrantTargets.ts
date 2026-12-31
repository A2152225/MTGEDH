// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: resolveAttachedStaticAbilityGrantTargets.
// Public entry: resolveAttachedStaticAbilityGrantTargets.

import type { BattlefieldPermanent } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';

export function resolveAttachedStaticAbilityGrantTargets(
  battlefield: readonly BattlefieldPermanent[],
  target: { readonly kind: string; readonly text?: string; readonly raw?: string } | undefined,
  ctx: OracleIRExecutionContext
): BattlefieldPermanent[] {
  if (!target || target.kind !== 'raw') return [];
  const normalized = String((target as any).text || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];

  const sourceId = String(ctx.sourceId || '').trim();
  if (!sourceId) return [];
  // CR 608.2h: a sacrificed Aura/Equipment's ability still refers to the creature it was attached to (last known).
  const liveSourcePermanent = battlefield.find((perm: any) => String((perm as any)?.id || '').trim() === sourceId) as any;
  const departedSourcePermanent = liveSourcePermanent
    ? null
    : getSourceLastKnownPermanent({ battlefield }, ctx);
  const sourcePermanent = liveSourcePermanent || departedSourcePermanent || undefined;

  const sourceSelfMatch = normalized.match(/^this\s+(creature|land|saga|permanent|enchantment)$/i);
  if (sourceSelfMatch) {
    // "This <type>" only ever names a source that is still on the battlefield.
    if (!liveSourcePermanent) return [];
    const requiredType = String(sourceSelfMatch[1] || '').toLowerCase() === 'saga' ? 'enchantment' : String(sourceSelfMatch[1] || '').toLowerCase();
    if (requiredType !== 'permanent' && !permanentMatchesType(sourcePermanent, requiredType as any)) return [];
    return [sourcePermanent];
  }

  const sharedTypeMatch = normalized.match(/^enchanted creature and other creatures that share a creature type with it$/i);
  const attachedTargetMatch = sharedTypeMatch ? ([sharedTypeMatch[0], 'creature'] as any) : normalized.match(/^(?:equipped|enchanted)\s+(creature|land|permanent)$/i);
  if (!attachedTargetMatch || !sourcePermanent) return [];

  const attachedToId = String(sourcePermanent.attachedTo || sourcePermanent.enchanting || '').trim();
  if (!attachedToId) return [];
  const attachedPermanent = battlefield.find((perm: any) => String((perm as any)?.id || '').trim() === attachedToId);
  if (!attachedPermanent) return [];

  const requiredType = String(attachedTargetMatch[1] || '').trim().toLowerCase();
  if (requiredType !== 'permanent' && !permanentMatchesType(attachedPermanent, requiredType as any)) return [];
  if (sharedTypeMatch) {
    const subtypesOf = (perm: any): Set<string> => {
      const line = String(perm?.card?.type_line || perm?.type_line || '');
      const dash = line.split(/\u2014|\s-\s/);
      const sub = dash.length > 1 ? dash.slice(1).join(' ') : '';
      return new Set(sub.toLowerCase().split(/\s+/).filter(Boolean));
    };
    const hostTypes = subtypesOf(attachedPermanent);
    const others = battlefield.filter((perm: any) =>
      String((perm as any)?.id || '').trim() !== attachedToId
      && permanentMatchesType(perm, 'creature' as any)
      && [...subtypesOf(perm)].some((t) => hostTypes.has(t)));
    return [attachedPermanent, ...others];
  }
  return [attachedPermanent];
}

