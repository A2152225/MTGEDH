/**
 * Origin parent: interactionActivateSacrificeCostPrompt.ts
 * Cluster: "Exile a creature you control" (and the same shape for other permanent types)
 * as an activated ability cost. Queues the same cost prompt the sacrifice path uses,
 * flagged so the answer exiles the chosen permanents instead of sacrificing them.
 * Public entry: parseExileYouControlCost, tryQueueExileYouControlActivationCost.
 */

import type { PlayerID } from "../../../../shared/src/index.js";
import { ResolutionStepType } from "../../state/resolution/index.js";
import { parseWordNumber } from "../../state/utils";
import { broadcastGame } from "../util";
import type { ActivateBattlefieldAbilityContext } from "./interactionActivateBattlefieldAbilityContext.js";
import { queueCostStepAfterAbilityTargets } from "./activationCostStepAfterTargets.js";

const EXILE_YOU_CONTROL =
  /\bexile\s+(a|an|another|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:other\s+)?(creature|artifact|enchantment|land|planeswalker|permanent)s?\s+you\s+control\b/i;

export type ExileYouControlCost = {
  count: number;
  permanentType: 'creature' | 'artifact' | 'enchantment' | 'land' | 'planeswalker' | 'permanent';
  mustBeOther: boolean;
};

export function parseExileYouControlCost(cost: string): ExileYouControlCost | null {
  const text = String(cost || '');
  if (/\bfrom\s+your\s+(?:hand|graveyard|library)\b/i.test(text)) return null;
  const match = text.match(EXILE_YOU_CONTROL);
  if (!match) return null;
  const count = parseWordNumber(String(match[1] || ''), 1);
  if (!Number.isFinite(count) || count <= 0) return null;
  const permanentType = String(match[2] || '').toLowerCase() as ExileYouControlCost['permanentType'];
  const clause = String(match[0] || '');
  return {
    count,
    permanentType,
    mustBeOther: /\b(?:another|other)\b/i.test(clause),
  };
}

function permanentMatchesExileType(typeLine: string, permanentType: ExileYouControlCost['permanentType']): boolean {
  const line = typeLine.toLowerCase();
  if (permanentType === 'permanent') return true;
  return line.includes(permanentType);
}

function costBesidesExileClause(cost: string): string {
  return String(cost || '')
    .replace(/\{[^}]+\}/g, ' ')
    .replace(EXILE_YOU_CONTROL, ' ')
    .replace(/[\s,]+/g, ' ')
    .trim();
}

/** Queue the exile-you-control cost prompt. Returns false when this cost is not that shape. */
export async function tryQueueExileYouControlActivationCost(args: {
  ctx: ActivateBattlefieldAbilityContext;
  manaCost: string | undefined;
  abilityText: string;
  requiresTap: boolean;
  abilityConditionText: string;
  selectedAbilityFullText: string;
  selectedAbilityOracleLine: string;
  buildActivatedAbilityOracleTextForStack: (params: any) => string;
}): Promise<boolean> {
  const cost = String(args.manaCost || '');
  const parsed = parseExileYouControlCost(cost);
  if (!parsed) return false;
  // Leave mixed costs (sacrifice plus exile, "or pay") for the handler that owns them.
  if (costBesidesExileClause(cost).length > 0) return false;

  const {
    socket, game, gameId, pid, permanentId, abilityId, battlefield, permanent, card, cardName, oracleText,
  } = args.ctx;

  const eligible = (Array.isArray(battlefield) ? battlefield : []).filter((perm: any) => {
    if (String(perm?.controller || '') !== String(pid)) return false;
    if (parsed.mustBeOther && String(perm?.id || '') === String(permanentId)) return false;
    return permanentMatchesExileType(String(perm?.card?.type_line || ''), parsed.permanentType);
  });
  if (eligible.length < parsed.count) {
    socket.emit('error', {
      code: 'CANNOT_PAY',
      message: `Cannot activate ${cardName}: you don't control enough ${parsed.permanentType}s to exile. (Need ${parsed.count}, have ${eligible.length})`,
    });
    return true;
  }

  const activatedAbilityText = args.buildActivatedAbilityOracleTextForStack({
    selectedAbilityFullText: args.selectedAbilityFullText,
    selectedAbilityOracleLine: args.selectedAbilityOracleLine,
    abilityConditionText: args.abilityConditionText,
    manaCost: cost,
    abilityText: args.abilityText,
  });
  const validTargets = eligible.map((perm: any) => ({
    id: String(perm.id),
    name: perm.card?.name || 'Permanent',
    label: perm.card?.name || 'Permanent',
    description: perm.card?.type_line || 'Permanent',
    type: 'permanent',
    typeLine: perm.card?.type_line || '',
    controller: String(perm.controller || ''),
  }));

  const queued = queueCostStepAfterAbilityTargets(
    { gameId, game, pid: String(pid), permanent, cardName, abilityText: args.abilityText },
    {
      type: ResolutionStepType.TARGET_SELECTION,
      playerId: pid as PlayerID,
      sourceId: permanentId,
      sourceName: cardName,
      sourceImage: card?.image_uris?.small || card?.image_uris?.normal,
      description: `${cardName}: Exile ${parsed.count} ${parsed.permanentType}${parsed.count === 1 ? '' : 's'} you control to activate: ${args.abilityText}`,
      mandatory: false,
      validTargets,
      targetTypes: ['exile_cost'],
      minTargets: parsed.count,
      maxTargets: parsed.count,
      targetDescription: `${parsed.permanentType}${parsed.count === 1 ? '' : 's'} you control`,
      exileAbilityAsCost: true,
      sacrificeAbilityAsCost: true,
      permanentId,
      abilityId,
      cardName,
      abilityText: args.abilityText,
      manaCost: cost,
      oracleText: (card?.oracle_text || oracleText || ''),
      requiresTap: args.requiresTap,
      activatedAbilityText,
      sacrificeType: parsed.permanentType,
      sacrificeCount: parsed.count,
      mustBeOther: parsed.mustBeOther,
      ...(typeof args.ctx.selectedXValue === 'number' ? { xValue: args.ctx.selectedXValue } : null),
    } as any,
  );
  if (!queued) {
    socket.emit('error', { code: 'NO_VALID_TARGETS', message: `${cardName}'s ability has no legal target.` });
    return true;
  }

  broadcastGame(args.ctx.io, game, gameId);
  return true;
}
