// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerGrantCastPermissionFromHandPrompts.ts
// Origin: extracted for during_resolution hand free-cast prompts (Omnispell Adept,
//   Lady Octopus, Inspired Inventor, and similar "You may cast a(n) <type> spell from
//   your hand without paying its mana cost" abilities/spells).
// Public: queueGrantCastPermissionFromHandPromptsFromOracleIRResult
// Leaf must not import oracleIrServerZoneSync.ts or the handlers index.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { appendQueuedResolutionPromptEvent } from '../resolutionPromptEvents.js';
import { attachOracleIrResumeMetadata } from '../oracleIrServerPromptResumeUtils.js';
import { isOracleIrStepClaimedByQueuedPrompt } from '../oracleIrServerPromptClaimedSteps.js';

function readPlayerHand(state: any, playerId: string): any[] {
  const fromZones = state?.zones?.[playerId]?.hand;
  if (Array.isArray(fromZones) && fromZones.length > 0) return fromZones;
  const player = (Array.isArray(state?.players) ? state.players : [])
    .find((entry: any) => String(entry?.id || '') === playerId);
  return Array.isArray(player?.hand) ? player.hand : [];
}

function cardManaValue(card: any): number {
  const raw = card?.cmc ?? card?.mana_value ?? card?.manaValue;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function resolveMaxManaValueConstraint(
  raw: string,
  state: any,
  irCtx?: OracleIRExecutionContext,
  sourceId?: string,
  sourceName?: string,
): number | null {
  const lower = raw.toLowerCase();
  const counterCap = lower.match(/with mana value (?:less than or equal to|or less than) the number of ([a-z0-9+/ -]+?) counters? on /i);
  if (counterCap) {
    const counterName = String(counterCap[1] || '').trim().toLowerCase();
    const battlefield: any[] = Array.isArray(state?.battlefield) ? state.battlefield : [];
    const sourcePerm = battlefield.find((p: any) =>
      (sourceId && String(p?.id || '') === String(sourceId))
      || (sourceName && String(p?.card?.name || '').toLowerCase() === String(sourceName).toLowerCase()),
    );
    const counters = sourcePerm?.counters && typeof sourcePerm.counters === 'object' ? sourcePerm.counters : {};
    let total = 0;
    for (const [k, v] of Object.entries(counters)) {
      if (String(k || '').trim().toLowerCase() === counterName) {
        total += Math.max(0, Number(v) || 0);
      }
    }
    return total;
  }

  const numericCap = lower.match(/with mana value (\d+) or less\b/i);
  if (numericCap) return Number.parseInt(numericCap[1], 10);

  if (/with mana value (?:less than or equal to x|x or less)\b/i.test(lower)) {
    const xVal = Number((irCtx as any)?.xValue);
    return Number.isFinite(xVal) ? Math.max(0, xVal) : 0;
  }
  return null;
}

function cardMatchesHandCastClause(
  card: any,
  raw: string,
  maxManaValue: number | null,
): boolean {
  const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  if (!typeLine) return false;
  const isLandOnly = /\bland\b/.test(typeLine)
    && !/\b(creature|artifact|enchantment|planeswalker|battle|instant|sorcery|kindred)\b/.test(typeLine);
  if (isLandOnly && !/\bmay play\b/i.test(raw)) return false;

  if (maxManaValue !== null && cardManaValue(card) > maxManaValue) {
    return false;
  }

  const lower = raw.toLowerCase();
  const clauseMatch = lower.match(/\bmay (?:cast|play) (?:a|an) ([a-z ,/-]+?) (?:spell|card) from your hand\b/i);
  if (!clauseMatch) return true;
  const qualifier = String(clauseMatch[1] || '').trim().toLowerCase();
  if (!qualifier || qualifier === 'spell' || qualifier === 'card') return true;
  if (qualifier.includes('nonland') && isLandOnly) return false;
  if (qualifier.includes('noncreature') && /\bcreature\b/.test(typeLine)) return false;
  if (qualifier.includes('legendary') && !/\blegendary\b/.test(typeLine)) return false;

  const cardTypes = ['instant', 'sorcery', 'artifact', 'creature', 'enchantment', 'planeswalker', 'battle', 'land', 'kindred'] as const;
  const wantedTypes = cardTypes.filter((t) => new RegExp('\\b' + t + '\\b').test(qualifier));
  if (wantedTypes.length > 0) {
    return wantedTypes.some((t) => typeLine.includes(t));
  }
  return true;
}

function collectGrantCastFromHandSteps(result: OracleIRExecutionResult): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  const seen = new Set<string>();
  const all = [
    ...(result.appliedSteps || []),
    ...(result.skippedSteps || []),
    ...(result.pendingOptionalSteps || []),
  ];
  for (const step of all) {
    if (!step || String(step.kind || '') !== 'grant_cast_permission') continue;
    const raw = String((step as any).raw || '').trim();
    if (!raw) continue;
    if (String((step as any).duration || '') !== 'during_resolution') continue;
    if ((step as any).withoutPayingManaCost !== true) continue;
    if (!/\bfrom your hand\b/i.test(raw)) continue;
    if (/\b(?:from exile|from your graveyard|from a graveyard)\b/i.test(raw)) continue;
    const key = String(step.kind) + ':' + raw;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(step);
  }
  return out;
}

export function queueGrantCastPermissionFromHandPromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx?: OracleIRExecutionContext;
  },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || params.irCtx?.sourceId || '').trim() || undefined;
  const controllerId = String(params.controller || '').trim();
  if (!controllerId) return;

  for (const step of collectGrantCastFromHandSteps(result)) {
    if (isOracleIrStepClaimedByQueuedPrompt(gameId, step, { sourceId, sourceName })) continue;
    const raw = String((step as any).raw || '').trim();
    const maxManaValue = resolveMaxManaValueConstraint(raw, state, params.irCtx, sourceId, sourceName);
    const eligible = readPlayerHand(state, controllerId).filter((card) =>
      cardMatchesHandCastClause(card, raw, maxManaValue),
    );
    const offered = eligible
      .map((card) => ({
        id: String(card?.id || ''),
        label: String(card?.name || card?.card?.name || card?.id || 'Card'),
        description: String(card?.type_line || card?.card?.type_line || ''),
        imageUrl: card?.image_uris?.normal || card?.image_uris?.small || card?.card?.image_uris?.normal,
      }))
      .filter((item) => item.id);

    const added = ResolutionQueueManager.addStep(
      gameId,
      attachOracleIrResumeMetadata(
        {
          type: ResolutionStepType.GRAVEYARD_SELECTION,
          playerId: controllerId as PlayerID,
          description: sourceName + ': ' + raw,
          // Shared GRAVEYARD_SELECTION picker reused for hand free-cast selection.
          title: sourceName + ' — Cast from hand',
          zoneLabel: 'hand',
          emptyMessage: 'No eligible spells in hand.',
          mandatory: false,
          sourceId,
          sourceName,
          targetPlayerId: controllerId,
          graveyardCards: offered,
          validTargets: offered,
          minSelections: 0,
          maxSelections: 1,
          minTargets: 0,
          maxTargets: 1,
          destination: 'stack',
          grantCastFromHandWithoutPaying: true,
          grantCastWithoutPaying: true,
          oracleIrChoiceStepJson: JSON.stringify([step]),
          oracleIrControllerId: controllerId,
          oracleIrSourceId: sourceId,
          oracleIrSourceName: sourceName,
        } as any,
        result,
        params,
      ) as any,
    );
    appendQueuedResolutionPromptEvent(ctx, added);
  }
}
