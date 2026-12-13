/**
 * socket/ai-handlers/aiUnlessActionCostChoice.ts
 *
 * AI for the "sacrifice it unless you <action cost>" prompts (unlessActionCostChoice /
 * unlessActionCostSelection). Pays when the cost is payable and cheaper than the permanent it keeps:
 * never sacrifices or exiles more total mana value than the source, and keeps at least three lands
 * after a land sacrifice. Picks the cheapest objects (candidates are listed cheapest first); for a
 * total-power cost, the highest-power creatures until the total is reached.
 *
 * Public entry symbols: chooseAIUnlessActionCostSelection.
 */

import type { PlayerID } from '../../../../shared/src/types.js';
import {
  isUnlessActionCostPayable,
  listUnlessActionCostCandidates,
  type UnlessActionCost,
} from '../../../../rules-engine/src/oracleIRExecutorUnlessActionCost.js';

function sourceManaValue(permanent: any): number {
  const n = Number(permanent?.card?.cmc ?? permanent?.card?.mana_value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** null when the step is not an unless-action-cost prompt. */
export function chooseAIUnlessActionCostSelection(
  game: any,
  playerId: PlayerID,
  step: any,
): { selections: string[]; cancelled: boolean } | null {
  if (step?.unlessActionCostChoice !== true && step?.unlessActionCostSelection !== true) return null;
  const cost = step?.unlessActionCost as UnlessActionCost | undefined;
  const permanentId = String(step?.permanentId || '');
  const state = game?.state || {};
  if (!cost) return { selections: [step?.unlessActionCostChoice === true ? 'sacrifice' : ''].filter(Boolean), cancelled: false };
  const candidates = listUnlessActionCostCandidates(state, String(playerId), cost, permanentId);
  const optionIds = new Set(((step?.options || []) as any[]).map((o) => String(o?.id || '')));
  const available = candidates.filter((c) => step?.unlessActionCostChoice === true || optionIds.has(c.id));

  if (step?.unlessActionCostSelection === true) {
    if (typeof cost.totalPowerAtLeast === 'number') {
      const picked: string[] = [];
      let total = 0;
      for (const c of [...available].sort((a, b) => b.power - a.power)) {
        if (total >= cost.totalPowerAtLeast) break;
        picked.push(c.id);
        total += Math.max(0, c.power);
      }
      return { selections: picked, cancelled: false };
    }
    return { selections: available.slice(0, cost.count).map((c) => c.id), cancelled: false };
  }

  let pay = isUnlessActionCostPayable(candidates, cost);
  if (pay && (cost.verb === 'sacrifice' || cost.verb === 'exile') && cost.zone === 'battlefield') {
    const permanent = ((state.battlefield || []) as any[]).find((p) => String(p?.id || '') === permanentId);
    const spent = typeof cost.totalPowerAtLeast === 'number'
      ? candidates.reduce((sum, c) => sum + c.manaValue, 0)
      : candidates.slice(0, cost.count).reduce((sum, c) => sum + c.manaValue, 0);
    if (spent > sourceManaValue(permanent)) pay = false;
    if (/\bland\b|forest|swamp|mountain|island|plains/.test(cost.filter)) {
      const lands = ((state.battlefield || []) as any[]).filter((p) => String(p?.controller || '') === String(playerId)
        && /\bland\b/i.test(String(p?.card?.type_line || ''))).length;
      if (lands - cost.count < 3) pay = false;
    }
  }
  return { selections: [pay ? 'pay_cost' : 'sacrifice'], cancelled: false };
}
