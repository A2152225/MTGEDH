// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerSweepChoicePrompts.ts
// Generic APNAP keep-choice / sweep and interactive player_choice prompt builders:
//   - total_power_keep_sacrifice: "Each player chooses any number of creatures they control with total power N or less, then sacrifices all other creatures they control"
//   - slot_keep_sacrifice: "For each player, you choose from among the permanents that player controls <type list>. Then each player sacrifices all other nonland permanents they control"
//   - count_keep_sweep: "Each player chooses <a / N> <permanent filter> they control" + return/destroy all other matching permanents
//   - basic_land_type_bounce: "Each player chooses a land they control of each basic land type. Return those lands to their owners' hands."
//   - hand_keep_shuffle_rest: "Each player chooses up to N cards in their hand, then shuffles the rest into their library."
//   - color_keep_exile: "Each player chooses a color. Then exile each permanent unless it's colorless or it's only the color its controller chose."
//   - bid_life: "Each player may bid life..."
//   - pay_any_life_tokens: "Starting with you, each player may pay any amount of life..."
//   - reveal_exile_by_card_type: "For each card type, you may exile a card of that type from among them"
//   - optional_any_number_phase_out: "You may have any number of them phase out"
//
// Public: isSweepOrInteractivePlayerChoiceBridgeable,
//   queueSweepAndInteractiveChoicePromptsFromOracleIRResult,
//   tryQueueOptionalAnyNumberPhaseOutPrompt

import { readFilterPower } from '../../../../../rules-engine/src/oracleIRFilterPowerToughness.js';
import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { assignOnePermanentPerKeepSlot } from '../../../../../rules-engine/src/oracleIRExecutorEachPlayerChooseSacrificeRest.js';
import type { GameContext } from '../../context.js';
import { uid } from '../../utils.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { isOracleIrPlayerChoiceGap } from '../oracleIrServerPromptResumeUtils.js';

export type SweepChoiceKind =
  | 'total_power_keep_sacrifice'
  | 'slot_keep_sacrifice'
  | 'count_keep_sweep'
  | 'basic_land_type_bounce'
  | 'hand_keep_shuffle_rest'
  | 'color_keep_exile'
  | 'bid_life'
  | 'pay_any_life_tokens'
  | 'reveal_exile_by_card_type'
  | 'optional_any_number_phase_out';

export interface SweepChoiceBatch {
  id: string;
  kind: SweepChoiceKind;
  controller: string;
  sourceId?: string;
  sourceName: string;
  answeredGapRaws: string[];
  affectedPlayerIds: string[];
  expectedPlayerIds: string[];
  respondedPlayerIds: string[];
  choices: Record<string, any>;
  // Spec fields by kind
  maxTotalPower?: number;
  keepSlots?: string[];
  keepCount?: number;
  keepFilter?: 'nonland' | 'land' | 'creature' | 'permanent';
  sweepAction?: 'sacrifice' | 'destroy' | 'bounce' | 'exile';
  sweepPool?: 'all' | 'nonland' | 'land' | 'creature';
  maxHandKeep?: number;
  // Bidding / life payment state
  biddingOrder?: string[];
  biddingIndex?: number;
  highBidder?: string;
  highBid?: number;
  drawCount?: number;
  tokenSpec?: { name: string; power: number; toughness: number; colors: string[]; types: string[] };
  // Reveal exile by card type
  revealedCards?: any[];
  continuationStepsJson?: string;
}

const WORD_NUMS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

function parseCountWord(token: string): number {
  const t = String(token || '').trim().toLowerCase();
  if (WORD_NUMS[t] !== undefined) return WORD_NUMS[t];
  const n = parseInt(t, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function normRaw(raw: unknown): string {
  return String(raw || '').replace(/\u2019/g, "'").trim().replace(/\.$/, '').trim();
}

export function classifySweepPlayerChoiceRaw(raw: unknown): SweepChoiceKind | null {
  const r = normRaw(raw);
  if (!r) return null;
  if (/^each player chooses any number of creatures they control with total power \d+ or less$/i.test(r)) {
    return 'total_power_keep_sacrifice';
  }
  if (/^for each player,\s*you choose from among the permanents that player controls\b/i.test(r)) {
    return 'slot_keep_sacrifice';
  }
  if (/^each player chooses a land they control of each basic land type$/i.test(r)) {
    return 'basic_land_type_bounce';
  }
  if (/^each player chooses (?:up to )?(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (?:nonland permanents?|lands?|creatures?|permanents?) they control$/i.test(r)) {
    return 'count_keep_sweep';
  }
  if (/^each player chooses up to (?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) cards? in their hand$/i.test(r)) {
    return 'hand_keep_shuffle_rest';
  }
  if (/^each player chooses a color$/i.test(r)) {
    return 'color_keep_exile';
  }
  if (/^each player may bid life$/i.test(r)) {
    return 'bid_life';
  }
  if (/^starting with you,\s*each player may pay any amount of life$/i.test(r)) {
    return 'pay_any_life_tokens';
  }
  if (/^for each card type,\s*you may exile a card of that type from among them$/i.test(r)) {
    return 'reveal_exile_by_card_type';
  }
  return null;
}

export function isSweepOrInteractivePlayerChoiceBridgeable(steps: readonly OracleEffectStep[]): boolean {
  if (!Array.isArray(steps) || steps.length === 0) return false;
  return steps.some((step) => step?.kind === 'player_choice' && classifySweepPlayerChoiceRaw((step as any).raw) !== null);
}

function getApnapPlayerIds(state: any, controller: PlayerID): string[] {
  const players = (Array.isArray(state?.players) ? state.players : [])
    .filter((p: any) => p && !p.hasLost && !p.eliminated)
    .map((p: any) => String(p.id || '').trim())
    .filter(Boolean);
  if (players.length === 0) return [String(controller)];
  const activeId = String(
    state?.turnPlayer || state?.activePlayerId || state?.activePlayer || players[state?.activePlayerIndex || 0] || controller,
  ).trim();
  const idx = players.indexOf(activeId);
  if (idx <= 0) return players;
  return [...players.slice(idx), ...players.slice(0, idx)];
}

function getTurnOrderStartingWith(state: any, startPlayer: string): string[] {
  const players = (Array.isArray(state?.players) ? state.players : [])
    .filter((p: any) => p && !p.hasLost && !p.eliminated)
    .map((p: any) => String(p.id || '').trim())
    .filter(Boolean);
  const idx = players.indexOf(startPlayer);
  if (idx <= 0) return players;
  return [...players.slice(idx), ...players.slice(0, idx)];
}

function isPermanentOfType(perm: any, typeWord: string): boolean {
  const tl = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
  if (typeWord === 'nonland') return !/\bland\b/.test(tl);
  if (typeWord === 'permanent') return true;
  return new RegExp('\\b' + typeWord + '\\b', 'i').test(tl);
}

function permTargetOption(perm: any) {
  return {
    id: String(perm.id),
    label: String(perm?.card?.name || perm?.name || perm.id),
    name: String(perm?.card?.name || perm?.name || perm.id),
    description: String(perm?.card?.type_line || perm?.type_line || 'permanent'),
    type: String(perm?.card?.type_line || perm?.type_line || 'permanent'),
    imageUrl: perm?.card?.image_uris?.small || perm?.card?.image_uris?.normal,
  };
}

function saveSweepBatch(state: any, batch: SweepChoiceBatch): void {
  state.oracleIrSweepChoiceBatches = state.oracleIrSweepChoiceBatches || {};
  state.oracleIrSweepChoiceBatches[batch.id] = batch;
}

function parseSlotTypesFromRaw(raw: string): string[] {
  const candidates = ['artifact', 'creature', 'enchantment', 'planeswalker', 'land', 'battle'];
  const lower = raw.toLowerCase();
  return candidates.filter((t) => new RegExp('\\b' + t + '\\b').test(lower));
}

function parseSweepContinuation(
  kind: SweepChoiceKind,
  result: OracleIRExecutionResult,
  oracleText: string,
): {
  sweepAction?: 'sacrifice' | 'destroy' | 'bounce' | 'exile';
  sweepPool?: 'all' | 'nonland' | 'land' | 'creature';
  remainingSteps: OracleEffectStep[];
  drawCount?: number;
  tokenSpec?: { name: string; power: number; toughness: number; colors: string[]; types: string[] };
} {
  const pending = Array.isArray(result.pendingContinuationSteps) ? [...result.pendingContinuationSteps] : [];
  const lowerOracle = oracleText.toLowerCase();

  if (kind === 'total_power_keep_sacrifice') {
    const rest = pending.filter((s) => !(s.kind === 'sacrifice' && /all other creatures/i.test(String((s as any).raw || ''))));
    return { sweepAction: 'sacrifice', sweepPool: 'creature', remainingSteps: rest };
  }
  if (kind === 'slot_keep_sacrifice') {
    const rest = pending.filter((s) => !(s.kind === 'sacrifice' && /all other/i.test(String((s as any).raw || ''))));
    const pool = /nonland permanents/i.test(lowerOracle) ? 'nonland' : 'all';
    return { sweepAction: 'sacrifice', sweepPool: pool, remainingSteps: rest };
  }
  if (kind === 'count_keep_sweep') {
    const sweepStepIdx = pending.findIndex(
      (s) =>
        (s.kind === 'move_zone' && /not chosen this way|all other/i.test(String((s as any).raw || '')))
        || (s.kind === 'destroy' && /all other/i.test(String((s as any).raw || '')))
        || (s.kind === 'sacrifice' && /all other|the rest/i.test(String((s as any).raw || ''))),
    );
    let sweepAction: 'sacrifice' | 'destroy' | 'bounce' = 'destroy';
    let sweepPool: 'all' | 'nonland' | 'land' | 'creature' = 'all';
    let remainingSteps = pending;
    if (sweepStepIdx >= 0) {
      const sw = pending[sweepStepIdx];
      const swRaw = String((sw as any).raw || '').toLowerCase();
      if (sw.kind === 'move_zone') sweepAction = 'bounce';
      else if (sw.kind === 'sacrifice') sweepAction = 'sacrifice';
      else sweepAction = 'destroy';
      if (/nonland/.test(swRaw)) sweepPool = 'nonland';
      else if (/\blands?\b/.test(swRaw)) sweepPool = 'land';
      else if (/\bcreatures?\b/.test(swRaw)) sweepPool = 'creature';
      else sweepPool = 'all';
      remainingSteps = pending.filter((_, i) => i !== sweepStepIdx);
    } else if (/return all nonland permanents not chosen/i.test(lowerOracle)) {
      sweepAction = 'bounce';
      sweepPool = 'nonland';
    } else if (/destroy all other permanents/i.test(lowerOracle)) {
      sweepAction = 'destroy';
      sweepPool = 'all';
    }
    return { sweepAction, sweepPool, remainingSteps };
  }
  if (kind === 'basic_land_type_bounce') {
    const rest = pending.filter((s) => !(s.kind === 'move_zone' && /return those lands/i.test(String((s as any).raw || ''))));
    return { sweepAction: 'bounce', sweepPool: 'land', remainingSteps: rest };
  }
  if (kind === 'hand_keep_shuffle_rest') {
    const rest = pending.filter((s) => !/shuffles? the rest into/i.test(String((s as any).raw || '')));
    return { remainingSteps: rest };
  }
  if (kind === 'color_keep_exile') {
    const rest = pending.filter((s) => !(s.kind === 'exile' && /colorless|color its controller chose/i.test(String((s as any).raw || ''))));
    return { sweepAction: 'exile', sweepPool: 'all', remainingSteps: rest };
  }
  if (kind === 'bid_life') {
    let drawCount = 0;
    const drawStep = pending.find((s) => s.kind === 'draw');
    if (drawStep && (drawStep as any).amount?.kind === 'number') {
      drawCount = Number((drawStep as any).amount.value) || 0;
    } else {
      const m = lowerOracle.match(/draws?\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+cards?/i);
      if (m) drawCount = parseCountWord(m[1]);
    }
    return { drawCount, remainingSteps: [] };
  }
  if (kind === 'pay_any_life_tokens') {
    const m = oracleText.match(/creates?\s+a\s+(\d+)\/(\d+)\s+([a-z]+)\s+([A-Z][a-z]+)\s+creature\s+token/i);
    const tokenSpec = m
      ? {
          power: parseInt(m[1], 10) || 1,
          toughness: parseInt(m[2], 10) || 1,
          colors: [m[3][0].toUpperCase()],
          name: m[4],
          types: ['Creature', m[4]],
        }
      : { power: 1, toughness: 1, colors: ['B'], name: 'Rat', types: ['Creature', 'Rat'] };
    return { tokenSpec, remainingSteps: [] };
  }
  if (kind === 'reveal_exile_by_card_type') {
    return { remainingSteps: [] };
  }
  return { remainingSteps: pending };
}

export function queueSweepAndInteractiveChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx?: OracleIRExecutionContext;
    card?: any;
    effectiveCard?: any;
  },
): Set<string> {
  const handledRaws = new Set<string>();
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return handledRaws;

  const sourceName = String(params.sourceName || params.effectiveCard?.name || params.card?.name || 'Spell').trim() || 'Spell';
  const sourceId = String(params.sourceId || params.irCtx?.sourceId || '').trim() || undefined;
  const oracleText = String(params.effectiveCard?.oracle_text || params.card?.oracle_text || '');
  const battlefield: any[] = Array.isArray(state?.battlefield) ? state.battlefield : [];

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap) || String(gap.stepKind || '') !== 'player_choice') continue;
    const raw = String(gap.raw || '').trim();
    const kind = classifySweepPlayerChoiceRaw(raw);
    if (!kind) continue;

    handledRaws.add(raw.toLowerCase());
    const batchId = `${sourceId || uid('sweep_choice')}:${kind}:${uid('b')}`;
    const apnap = getApnapPlayerIds(state, params.controller);
    const cont = parseSweepContinuation(kind, result, oracleText);
    const continuationStepsJson = cont.remainingSteps.length > 0 ? JSON.stringify(cont.remainingSteps) : undefined;

    if (kind === 'total_power_keep_sacrifice') {
      const m = normRaw(raw).match(/total power (\d+) or less/i);
      const maxTotalPower = m ? parseInt(m[1], 10) : 4;
      const choices: Record<string, string[]> = {};
      const expectedPlayerIds: string[] = [];
      const stepsToQueue: any[] = [];
      for (const pid of apnap) {
        const creatures = battlefield.filter((p) => String(p?.controller || '') === pid && isPermanentOfType(p, 'creature'));
        const totalPow = creatures.reduce((sum, c) => sum + Math.max(0, readFilterPower(c, state) ?? (Number(c?.power ?? c?.card?.power ?? 0) || 0)), 0);
        if (creatures.length === 0 || totalPow <= maxTotalPower) {
          choices[pid] = creatures.map((c) => String(c.id));
          continue;
        }
        expectedPlayerIds.push(pid);
        stepsToQueue.push({
          type: ResolutionStepType.TARGET_SELECTION,
          playerId: pid,
          description: `${sourceName}: Choose creatures you control with total power ${maxTotalPower} or less to keep`,
          mandatory: true,
          sourceId,
          sourceName,
          validTargets: creatures.map(permTargetOption),
          targetTypes: ['creature'],
          minTargets: 0,
          maxTargets: creatures.length,
          oracleIrSweepChoiceKind: kind,
          oracleIrSweepBatchId: batchId,
          oracleIrAnsweredGapRaws: [raw],
        });
      }
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: apnap,
        expectedPlayerIds,
        respondedPlayerIds: apnap.filter((p) => !expectedPlayerIds.includes(p)),
        choices,
        maxTotalPower,
        sweepAction: 'sacrifice',
        sweepPool: 'creature',
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      if (stepsToQueue.length === 0) {
        // Still queue a 0-target confirmation? No — apply immediately via queue of 1 step if needed, or resolve via direct call:
        // Wait: if every player has totalPow <= maxTotalPower, nothing gets sacrificed; queue nothing? No, at least one player in sweep has >4 power or we resolve immediately.
        // Force-queue for controller if battlefield has creatures so stepResponseHandlers clears the gap cleanly.
        const ctrlCreatures = battlefield.filter((p) => String(p?.controller || '') === String(params.controller) && isPermanentOfType(p, 'creature'));
        expectedPlayerIds.push(String(params.controller));
        batch.respondedPlayerIds = apnap.filter((p) => p !== String(params.controller));
        stepsToQueue.push({
          type: ResolutionStepType.TARGET_SELECTION,
          playerId: params.controller,
          description: `${sourceName}: Choose creatures you control with total power ${maxTotalPower} or less to keep`,
          mandatory: true,
          sourceId,
          sourceName,
          validTargets: ctrlCreatures.map(permTargetOption),
          targetTypes: ['creature'],
          minTargets: 0,
          maxTargets: ctrlCreatures.length,
          oracleIrSweepChoiceKind: kind,
          oracleIrSweepBatchId: batchId,
          oracleIrAnsweredGapRaws: [raw],
        });
      }
      for (const s of stepsToQueue) ResolutionQueueManager.addStep(gameId, s as any);
      continue;
    }

    if (kind === 'slot_keep_sacrifice') {
      const keepSlots = parseSlotTypesFromRaw(raw);
      const choices: Record<string, string[]> = {};
      const expectedPlayerIds: string[] = [];
      const stepsToQueue: any[] = [];
      for (const pid of apnap) {
        const pool = battlefield.filter((p) =>
          String(p?.controller || '') === pid
          && (cont.sweepPool === 'nonland' ? isPermanentOfType(p, 'nonland') : true)
          && keepSlots.some((slot) => isPermanentOfType(p, slot)),
        );
        const maxAssign = assignOnePermanentPerKeepSlot(pool, keepSlots, 'type');
        if (pool.length === 0) {
          choices[pid] = [];
          continue;
        }
        expectedPlayerIds.push(pid);
        stepsToQueue.push({
          type: ResolutionStepType.TARGET_SELECTION,
          playerId: params.controller,
          description: `${sourceName}: Choose up to one of each (${keepSlots.join(', ')}) for ${pid} to keep`,
          mandatory: true,
          sourceId,
          sourceName,
          validTargets: pool.map(permTargetOption),
          targetTypes: ['permanent'],
          minTargets: Math.min(maxAssign.length, pool.length),
          maxTargets: Math.min(maxAssign.length, pool.length),
          oracleIrSweepChoiceKind: kind,
          oracleIrSweepBatchId: batchId,
          oracleIrSweepTargetPlayerId: pid,
          oracleIrAnsweredGapRaws: [raw],
        });
      }
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: apnap,
        expectedPlayerIds,
        respondedPlayerIds: apnap.filter((p) => !expectedPlayerIds.includes(p)),
        choices,
        keepSlots,
        sweepAction: 'sacrifice',
        sweepPool: cont.sweepPool || 'nonland',
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      for (const s of stepsToQueue) ResolutionQueueManager.addStep(gameId, s as any);
      continue;
    }

    if (kind === 'count_keep_sweep') {
      const m = normRaw(raw).match(/^each player chooses (up to )?(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (nonland permanents?|lands?|creatures?|permanents?) they control$/i);
      const upTo = Boolean(m?.[1]);
      const keepCount = parseCountWord(m?.[2] || '1');
      const filterRaw = String(m?.[3] || 'permanent').toLowerCase();
      const keepFilter: 'nonland' | 'land' | 'creature' | 'permanent' =
        filterRaw.startsWith('nonland') ? 'nonland'
          : filterRaw.startsWith('land') ? 'land'
            : filterRaw.startsWith('creature') ? 'creature' : 'permanent';
      const choices: Record<string, string[]> = {};
      const expectedPlayerIds: string[] = [];
      const stepsToQueue: any[] = [];
      for (const pid of apnap) {
        const pool = battlefield.filter((p) => String(p?.controller || '') === pid && isPermanentOfType(p, keepFilter));
        if (pool.length === 0) {
          choices[pid] = [];
          continue;
        }
        const exact = Math.min(keepCount, pool.length);
        expectedPlayerIds.push(pid);
        stepsToQueue.push({
          type: ResolutionStepType.TARGET_SELECTION,
          playerId: pid,
          description: `${sourceName}: Choose ${upTo ? 'up to ' : ''}${exact} ${keepFilter} permanent(s) you control to keep`,
          mandatory: true,
          sourceId,
          sourceName,
          validTargets: pool.map(permTargetOption),
          targetTypes: [keepFilter === 'creature' ? 'creature' : 'permanent'],
          minTargets: upTo ? 0 : exact,
          maxTargets: exact,
          oracleIrSweepChoiceKind: kind,
          oracleIrSweepBatchId: batchId,
          oracleIrAnsweredGapRaws: [raw],
        });
      }
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: apnap,
        expectedPlayerIds,
        respondedPlayerIds: apnap.filter((p) => !expectedPlayerIds.includes(p)),
        choices,
        keepCount,
        keepFilter,
        sweepAction: cont.sweepAction || 'destroy',
        sweepPool: cont.sweepPool || 'all',
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      for (const s of stepsToQueue) ResolutionQueueManager.addStep(gameId, s as any);
      continue;
    }

    if (kind === 'basic_land_type_bounce') {
      const basicSlots = ['plains', 'island', 'swamp', 'mountain', 'forest'];
      const choices: Record<string, string[]> = {};
      const expectedPlayerIds: string[] = [];
      const stepsToQueue: any[] = [];
      for (const pid of apnap) {
        const lands = battlefield.filter((p) => String(p?.controller || '') === pid && isPermanentOfType(p, 'land'));
        const maxAssign = assignOnePermanentPerKeepSlot(lands, basicSlots, 'basic_land_type');
        if (maxAssign.length === 0) {
          choices[pid] = [];
          continue;
        }
        expectedPlayerIds.push(pid);
        stepsToQueue.push({
          type: ResolutionStepType.TARGET_SELECTION,
          playerId: pid,
          description: `${sourceName}: Choose a land you control of each basic land type to return to hand`,
          mandatory: true,
          sourceId,
          sourceName,
          validTargets: lands.map(permTargetOption),
          targetTypes: ['permanent'],
          minTargets: maxAssign.length,
          maxTargets: maxAssign.length,
          oracleIrSweepChoiceKind: kind,
          oracleIrSweepBatchId: batchId,
          oracleIrAnsweredGapRaws: [raw],
        });
      }
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: apnap,
        expectedPlayerIds,
        respondedPlayerIds: apnap.filter((p) => !expectedPlayerIds.includes(p)),
        choices,
        keepSlots: basicSlots,
        sweepAction: 'bounce',
        sweepPool: 'land',
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      for (const s of stepsToQueue) ResolutionQueueManager.addStep(gameId, s as any);
      continue;
    }

    if (kind === 'hand_keep_shuffle_rest') {
      const m = normRaw(raw).match(/up to (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) cards?/i);
      const maxHandKeep = parseCountWord(m?.[1] || '7');
      const choices: Record<string, string[]> = {};
      const expectedPlayerIds: string[] = [];
      const stepsToQueue: any[] = [];
      for (const pid of apnap) {
        const hand: any[] = Array.isArray(state?.zones?.[pid]?.hand) ? state.zones[pid].hand : [];
        if (hand.length === 0) {
          choices[pid] = [];
          continue;
        }
        expectedPlayerIds.push(pid);
        stepsToQueue.push({
          type: ResolutionStepType.OPTION_CHOICE,
          playerId: pid,
          description: `${sourceName}: Choose up to ${maxHandKeep} cards in your hand to keep (the rest are shuffled into your library)`,
          mandatory: true,
          sourceId,
          sourceName,
          options: hand.map((c: any) => ({ id: String(c.id), label: String(c.name || c.id), description: c.type_line })),
          minSelections: 0,
          maxSelections: Math.min(maxHandKeep, hand.length),
          oracleIrSweepChoiceKind: kind,
          oracleIrSweepBatchId: batchId,
          oracleIrAnsweredGapRaws: [raw],
        });
      }
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: apnap,
        expectedPlayerIds,
        respondedPlayerIds: apnap.filter((p) => !expectedPlayerIds.includes(p)),
        choices,
        maxHandKeep,
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      for (const s of stepsToQueue) ResolutionQueueManager.addStep(gameId, s as any);
      continue;
    }

    if (kind === 'color_keep_exile') {
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: apnap,
        expectedPlayerIds: [...apnap],
        respondedPlayerIds: [],
        choices: {},
        sweepAction: 'exile',
        sweepPool: 'all',
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      for (const pid of apnap) {
        ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.COLOR_CHOICE,
          playerId: pid,
          description: `${sourceName}: Choose a color`,
          mandatory: true,
          sourceId,
          sourceName,
          colors: ['white', 'blue', 'black', 'red', 'green'],
          oracleIrSweepChoiceKind: kind,
          oracleIrSweepBatchId: batchId,
          oracleIrAnsweredGapRaws: [raw],
        } as any);
      }
      continue;
    }

    if (kind === 'bid_life') {
      const order = getTurnOrderStartingWith(state, String(params.controller));
      const ctrlLife = Math.max(0, Number(state?.life?.[params.controller] ?? 40));
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: order,
        expectedPlayerIds: [String(params.controller)],
        respondedPlayerIds: [],
        choices: {},
        biddingOrder: order,
        biddingIndex: 0,
        highBidder: String(params.controller),
        highBid: 0,
        drawCount: cont.drawCount || 4,
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      ResolutionQueueManager.addStep(gameId, {
        type: ResolutionStepType.X_VALUE_SELECTION,
        playerId: params.controller,
        description: `${sourceName}: Start the life bidding (choose your opening bid)`,
        mandatory: true,
        sourceId,
        sourceName,
        minValue: 0,
        maxValue: Math.min(ctrlLife, 10),
        oracleIrSweepChoiceKind: kind,
        oracleIrSweepBatchId: batchId,
        oracleIrAnsweredGapRaws: [raw],
      } as any);
      continue;
    }

    if (kind === 'pay_any_life_tokens') {
      const order = getTurnOrderStartingWith(state, String(params.controller));
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: order,
        expectedPlayerIds: [...order],
        respondedPlayerIds: [],
        choices: {},
        tokenSpec: cont.tokenSpec,
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      for (const pid of order) {
        const pLife = Math.max(0, Number(state?.life?.[pid] ?? 40));
        ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.X_VALUE_SELECTION,
          playerId: pid,
          description: `${sourceName}: Choose any amount of life to pay`,
          mandatory: false,
          sourceId,
          sourceName,
          minValue: 0,
          maxValue: Math.min(pLife, 10),
          oracleIrSweepChoiceKind: kind,
          oracleIrSweepBatchId: batchId,
          oracleIrAnsweredGapRaws: [raw],
        } as any);
      }
      continue;
    }

    if (kind === 'reveal_exile_by_card_type') {
      const lastRevealed = Array.isArray((state as any)?.lastRevealedCards) ? (state as any).lastRevealedCards : [];
      const xVal = Math.max(1, Number(params.irCtx?.xValue ?? 0) || 1);
      let revealed: any[] = lastRevealed.length > 0 ? lastRevealed.map((c: any) => ({ ...c })) : [];
      if (revealed.length === 0) {
        const lib = (ctx as any).libraries?.get(params.controller) || state?.zones?.[params.controller]?.library || [];
        revealed = lib.slice(0, xVal).map((c: any) => ({ ...c }));
      }
      const batch: SweepChoiceBatch = {
        id: batchId,
        kind,
        controller: String(params.controller),
        sourceId,
        sourceName,
        answeredGapRaws: [raw],
        affectedPlayerIds: [String(params.controller)],
        expectedPlayerIds: [String(params.controller)],
        respondedPlayerIds: [],
        choices: {},
        revealedCards: revealed,
        continuationStepsJson,
      };
      saveSweepBatch(state, batch);
      ResolutionQueueManager.addStep(gameId, {
        type: ResolutionStepType.OPTION_CHOICE,
        playerId: params.controller,
        description: `${sourceName}: For each card type, you may exile a card of that type from among the revealed cards`,
        mandatory: false,
        sourceId,
        sourceName,
        options: revealed.length > 0
          ? revealed.map((c: any) => ({ id: String(c.id), label: String(c.name || c.id), description: c.type_line }))
          : [{ id: 'none', label: 'Exile none' }],
        minSelections: 0,
        maxSelections: Math.max(1, revealed.length),
        oracleIrSweepChoiceKind: kind,
        oracleIrSweepBatchId: batchId,
        oracleIrAnsweredGapRaws: [raw],
      } as any);
      continue;
    }
  }

  return handledRaws;
}

export function tryQueueOptionalAnyNumberPhaseOutPrompt(
  ctx: GameContext,
  state: any,
  step: OracleEffectStep,
  params: {
    controller: PlayerID;
    sourceName: string;
    sourceId?: string;
    irCtx?: OracleIRExecutionContext;
  },
): boolean {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return false;
  const raw = String((step as any).raw || '').trim();
  if (step.kind !== 'phase_out' || !/\bany number of (?:them|those)\b/i.test(raw)) return false;

  const boundIds = Array.from(new Set([
    ...(((params.irCtx as any)?.chosenObjectIds as unknown[]) || []),
    ...(((params.irCtx?.selectorContext?.chosenObjectIds as unknown[]) || [])),
    params.irCtx?.targetPermanentId,
    params.irCtx?.targetCreatureId,
  ].map((v) => String(v || '').trim()).filter(Boolean)));
  const battlefield: any[] = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const candidates = boundIds.length > 0
    ? battlefield.filter((p) => boundIds.includes(String(p?.id || '').trim()))
    : battlefield.filter((p) => String(p?.controller || '') === String(params.controller) && isPermanentOfType(p, 'creature'));

  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: params.controller,
    description: `${params.sourceName}: ${raw}`,
    mandatory: false,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    validTargets: candidates.map(permTargetOption),
    targetTypes: ['creature'],
    minTargets: 0,
    maxTargets: candidates.length,
    oracleIrSweepChoiceKind: 'optional_any_number_phase_out',
    oracleIrAnsweredGapRaws: [raw],
  } as any);
  return true;
}
