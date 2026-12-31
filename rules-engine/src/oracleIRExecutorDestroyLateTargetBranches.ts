// Extracted from oracleIRExecutorBattlefieldDestroyTargets.ts for <40KB headroom.
// Cluster: late special destroy target branches (chosen/rest/two-target/that-land/etc.).
// Public entry: tryResolveLateDestroyTargetBranches.

import type { BattlefieldPermanent } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds';
import { buildContextualBattlefieldTargetIds } from './oracleIRExecutorBattlefieldContextualTargets';
import { typeLineHasSubtype } from './oracleIRExecutorBattlefieldSubtypeUtils';
import { permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';

export function tryResolveLateDestroyTargetBranches(
  battlefield: readonly BattlefieldPermanent[],
  targetText: string,
  ctx: OracleIRExecutionContext,
): BattlefieldPermanent[] | null {
  if (/^that non-wall creature$/i.test(targetText)) {
    const hostId = String(
      ctx.targetCreatureId ||
        ctx.targetPermanentId ||
        ctx.selectorContext?.targetCreatureId ||
        ctx.selectorContext?.combatOpponentCreatureId ||
        ''
    ).trim();
    const host = hostId
      ? battlefield.find((perm: any) => String((perm as any)?.id || '').trim() === hostId)
      : undefined;
    if (host && permanentMatchesType(host, 'creature') && !typeLineHasSubtype(host, 'wall')) {
      return [host];
    }
    return [];
  }

  if (/^destroy the rest$/i.test(targetText) || /^the rest$/i.test(targetText)) {
    const boundIds = new Set(collectBoundBattlefieldIds(ctx));
    const contextualIds = buildContextualBattlefieldTargetIds(battlefield, ctx, true);
    const excludedIds = new Set([...boundIds, ...contextualIds]);
    return battlefield.filter((perm: any) => {
      const permanentId = String((perm as any)?.id || '').trim();
      if (excludedIds.has(permanentId)) return false;
      return permanentMatchesType(perm, 'creature');
    });
  }

  if (/^(?:the chosen creatures|the chosen permanents|each permanent chosen this way|each creature chosen this way)$/i.test(targetText)) {
    const chosenIds = new Set(
      (Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    );
    if (chosenIds.size === 0) return [];
    return battlefield.filter((perm: any) => chosenIds.has(String((perm as any)?.id || '').trim()));
  }
  if (/^each creature not chosen this way$/i.test(targetText)) {
    const chosenIds = new Set(
      (Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    );
    return battlefield.filter((perm: any) => permanentMatchesType(perm, 'creature') && !chosenIds.has(String((perm as any)?.id || '').trim()));
  }
  if (/^all creatures that aren't of a type chosen this way$/i.test(targetText)) {
    const chosenTypes = [
      ...(((ctx as any).chosenCreatureTypes || []) as string[]),
      String((ctx as any).chosenCreatureType || ''),
    ].map((t) => String(t || '').trim().toLowerCase()).filter(Boolean);
    if (chosenTypes.length === 0) return [];
    return battlefield.filter((perm: any) => {
      if (!permanentMatchesType(perm, 'creature')) return false;
      const tl = String(perm?.type_line || perm?.card?.type_line || '').toLowerCase();
      return !chosenTypes.some((t) => new RegExp('\\b' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(tl));
    });
  }

  if (/^(?:destroy )?any number of target creatures$/i.test(targetText)) {
    const boundIds = new Set(collectBoundBattlefieldIds(ctx));
    return battlefield.filter((perm: any) => {
      const permanentId = String((perm as any)?.id || '').trim();
      return boundIds.has(permanentId) && permanentMatchesType(perm, 'creature');
    });
  }

  if (/^destroy two target enchantments$/i.test(targetText) || /^two target enchantments$/i.test(targetText)) {
    const boundIds = new Set(collectBoundBattlefieldIds(ctx));
    return battlefield
      .filter((perm: any) => {
        const permanentId = String((perm as any)?.id || '').trim();
        return boundIds.has(permanentId) && permanentMatchesType(perm, 'enchantment');
      })
      .slice(0, 2);
  }

  if (/^destroy the chosen permanents$/i.test(targetText) || /^the chosen permanents$/i.test(targetText)) {
    const chosenIds = new Set(collectBoundBattlefieldIds(ctx));
    return battlefield.filter((perm: any) => chosenIds.has(String((perm as any)?.id || '').trim()));
  }

  if (/^destroy that land$/i.test(targetText) || /^that land$/i.test(targetText)) {
    const ids = buildContextualBattlefieldTargetIds(battlefield, ctx, false);
    return battlefield.filter(
      (perm: any) => ids.includes(String((perm as any)?.id || '').trim()) && permanentMatchesType(perm, 'land')
    );
  }

  if (/^destroy that artifact if its mana value is 5 or less instead$/i.test(targetText)) {
    const ids = buildContextualBattlefieldTargetIds(battlefield, ctx, false);
    return battlefield.filter((perm: any) => {
      const id = String((perm as any)?.id || '').trim();
      if (!ids.includes(id) || !permanentMatchesType(perm, 'artifact')) return false;
      const mv = getCardManaValue((perm as any)?.card || perm);
      return mv !== null && mv <= 5;
    });
  }

  if (/^(?:destroy )?two target artifacts and\/or enchantments$/i.test(targetText)) {
    const boundIds = new Set(collectBoundBattlefieldIds(ctx));
    return battlefield
      .filter((perm: any) => {
        const permanentId = String((perm as any)?.id || '').trim();
        if (!boundIds.has(permanentId)) return false;
        return permanentMatchesType(perm, 'artifact') || permanentMatchesType(perm, 'enchantment');
      })
      .slice(0, 2);
  }

  return null;
}
