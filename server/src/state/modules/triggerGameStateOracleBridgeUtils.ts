import type { PlayerID } from '../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionResult } from '../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../context.js';
import { transformPermanentToFace } from './day-night.js';
import { tryResolveThassasOracleWin } from './game-state-effects.js';
import { queueInitiativeVentureTrigger, resolveVentureProgress } from './triggerVentureUtils.js';
import { queueParsedKeywordAction } from './triggerEmissionFamilyUtils.js';
import { queueDieRollResultTriggers } from './triggers/eventSpecificLegacyTriggers.js';
import { isRoomPermanent, queueRoomUnlockDoorTriggers } from './triggers/room.js';

function normalizeEffectText(text: string): string {
  return String(text || '').replace(/\u2019/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
}

function collectEffectText(
  result: OracleIRExecutionResult,
  effectText?: string,
): string {
  const parts = [
    effectText,
    ...(result.appliedSteps || []).map((step) => String((step as any).raw || '')),
    ...(result.skippedSteps || []).map((step) => String((step as any).raw || '')),
  ].filter(Boolean);
  return normalizeEffectText(parts.join(' '));
}

function appliedStepKinds(result: OracleIRExecutionResult): Set<string> {
  return new Set(
    (result.appliedSteps || []).map((step: OracleEffectStep) => String(step.kind || '')),
  );
}

/**
 * Post-IR server bridge for monarch/initiative/venture/win/transform/city's blessing
 * (replaces legacy body hook; runs only for trigger resolution).
 */
export function bridgeGameStateOracleEffectsAfterOracleIR(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    readonly controller: PlayerID;
    readonly sourceName: string;
    readonly sourceId?: string;
    readonly triggerItem?: any;
    readonly effectText?: string;
  },
): void {
  if ((ctx as any).isReplaying) return;

  const desc = collectEffectText(result, params.effectText);
  const kinds = appliedStepKinds(result);

  // Activated abilities (Maze's End family) also apply win_game; they have no triggerItem.
  if (kinds.has('win_game')) {
    if (state.winner && !state.gameOver) {
      state.gameOver = true;
      if (!state.winCondition) {
        state.winCondition = `${params.sourceName}: you win the game`;
      }
    }
  }

  if (/\bunlock a locked door\b/.test(desc) && kinds.has('grant_static_ability')) {
    const battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
    const targetIds = [
      ...(Array.isArray(params.triggerItem?.targets) ? params.triggerItem.targets : []),
      params.triggerItem?.targetPermanentId,
      params.triggerItem?.targetId,
    ].map((id: unknown) => String(id || '').trim()).filter(Boolean);
    const unlockedRooms = battlefield.filter((permanent: any) => {
      if (!isRoomPermanent(permanent) || permanent?.justUnlockedDoor !== true) return false;
      const id = String(permanent?.id || '').trim();
      if (targetIds.length > 0 && !targetIds.includes(id)) return false;
      return String(permanent?.controller || '') === String(params.controller || '');
    });
    for (const room of unlockedRooms) {
      delete room.justUnlockedDoor;
      const alreadyQueued = (Array.isArray(state.stack) ? state.stack : []).some((item: any) =>
        item?.triggerType === 'unlock_door' && String(item?.permanentId || item?.source || '') === String(room.id || ''),
      );
      if (!alreadyQueued) queueRoomUnlockDoorTriggers(ctx, room, params.controller);
    }
  }

  if (!params.triggerItem) return;

  const triggerSourceId = String(
    params.sourceId
    || params.triggerItem?.permanentId
    || params.triggerItem?.sourceId
    || params.triggerItem?.source
    || '',
  ).trim();

  const actionByStep: Record<string, string> = {
    connive: 'connive',
    proliferate: 'proliferate',
    clash: 'clash',
    roll_die: 'roll_die',
    exert: 'exert',
    ring_tempts_you: 'ring_tempts',
    vote: 'vote',
    collect_evidence: 'collect_evidence',
  };
  const pendingCoinWins = Array.isArray(state.pendingCoinFlipWins) ? state.pendingCoinFlipWins.splice(0) : [];
  for (const winnerId of pendingCoinWins) {
    const playerId = String(winnerId || '').trim();
    if (playerId) queueParsedKeywordAction(ctx, playerId, 'win_coin_flip');
  }
  const pendingCoinLosses = Array.isArray(state.pendingCoinFlipLosses) ? state.pendingCoinFlipLosses.splice(0) : [];
  for (const loserId of pendingCoinLosses) {
    const playerId = String(loserId || '').trim();
    if (playerId) queueParsedKeywordAction(ctx, playerId, 'lose_coin_flip');
  }
  const pendingClashWins = Array.isArray(state.pendingClashWins) ? state.pendingClashWins.splice(0) : [];
  for (const winnerId of pendingClashWins) {
    const playerId = String(winnerId || '').trim();
    if (playerId) queueParsedKeywordAction(ctx, playerId, 'win_clash');
  }

  const queuedActions = new Set<string>();
  for (const step of result.appliedSteps || []) {
    const kind = String((step as any)?.kind || '');
    let action = actionByStep[kind]
      || (kind === 'impulse_exile_top' && /until you exile a nonland card with mana value/i.test(String((step as any)?.raw || '')) ? 'discover' : '');
    if (!action && kind === 'add_player_counter' && String((step as any)?.counter || '').toLowerCase() === 'energy') {
      action = 'get_energy';
    }
    if (!action || queuedActions.has(action)) continue;
    queuedActions.add(action);
    queueParsedKeywordAction(ctx, String(params.controller), action);
  }
  if (queuedActions.has('roll_die')) {
    const roll = (state as any).lastDieRollByPlayer?.[String(params.controller)];
    const results = Array.isArray(roll?.results) ? roll.results : (roll?.result != null ? [roll.result] : []);
    queueDieRollResultTriggers(ctx, String(params.controller), results);
  }

  if (!kinds.has('become_monarch') && (desc.includes('become the monarch') || desc.includes('you become the monarch'))) {
    state.monarch = params.controller;
    queueParsedKeywordAction(ctx, String(params.controller), 'become_monarch');
  }

  const tookInitiative = kinds.has('take_initiative')
    || desc.includes('take the initiative')
    || desc.includes('you take the initiative');
  if (tookInitiative) {
    if (state.initiative !== params.controller) {
      state.initiative = params.controller;
    }
    if (triggerSourceId) {
      queueInitiativeVentureTrigger(ctx, params.controller, triggerSourceId);
    }
  }

  // The IR choice-family queue also sees the skipped venture step as a gap; mark it handled so it ventures once.
  const markVentured = (): void => { (result as unknown as { venturedByTriggerBridge?: boolean }).venturedByTriggerBridge = true; };

  if (!tookInitiative && /\bventure into undercity\b/.test(desc)) {
    markVentured();
    resolveVentureProgress(ctx, params.controller, params.sourceName, triggerSourceId, 'undercity');
    return;
  }

  if (!kinds.has('venture_into_dungeon') && /\bventure into the dungeon\b/.test(desc)) {
    markVentured();
    resolveVentureProgress(ctx, params.controller, params.sourceName, triggerSourceId, 'dungeon');
    return;
  }

  if (desc.includes("you get the city's blessing")) {
    state.cityBlessing = state.cityBlessing || {};
    state.cityBlessing[String(params.controller)] = true;
  }

  const thassaConditionalWin = /if x is greater than or equal to the number of cards in your library.*you win the game/i.test(desc);
  if (kinds.has('win_game')) {
    // IR win_game sets winner/status but the server UI and tests use gameOver.
    if (state.winner && !state.gameOver) {
      state.gameOver = true;
      if (!state.winCondition) {
        state.winCondition = `${params.sourceName}: you win the game`;
      }
    }
  } else if (thassaConditionalWin || String(params.sourceName || '').toLowerCase().includes("thassa's oracle")) {
    tryResolveThassasOracleWin(ctx, params.controller, params.sourceName);
  } else if (desc.includes('you win the game') && !state.gameOver) {
    state.winner = params.controller;
    state.gameOver = true;
    state.winCondition = `${params.sourceName}: you win the game`;
  }

  if (!desc.includes('transform')) return;

  const battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
  const triggerPermanentId = String(
    params.triggerItem?.permanentId || params.triggerItem?.sourceId || '',
  ).trim();
  const sourceNameCandidates = new Set(
    [
      String(params.sourceName || '').trim().toLowerCase(),
      String(params.triggerItem?.sourceName || '').trim().toLowerCase(),
    ].filter(Boolean),
  );

  const permanent = battlefield.find((perm: any) => {
    if (!perm) return false;
    if (triggerPermanentId && String(perm.id || '') === triggerPermanentId) return true;
    const name = String(perm.card?.name || '').trim().toLowerCase();
    return sourceNameCandidates.has(name);
  });

  if (permanent) {
    transformPermanentToFace(permanent, 1, ctx);
  }
}
