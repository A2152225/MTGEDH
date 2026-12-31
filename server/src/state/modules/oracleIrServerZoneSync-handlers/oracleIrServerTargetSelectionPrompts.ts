// Generic TARGET_SELECTION / player-target prompts for IR steps that recorded
// no_deterministic_target or player_choice_required instead of queuing a prompt.
// When IR cannot pick a unique target, route through the old prompt/apply path
// rather than all-or-nothing gapping (1130b prompt_only / apply restorations).

import type { OracleIRExecutionResult } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionContext } from '../../../../../rules-engine/src/oracleIRExecutionTypes.js';
import type { PlayerID } from '../../../../../shared/src/index.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { attachOracleIrResumeMetadata, findSkippedOracleStep } from '../oracleIrServerPromptResumeUtils.js';
import { buildChosenSourceTargetPrompt } from '../oracleIrServerChosenSourcePrompt.js';
import { buildAttachDestinationPrompt } from './oracleIrServerAttachDestinationPrompt.js';
import { inferTriggeredAbilityTargetMetadata } from '../inferTriggeredAbilityTargetMetadata.js';
import { isRoomDoorLocked, isRoomPermanent } from '../triggers/room.js';
import { isDeclinedZeroTargetClause } from './oracleIrZeroChosenTargetsScope.js';

const TARGETED_STEP_KINDS = new Set([
  'modify_pt',
  'add_counter',
  'remove_counter',
  'exchange_control',
  'attach',
  'grant_static_ability',
  'grant_temporary_ability',
  'gain_control',
  'destroy',
  'exile',
  'unless_pays_mana',
  'tap_or_untap',
  'set_life',
  'prevent_damage',
  'deal_damage',
  'move_zone',
  'look_permanent',
  'choose_target_creature',
  'choose_target_permanent',
  'choose_targets',
]);

const TARGET_GAP_REASONS = new Set([
  'no_deterministic_target',
  'player_choice_required',
]);

type TargetOption = { id: string; label: string; type: string; description?: string; life?: number; controller?: string };

function typeLineOf(obj: any): string {
  return String(obj?.type_line || obj?.card?.type_line || '').toLowerCase();
}

function nameOf(obj: any, fallback: string): string {
  return String(obj?.card?.name || obj?.name || fallback).trim() || fallback;
}

function controllerOf(obj: any): string {
  return String(obj?.controller || obj?.controllerId || '').trim();
}

function parseTargetNeedle(step: OracleEffectStep): string {
  const target = (step as any).target || (step as any).what || {};
  const targetText = String(target.text || target.raw || '').replace(/[’]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
  const raw = String((step as any).raw || '').replace(/[’]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
  // Prefer the bound target phrase, but keep resolution-time "up to" / "for each opponent"
  // qualifiers that live only on the step raw (Mega Flare).
  if (targetText && raw && targetText !== raw) return `${targetText} ${raw}`.trim();
  return targetText || raw;
}

function isUpTo(needle: string): boolean {
  return /\bup to\b/.test(needle);
}

function requestedCount(needle: string): number {
  const m = needle.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:other\s+)?(?:targets?|lands?|creatures?|permanents?|artifacts?|enchantments?|planeswalkers?)\b/);
  if (!m) return 1;
  const word: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const n = word[m[1]] ?? Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function collectCreatureOrPermanentOptions(
  state: any,
  needle: string,
  controller: string,
  sourceId: string,
  wantType: 'creature' | 'land' | 'permanent',
): TargetOption[] {
  const youControl = /\byou control\b/.test(needle);
  const opponentControls = /\b(?:an? opponent controls|that player controls)\b/.test(needle);
  const another = /\banother\b/.test(needle);
  const options: TargetOption[] = [];
  for (const perm of (state?.battlefield || []) as any[]) {
    const id = String(perm?.id || '').trim();
    if (!id) continue;
    if (another && sourceId && id === sourceId) continue;
    const types = typeLineOf(perm);
    if (/\bface-down\b/.test(needle) && !perm?.faceDown) continue;
    if (wantType === 'creature' && !/\bcreature\b/.test(types) && !perm?.faceDown) continue;
    if (wantType === 'land' && !/\bland\b/.test(types)) continue;
    const ctrl = controllerOf(perm);
    if (youControl && ctrl !== controller) continue;
    if (opponentControls && (!ctrl || ctrl === controller)) continue;
    options.push({ id, label: nameOf(perm, id), type: wantType === 'land' ? 'permanent' : wantType, controller: ctrl });
  }
  return options;
}

function collectPlayerOptions(state: any, needle: string, controller: string): TargetOption[] {
  const opponentOnly = /\btarget opponent\b/.test(needle) || /\beach opponent\b/.test(needle);
  const options: TargetOption[] = [];
  for (const player of (state?.players || []) as any[]) {
    if (player?.hasLost || player?.spectator) continue;
    const id = String(player?.id || '').trim();
    if (!id) continue;
    if (opponentOnly && id === controller) continue;
    options.push({
      id,
      label: String(player?.name || id),
      type: 'player',
      description: 'Player',
      life: typeof state?.life?.[id] === 'number' ? state.life[id] : player?.life,
    });
  }
  return options;
}

function buildTargetPrompt(
  state: any,
  step: OracleEffectStep,
  params: { controller: PlayerID; sourceName: string; sourceId?: string; irCtx?: OracleIRExecutionContext },
): Record<string, unknown> | null {
  const attachDestPrompt = buildAttachDestinationPrompt(state, step, params);
  if (attachDestPrompt) return attachDestPrompt;
  // "a source of your choice" (Pay No Heed): chosen on resolution, offered as a one-object pick.
  const chosenSourcePrompt = buildChosenSourceTargetPrompt(state, step, params);
  if (chosenSourcePrompt) return chosenSourcePrompt;
  const needle = parseTargetNeedle(step);
  const isBattlefieldMoveZone =
    step.kind === 'move_zone'
    && !/\bfrom\s+(?:a\s+|your\s+|their\s+|an\s+opponent's\s+|target\s+(?:player's|opponent's)\s+)?(?:graveyard|hand|library|exile)|\bfrom\s+among\b/.test(needle);
  if (step.kind === 'move_zone' && !isBattlefieldMoveZone) return null;
  if (!isBattlefieldMoveZone && !/\btargets?\b/.test(needle) && !/\bup to one\b/.test(needle)) return null;

  const sourceId = String(params.sourceId || '').trim();
  let options: TargetOption[] = [];
  let targetTypes: string[] = ['creature'];
  let targetDescription = 'target creature';

  if (/\btarget opponent\b/.test(needle) || /\btarget player\b/.test(needle)) {
    options = collectPlayerOptions(state, needle, params.controller);
    targetTypes = ['player'];
    targetDescription = /\btarget opponent\b/.test(needle) ? 'target opponent' : 'target player';
  } else if (/\btarget land\b/.test(needle)) {
    options = collectCreatureOrPermanentOptions(state, needle, params.controller, sourceId, 'land');
    targetTypes = ['permanent'];
    targetDescription = 'target land';
  } else if (/\btarget\s+rooms?\b(?!\s+cards?\b)/.test(needle)) {
    const unlockLocked = /\bunlock a locked door\b/.test(needle);
    options = collectCreatureOrPermanentOptions(state, needle, params.controller, sourceId, 'permanent').filter((option) => {
      const permanent = ((state?.battlefield || []) as any[]).find((perm: any) => String(perm?.id || '') === option.id);
      if (!isRoomPermanent(permanent)) return false;
      return !unlockLocked || isRoomDoorLocked(permanent);
    });
    targetTypes = ['permanent'];
    targetDescription = /\btarget rooms? you control\b/.test(needle) ? 'target Room you control' : 'target Room';
  } else if (/\btarget permanent\b/.test(needle)) {
    options = collectCreatureOrPermanentOptions(state, needle, params.controller, sourceId, 'permanent');
    targetTypes = ['permanent'];
    targetDescription = 'target permanent';
  } else if (
    step.kind === 'deal_damage'
    && (/\bany(?:\s+other)?\s+target\b/.test(needle) || /\beach of (?:up to )?(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+targets?\b/.test(needle))
  ) {
    const other = /\bany other target\b/.test(needle);
    const permanents = collectCreatureOrPermanentOptions(
      state,
      other ? `${needle} another` : needle,
      params.controller,
      sourceId,
      'permanent',
    );
    options = [...collectPlayerOptions(state, needle, params.controller), ...permanents];
    targetTypes = ['permanent', 'player'];
    targetDescription = other ? 'any other target' : 'any target';
  } else if (isBattlefieldMoveZone && /\blands?\b/.test(needle) && !/\bnonland\b/.test(needle)) {
    options = collectCreatureOrPermanentOptions(state, needle, params.controller, sourceId, 'land');
    targetTypes = ['permanent'];
    targetDescription = /\byou control\b/.test(needle) ? 'land you control' : 'land';
  } else if (isBattlefieldMoveZone && /\bcreatures?\b/.test(needle) && !/\bnoncreature\b/.test(needle)) {
    options = collectCreatureOrPermanentOptions(state, needle, params.controller, sourceId, 'creature');
    targetTypes = ['creature'];
    targetDescription = /\byou control\b/.test(needle) ? 'creature you control' : 'creature';
  } else if (isBattlefieldMoveZone && /\bpermanents?\b/.test(needle)) {
    const excludeNonland = /\bnonland\b/.test(needle);
    const excludedSubtypes = [...needle.matchAll(/\bnon-([a-z]+)\b/g)].map((m) => String(m[1] || '').toLowerCase()).filter(Boolean);
    options = collectCreatureOrPermanentOptions(state, needle, params.controller, sourceId, 'permanent').filter((opt) => {
      const perm = ((state?.battlefield || []) as any[]).find((p: any) => String(p?.id || '') === opt.id);
      const tl = typeLineOf(perm);
      if (excludeNonland && /\bland\b/.test(tl)) return false;
      if (excludedSubtypes.some((sub) => new RegExp(`\\b${sub}\\b`).test(tl))) return false;
      return true;
    });
    targetTypes = ['permanent'];
    targetDescription = /\byou control\b/.test(needle) ? 'permanent you control' : 'permanent';
  } else if (/\btarget creature\b/.test(needle) || /\btarget creatures\b/.test(needle)) {
    options = collectCreatureOrPermanentOptions(state, needle, params.controller, sourceId, 'creature');
    targetTypes = ['creature'];
    targetDescription = 'target creature';
  } else if (/\btarget\s+(?:[a-z-]+\s+){0,4}spell\b/.test(needle)) {
    const stack = Array.isArray(state?.stack) ? (state.stack as any[]) : [];
    const wantNoncreature = /\bnoncreature\s+spell\b/.test(needle);
    const wantCreature = !wantNoncreature && /\bcreature\s+spell\b/.test(needle);
    const wantInstantOrSorcery = /\binstant or sorcery\s+spell\b/.test(needle);
    const wantArtifactOrCreature = /\bartifact or creature\s+spell\b/.test(needle);
    options = stack
      .filter((item: any) => {
        if (!item || String(item.type || '') !== 'spell') return false;
        if (sourceId && String(item.id || '') === sourceId) return false;
        const tl = typeLineOf(item);
        if (wantNoncreature && tl.includes('creature')) return false;
        if (wantCreature && !tl.includes('creature')) return false;
        if (wantInstantOrSorcery && !tl.includes('instant') && !tl.includes('sorcery')) return false;
        if (wantArtifactOrCreature && !tl.includes('artifact') && !tl.includes('creature')) return false;
        return true;
      })
      .map((item: any) => ({
        id: String(item.id || '').trim(),
        label: nameOf(item, 'Spell'),
        type: 'stack',
        description: String(item?.card?.type_line || 'Spell'),
        controller: controllerOf(item) || undefined,
      }))
      .filter((o) => Boolean(o.id));
    targetTypes = ['stack'];
    targetDescription = wantNoncreature ? 'target noncreature spell' : 'target spell';
  } else {
    const inferred = inferTriggeredAbilityTargetMetadata(needle);
    if (inferred.requiresTarget && inferred.targetType === 'creature' && !inferred.targetZone && Array.isArray(inferred.targetFilterTypes) && inferred.targetFilterTypes.length > 0) {
      const allowed = inferred.targetFilterTypes.map((t) => String(t).toLowerCase());
      options = collectCreatureOrPermanentOptions(state, needle, params.controller, sourceId, 'creature').filter((opt) => {
        const perm = ((state?.battlefield || []) as any[]).find((p: any) => String(p?.id || '') === opt.id);
        const tl = typeLineOf(perm);
        return allowed.some((sub) => tl.includes(sub));
      });
      targetTypes = ['creature'];
      targetDescription = `target ${allowed.join(' or ')}`;
    } else {
      return null;
    }
  }

  if (options.length === 0) return null;
  const forEachOpponent = /\bfor each opponent\b/.test(needle);
  const opponentIds = forEachOpponent
    ? Array.from(new Set(options.map((option) => {
      const permanent = ((state?.battlefield || []) as any[]).find((perm: any) => String(perm?.id || '') === option.id);
      return String(permanent?.controller || permanent?.controllerId || '').trim();
    }).filter((id) => id && id !== String(params.controller))))
    : [];
  const count = forEachOpponent ? Math.max(1, opponentIds.length) : requestedCount(needle);
  const optional = isUpTo(needle) || (step as any).optional === true;
  const minTargets = optional ? 0 : Math.min(count, options.length);
  const maxTargets = Math.max(minTargets, Math.min(count, options.length));
  const targetsPerOpponent = forEachOpponent
    ? Object.fromEntries(opponentIds.map((opponentId) => [
      opponentId,
      options.filter((option) => {
        const permanent = ((state?.battlefield || []) as any[]).find((perm: any) => String(perm?.id || '') === option.id);
        return String(permanent?.controller || permanent?.controllerId || '').trim() === opponentId;
      }),
    ]))
    : undefined;

  return {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: params.controller,
    description: `${params.sourceName}: ${String((step as any).raw || 'Choose targets')}`,
    mandatory: !optional,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    validTargets: options,
    targetTypes,
    minTargets,
    maxTargets,
    targetDescription,
    ...(forEachOpponent ? {
      perOpponent: true,
      targetsPerOpponent,
      minTargetsPerOpponent: optional ? 0 : 1,
      maxTargetsPerOpponent: 1,
    } : {}),
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
  };
}

function dropQueuedTargetGaps(
  state: any,
  result: OracleIRExecutionResult,
  step: OracleEffectStep,
  ctx?: GameContext,
): void {
  const raw = String((step as any).raw || '').trim();
  const kind = String(step.kind || '');
  const matches = (gap: any): boolean =>
    String(gap?.stepKind || '') === kind && String(gap?.raw || '').trim() === raw;

  if (Array.isArray((result as any).automationGaps)) {
    const next = (result as any).automationGaps.filter((gap: any) => !matches(gap));
    (result as any).automationGaps.splice(0, (result as any).automationGaps.length, ...next);
  }
  const holders = [state, (ctx as any)?.state, (result as any)?.state].filter(Boolean);
  const seen = new Set<any>();
  for (const holder of holders) {
    const list = holder.oracleAutomationGaps;
    if (!Array.isArray(list) || seen.has(list)) continue;
    seen.add(list);
    const next = list.filter((gap: any) => !matches(gap));
    list.splice(0, list.length, ...next);
    holder.oracleAutomationGaps = list;
  }
}

function sourceAlreadyHasTargetOrOptionPrompt(
  gameId: string,
  playerId: string,
  sourceId: string | undefined,
  sourceName: string,
): boolean {
  try {
    return ResolutionQueueManager.getStepsForPlayer(gameId, playerId).some((candidate) => {
      if (
        candidate.type !== ResolutionStepType.TARGET_SELECTION
        && candidate.type !== ResolutionStepType.OPTION_CHOICE
      ) {
        return false;
      }
      const stepSource = String((candidate as any)?.sourceId || '');
      const stepName = String((candidate as any)?.sourceName || '');
      if (sourceId && stepSource === sourceId) return true;
      if (sourceName && stepName === sourceName) return true;
      return false;
    });
  } catch {
    return false;
  }
}

export function queueNoDeterministicTargetSelectionPromptsFromOracleIRResult(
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
  if (!gameId || gameId === 'unknown') return;
  const replaying = (ctx as any).isReplaying === true;

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const queuedKeys = new Set<string>();

  for (const gap of [...(result.automationGaps || [])]) {
    const stepKind = String(gap.stepKind || '');
    if (!TARGETED_STEP_KINDS.has(stepKind)) continue;
    if (!TARGET_GAP_REASONS.has(String(gap.reasonCode || ''))) continue;
    // Targets are already chosen; the open question is how to split counters among them.
    if (Array.isArray(gap.metadata?.distributionTargetIds)) continue;
    if (stepKind === 'unless_pays_mana' && String(params.irCtx?.targetSpellId || params.irCtx?.selectorContext?.targetSpellId || gap.metadata?.targetSpellId || '').trim()) continue;

    const step = findSkippedOracleStep(result, gap);
    if (!step) {
      if (sourceAlreadyHasTargetOrOptionPrompt(gameId, params.controller, sourceId, sourceName)) {
        dropQueuedTargetGaps(state, result, { kind: stepKind, raw: String(gap.raw || '') } as OracleEffectStep);
      }
      continue;
    }

    const prompt = buildTargetPrompt(state, step, { controller: params.controller, sourceName, sourceId, irCtx: params.irCtx });
    if (!prompt) {
      if (sourceAlreadyHasTargetOrOptionPrompt(gameId, params.controller, sourceId, sourceName)) {
        dropQueuedTargetGaps(state, result, step, ctx);
      }
      continue;
    }

    const queueKey = `target_sel:${stepKind}:${String((step as any).raw || '')}`;
    if (queuedKeys.has(queueKey)) continue;

    const stepRaw = String((step as any).raw || '');
    const issuedKey = `${String(params.controller)}:${sourceName}:${sourceId || ''}:${stepKind}:${stepRaw}`;
    const issuedKeys = Array.isArray(state?.oracleIrIssuedTargetPromptKeys)
      ? (state.oracleIrIssuedTargetPromptKeys as string[])
      : [];
    const triggerItemForGuard = (Array.isArray(state?.stack) ? state.stack : []).find((item: any) => {
      if (String(item?.type || '') !== 'triggered_ability') return false;
      if (sourceId && (String(item?.id || '') === sourceId || String(item?.source || '') === sourceId || String(item?.permanentId || '') === sourceId)) {
        return true;
      }
      return String(item?.sourceName || item?.card?.name || '') === sourceName;
    });
    const alreadyChosen = Array.isArray(triggerItemForGuard?.targets) && triggerItemForGuard.targets.length > 0;
    const modalText = String(triggerItemForGuard?.effect || triggerItemForGuard?.description || stepRaw);
    const isModal = /[\u2022•]/.test(modalText) && /\b(?:you may )?choose (?:one|two|three|\d+|one or more|any number)\b/i.test(modalText);
    if (isModal) continue;
    if (alreadyChosen || issuedKeys.includes(issuedKey) || isDeclinedZeroTargetClause(params.controller, sourceName, stepRaw)) {
      dropQueuedTargetGaps(state, result, step, ctx);
      continue;
    }
    try {
      const alreadyQueued = ResolutionQueueManager
        .getStepsForPlayer(gameId, params.controller)
        .some((candidate) => {
          if (candidate.type !== ResolutionStepType.TARGET_SELECTION) return false;
          const sameSource = sourceId
            ? String((candidate as any)?.sourceId || '') === sourceId
            : String((candidate as any)?.sourceName || '') === sourceName;
          if (!sameSource) return false;
          const choiceJson = String((candidate as any)?.oracleIrChoiceStepJson || '');
          const desc = String((candidate as any)?.description || '');
          return (stepRaw && (choiceJson.includes(stepRaw) || desc.includes(stepRaw)))
            || choiceJson.length > 0;
        });
      if (alreadyQueued) {
        if (!issuedKeys.includes(issuedKey)) {
          state.oracleIrIssuedTargetPromptKeys = [...issuedKeys, issuedKey];
        }
        dropQueuedTargetGaps(state, result, step, ctx);
        continue;
      }
    } catch {
      // ignore lookup failures; still queue at most once per apply via queuedKeys
    }
    queuedKeys.add(queueKey);
    state.oracleIrIssuedTargetPromptKeys = [...issuedKeys, issuedKey];

    const triggerItem = (Array.isArray(state?.stack) ? state.stack : []).find((item: any) => {
      if (String(item?.type || '') !== 'triggered_ability') return false;
      if (sourceId && (String(item?.id || '') === sourceId || String(item?.source || '') === sourceId || String(item?.permanentId || '') === sourceId)) {
        return true;
      }
      return String(item?.sourceName || item?.card?.name || '') === sourceName;
    });
    if (triggerItem) {
      (prompt as any).targetedTriggeredAbility = true;
      (prompt as any).triggerItem = triggerItem;
      (prompt as any).targetedTriggeredAbilitySourceName = sourceName;
      (prompt as any).targetedTriggeredAbilityDescription = String(triggerItem.effect || triggerItem.description || stepRaw);
      (prompt as any).targetedTriggeredAbilityController = String(params.controller);
    }

    if (replaying) {
      dropQueuedTargetGaps(state, result, step, ctx);
      continue;
    }

    ResolutionQueueManager.addStep(
      gameId,
      attachOracleIrResumeMetadata(prompt, result, { ...params, controller: params.controller }) as any,
    );
    dropQueuedTargetGaps(state, result, step, ctx);
  }

  for (const leftover of [...(result.automationGaps || []), ...((state as any)?.oracleAutomationGaps || [])]) {
    const stepKind = String(leftover?.stepKind || '');
    if (!TARGETED_STEP_KINDS.has(stepKind)) continue;
    if (!TARGET_GAP_REASONS.has(String(leftover?.reasonCode || ''))) continue;
    if (Array.isArray(leftover?.metadata?.distributionTargetIds)) continue;
    if (!sourceAlreadyHasTargetOrOptionPrompt(gameId, params.controller, sourceId, sourceName)
      && !sourceAlreadyHasTargetOrOptionPrompt(gameId, params.controller, String(leftover?.sourceId || '') || undefined, String(leftover?.sourceName || sourceName))) {
      continue;
    }
    dropQueuedTargetGaps(state, result, { kind: stepKind, raw: String(leftover?.raw || '') } as OracleEffectStep, ctx);
  }
}
