import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { buildOracleIRExecutionContext } from '../../../../rules-engine/src/oracleIRExecutor.js';
import {
  inferOracleIrTargetBinding,
  oracleIrTargetBindingToBaseContext,
  oracleIrTargetBindingToEventHint,
} from '../../../../rules-engine/src/oracleIrTargetBinding.js';
import { applyOracleIRUncategorizedSpellFallback } from './oracleIrUncategorizedSpellFallback.js';
import {
  isCategorizeOpcodeDeletedFromResolveSpell,
  isCategorizeOpcodeRetiredUnderOracleIrPrimary,
  shouldSkipSpellUncategorizedFallback,
} from './oracleIrSpellLegacyRouting.js';
import { isTargetOnlySpellSpecOwnedByOracleIr } from './oracleIrSpellTargetOnlyLegacyOwnership.js';
import { readRecordedRevealKind } from './recordedRevealKindChoice.js';
import { wasSpellCastFromGraveyard } from './stackResolveSpellCopyChoiceUtils.js';
import type { categorizeSpell } from '../../rules-engine/targeting.js';
import { isOracleIrSpellPrimaryEnabled } from './oracleIrFeatureFlags.js';
import { sacrificedCostLastKnownContext } from './sacrificedCostLastKnown.js';
import { getAmountOfManaSpent, getManaColorsSpentList } from '../../../../rules-engine/src/oracleIRExecutorManaUtils.js';

function buildUncategorizedSpellIrContext(
  caster: PlayerID,
  spellName: string,
  options: {
    xValue?: number;
    sourcePermanentId?: string;
    sourceId?: string;
    castFromGraveyard?: boolean;
    sourceItem?: any;
  },
  targetBinding: ReturnType<typeof inferOracleIrTargetBinding>,
) {
  const sourceManaSpentTotal = getAmountOfManaSpent(options.sourceItem);
  const sourceManaColorsSpent = getManaColorsSpentList(options.sourceItem);
  const dieRollResultsRaw = (options.sourceItem as any)?.dieRollResults ?? (options.sourceItem as any)?.card?.dieRollResults;
  const dieRollResults = Array.isArray(dieRollResultsRaw)
    ? dieRollResultsRaw.map(Number).filter((value: number) => Number.isFinite(value))
    : [];
  // Casting records discarded-card costs on the spell's card unless the stack item carries its own copy.
  const discardedCostCards = [options.sourceItem?.discardedCostCards, options.sourceItem?.card?.discardedCostCards]
    .find((cards: unknown): cards is any[] => Array.isArray(cards) && cards.length > 0);
  return buildOracleIRExecutionContext(
    {
      controllerId: caster,
      sourceId: options.sourceId || options.sourcePermanentId,
      sourceName: spellName,
      sourceObjectType: 'spell',
      xValue: options.xValue,
      ...(sourceManaSpentTotal !== null ? { sourceManaSpentTotal } : {}),
      ...(sourceManaColorsSpent ? { sourceManaColorsSpent } : {}),
      ...(dieRollResults.length > 0 ? { dieRollResults } : {}),
      // Additional-cost LKI ("if the modified creature was sacrificed", discarded-card riders).
      ...sacrificedCostLastKnownContext(options.sourceItem),
      ...(discardedCostCards ? { lastDiscardedCards: structuredClone(discardedCostCards) } : {}),
      ...(options.castFromGraveyard ? { castFromZone: 'graveyard' } : {}),
      ...oracleIrTargetBindingToBaseContext(targetBinding),
      selectorContext: oracleIrTargetBindingToBaseContext(targetBinding).selectorContext,
    },
    {
      ...oracleIrTargetBindingToEventHint(targetBinding),
      sourceObjectType: 'spell',
      castFromZone: options.castFromGraveyard ? 'graveyard' : undefined,
    },
  );
}

export function legacyCategorizeSpecMissesZoneIntent(
  oracleText: string,
  spec: NonNullable<ReturnType<typeof categorizeSpell>>,
): boolean {
  const lower = String(oracleText || '').trim().toLowerCase();
  const op = String(spec.op || '');
  if (op === 'EXILE_ALL' && /\b(?:from|in)\b[^.]*\bgraveyard\b/.test(lower)) return true;
  if (op === 'EXILE_ALL' && /\btarget player'?s?\b/.test(lower) && /\bgraveyard\b/.test(lower)) return true;
  return false;
}

export function tryApplyInstantSorceryUncategorizedSpellFallback(
  ctx: GameContext,
  options: {
    oracleIrSpellHandled: boolean;
    spellSpec: ReturnType<typeof categorizeSpell> | null;
    skipLegacySpellCategorization: boolean;
    oracleText: string;
    effectiveCard: any;
    controller: PlayerID;
    spellXValue: unknown;
    item: any;
    card: any;
  },
): number {
  if (options.oracleIrSpellHandled || options.skipLegacySpellCategorization) {
    return 0;
  }

  const spellName = String(options.effectiveCard?.name || 'spell');
  if (shouldSkipSpellUncategorizedFallback(options.oracleText, spellName)) {
    return 0;
  }

  // The legacy reveal-until handler honors a choice recorded at cast time; IR would ask again.
  if (readRecordedRevealKind(options.oracleText, options)) return 0;

  if (options.spellSpec) {
    const specOp = String(options.spellSpec.op || '');
    // Deleted resolve ops never execute via categorize (including SPELL_LEGACY).
    // When primary is off, categorizeSpell still returns those specs, so the
    // fallback must apply the IR steps or the spell becomes a no-op.
    const allowDeletedResolveFallback = isCategorizeOpcodeDeletedFromResolveSpell(specOp);
    const allowRetiredLegacySupplement =
      !isOracleIrSpellPrimaryEnabled()
      && isCategorizeOpcodeRetiredUnderOracleIrPrimary(specOp)
      && legacyCategorizeSpecMissesZoneIntent(options.oracleText, options.spellSpec);
    // Target-only specs (TARGET_PERMANENT ...) make no effects; fully IR-wired text resolves via IR.
    const allowTargetOnlyIrFallback = isTargetOnlySpellSpecOwnedByOracleIr(specOp, options.oracleText, spellName);
    if (!allowDeletedResolveFallback && !allowRetiredLegacySupplement && !allowTargetOnlyIrFallback) {
      return 0;
    }
  }

  const item = options.item;
  const card = options.card;
  const targetIds = (Array.isArray(item?.targets) ? item.targets : [])
    .map((targetRef: any) => (typeof targetRef === 'string' ? targetRef : String(targetRef?.id || '')))
    .filter(Boolean);
  const targetBinding = inferOracleIrTargetBinding((ctx as any).state, targetIds, options.controller);
  const xValue = typeof options.spellXValue === 'number' && Number.isFinite(options.spellXValue)
    ? options.spellXValue
    : undefined;
  const castFromGraveyard = wasSpellCastFromGraveyard(item);
  const irCtx = buildUncategorizedSpellIrContext(
    options.controller,
    options.effectiveCard.name || 'spell',
    {
      xValue,
      sourcePermanentId: String(item?.source || item?.permanentId || ''),
      sourceId: String(item?.id || card?.id || ''),
      castFromGraveyard,
      sourceItem: item,
    },
    targetBinding,
  );

  const applied = applyOracleIRUncategorizedSpellFallback(
    ctx,
    options.oracleText,
    options.controller,
    options.effectiveCard.name || 'spell',
    xValue,
    String(item?.source || item?.permanentId || ''),
    String(item?.id || card?.id || ''),
    castFromGraveyard,
    irCtx,
    'spell',
    item,
    targetIds,
  );

  return applied;
}
