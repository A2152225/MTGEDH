/**
 * "if its <power|toughness|mana value> is <comparison> <amount>" where "its"
 * is the bound target / referenced object (Ghastly Demise: "... if its
 * toughness is less than or equal to the number of cards in your graveyard").
 *
 * Returns undefined when the clause is not this shape or this module can't resolve the amount or the
 * object (so a more specific evaluator can still answer), null when the stat itself is unreadable
 * (never guessed), otherwise the comparison result.
 */
import { readFilterStat } from './oracleIRFilterPowerToughness';
import type { EvaluateConditionalWrapperConditionParams } from './oracleIRExecutorConditionalStepSupportHelpers.js';
import {
  countYourGraveyardCards,
  getReferencedConditionalObject,
  parseSmallNumberWord,
} from './oracleIRExecutorConditionalStepSupportHelpers.js';
import { getProcessedBattlefield } from './oracleIRExecutorCreatureStepUtils';
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';
import { getColorsOfManaSpent } from './oracleIRExecutorManaUtils';
import { countBasicLandTypesAmongLandsYouControl } from './oracleIRExecutorModifyPtStepHandlers-handlers/oracleIRExecutorModifyPtScalerCountHelpers';

function countYourHandCards(state: any, controllerId: string): number {
  const player = (state?.players || []).find(
    (entry: any) => String(entry?.id || '').trim() === String(controllerId || '').trim(),
  );
  return Array.isArray(player?.hand) ? player.hand.length : 0;
}

/** Rule 106.4: all mana in the controller's pool, restricted entries included. */
function countUnspentMana(state: any, controllerId: string): number {
  const pool = state?.manaPool?.[controllerId];
  if (!pool || typeof pool !== 'object') return 0;
  let total = 0;
  for (const [key, value] of Object.entries(pool)) {
    if (key === 'restricted' && Array.isArray(value)) {
      for (const entry of value as any[]) total += Math.max(0, Number(entry?.amount) || 0);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      total += Math.max(0, value);
    }
  }
  return total;
}

const ITS_STAT_COMPARISON =
  /^(?:its|that creature's|that permanent's) (power|toughness|mana value) is (less than or equal to|greater than or equal to|less than|greater than|equal to) (.+?)\.?$/;
const ITS_STAT_OR_LESS =
  /^(?:its|that creature's|that permanent's) (power|toughness|mana value) is (\d+|one|two|three|four|five|six|seven|eight|nine|ten|x) or (less|greater|more)\.?$/;

function readStat(object: any, stat: string): number | null {
  if (!object) return null;
  if (stat === 'mana value') return getCardManaValue(object?.card || object);
  const live = stat === 'power' || stat === 'toughness' ? readFilterStat(object, stat) : null;
  if (live !== null) return live;
  const effectiveKey = stat === 'power' ? 'effectivePower' : 'effectiveToughness';
  for (const candidate of [object?.[effectiveKey], object?.[stat], object?.card?.[stat]]) {
    const numeric = Number(candidate);
    if (candidate !== undefined && candidate !== null && candidate !== '' && Number.isFinite(numeric)) {
      const counters = (object?.counters || {}) as Record<string, unknown>;
      const adjust = typeof object?.[effectiveKey] === 'number'
        ? 0
        : Number(counters['+1/+1'] ?? 0) - Number(counters['-1/-1'] ?? 0);
      return numeric + adjust;
    }
  }
  return null;
}

function resolveAmount(
  params: EvaluateConditionalWrapperConditionParams,
  amountText: string,
): number | null {
  const text = amountText.trim();
  if (/^\d+$/.test(text)) return Number(text);
  // "if its toughness is X or less" (Welcome to the Fold): X chosen when the spell was cast.
  if (text === 'x') {
    const xValue = Number(params.ctx?.xValue);
    return Number.isFinite(xValue) ? xValue : null;
  }
  const word = parseSmallNumberWord(text);
  if (typeof word === 'number' && Number.isFinite(word)) return word;
  // Converge (Exert Influence): distinct colors of mana spent to cast the resolving spell.
  if (/^the number of colors of mana spent to cast (?:this|that) spell$/.test(text)) {
    const spent = (params.ctx as any)?.sourceManaColorsSpent ?? (params.ctx as any)?.manaColorsSpent;
    if (Array.isArray(spent)) return new Set(spent.map((c: unknown) => String(c || '').toLowerCase()).filter(Boolean)).size;
    // The audit/execution context often carries only the resolving source; read its recorded mana spent.
    const sourceId = String((params.ctx as any)?.sourceId || '').trim();
    const sourceName = String((params.ctx as any)?.sourceName || '').trim().toLowerCase();
    const bf: any[] = Array.isArray((params.nextState as any)?.battlefield) ? (params.nextState as any).battlefield : [];
    const source = (sourceId ? bf.find((p: any) => String(p?.id || '') === sourceId) : undefined)
      ?? (sourceName ? bf.find((p: any) => String(p?.card?.name || p?.name || '').trim().toLowerCase() === sourceName
        && String(p?.controller || p?.owner || '') === String(params.controllerId || '')) : undefined);
    const fromSource = getColorsOfManaSpent(source);
    return typeof fromSource === 'number' ? fromSource : null;
  }
  if (/^the number of cards in your hand$/.test(text)) {
    return countYourHandCards(params.nextState, String(params.controllerId || ''));
  }
  if (/^the amount of unspent mana you have$/.test(text)) {
    return countUnspentMana(params.nextState, String(params.controllerId || ''));
  }
  if (/^the number of basic land types among lands you control$/.test(text)) {
    return countBasicLandTypesAmongLandsYouControl(params.nextState, params.controllerId);
  }
  if (/^the number of cards in your graveyard$/.test(text)) {
    return countYourGraveyardCards({
      nextState: params.nextState,
      controllerId: params.controllerId,
      ctx: params.ctx,
    });
  }
  const typedGraveyard = text.match(/^the number of (\w+) cards in your graveyard$/);
  if (typedGraveyard) {
    return countYourGraveyardCards({
      nextState: params.nextState,
      controllerId: params.controllerId,
      typeName: typedGraveyard[1],
      ctx: params.ctx,
    });
  }
  return null;
}

function compare(value: number, op: string, amount: number): boolean {
  switch (op) {
    case 'less than or equal to':
    case 'less':
      return value <= amount;
    case 'greater than or equal to':
    case 'greater':
    case 'more':
      return value >= amount;
    case 'less than':
      return value < amount;
    case 'greater than':
      return value > amount;
    default:
      return value === amount;
  }
}

export function tryEvaluateConditionalItsStatComparison(
  params: EvaluateConditionalWrapperConditionParams & { readonly normalizedRaw: string },
): boolean | null | undefined {
  const normalizedRaw = String(params.normalizedRaw || '').trim().toLowerCase();
  const full = normalizedRaw.match(ITS_STAT_COMPARISON);
  const short = full ? null : normalizedRaw.match(ITS_STAT_OR_LESS);
  if (!full && !short) return undefined;

  const stat = String((full || short)![1]);
  const op = full ? String(full[2]) : String(short![3]);
  const amount = full ? resolveAmount(params, String(full[3])) : resolveAmount(params, String(short![2]));
  if (amount === null) return undefined;

  const referenced = getReferencedConditionalObject(
    params.nextState,
    getProcessedBattlefield(params.nextState),
    params.ctx,
  );
  if (!referenced) return undefined;
  const id = String((referenced as any)?.id || '').trim();
  const processed = id
    ? (getProcessedBattlefield(params.nextState) as any[]).find((perm: any) => String(perm?.id || '').trim() === id)
    : undefined;
  const value = readStat(processed || referenced, stat);
  if (value === null) return null;
  return compare(value, op, amount);
}
