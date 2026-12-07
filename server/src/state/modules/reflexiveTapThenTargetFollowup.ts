/**
 * Reflexive "tap up to one ... . When you do, ... target ..." (CR 603.12).
 *
 * Nihiloor: "For each opponent, tap up to one untapped creature you control.
 * When you do, gain control of target creature that player controls with power
 * less than or equal to the tapped creature's power ..."
 *
 * The tap is a choice of zero or one permanent (not a target). Only if a
 * permanent was actually tapped does the reflexive ability trigger; its target
 * is chosen then, constrained by "that player" and by the tapped creature's
 * power as it last existed when tapped (LKI). Each opponent gets its own tap
 * choice, asked one at a time so a creature tapped for one opponent is no
 * longer an untapped candidate for the next.
 */
import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { debug } from '../../utils/debug.js';
import { ResolutionStepType } from '../resolution/index.js';
import { queueResolveTopOfStackPrompt } from './resolutionPromptEvents.js';

const REFLEXIVE_TAP_THEN_TARGET =
  /^(for each opponent,\s*)?tap up to one (untapped [^.]+? you control)\.\s*when you do(?: so)?,\s*(.+\btarget\b.+)$/i;

export interface ReflexiveTapThenTarget {
  readonly perOpponent: boolean;
  readonly selectorText: string;
  readonly followup: string;
}

export function parseReflexiveTapThenTarget(effectText: string): ReflexiveTapThenTarget | null {
  const text = String(effectText || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  const match = text.match(REFLEXIVE_TAP_THEN_TARGET);
  if (!match) return null;
  return {
    perOpponent: Boolean(match[1]),
    selectorText: String(match[2] || '').trim().toLowerCase(),
    followup: String(match[3] || '').trim(),
  };
}

function selectorTypeWord(selectorText: string): string {
  const match = selectorText.match(/^untapped (.+?) you control$/i);
  const noun = String(match?.[1] || 'creature').trim().toLowerCase();
  return noun.replace(/s$/, '');
}

export function reflexiveTapCandidates(state: any, controllerId: string, selectorText: string): any[] {
  const typeWord = selectorTypeWord(selectorText);
  return ((state?.battlefield || []) as any[]).filter((perm: any) => {
    if (!perm || String(perm.controller || '') !== String(controllerId)) return false;
    if (perm.tapped === true) return false;
    const typeLine = String(perm.card?.type_line || perm.type_line || '').toLowerCase();
    return typeWord === 'permanent' || typeLine.includes(typeWord);
  });
}

export function queueReflexiveTapChoice(
  ctx: GameContext,
  args: {
    readonly controllerId: string;
    readonly sourceName: string;
    readonly sourceId: string;
    readonly parsed: ReflexiveTapThenTarget;
    readonly remainingPlayerIds: readonly string[];
    readonly card?: any;
  },
): boolean {
  const state = (ctx as any).state;
  const [thatPlayerId, ...rest] = args.remainingPlayerIds;
  const candidates = reflexiveTapCandidates(state, args.controllerId, args.parsed.selectorText);
  if (candidates.length === 0) {
    debug(2, `[reflexiveTapThenTarget] ${args.sourceName}: no ${args.parsed.selectorText}; reflexive ability does not trigger`);
    return false;
  }
  const playerLabel = thatPlayerId
    ? ` (for ${String((state?.players || []).find((p: any) => String(p?.id) === String(thatPlayerId))?.name || thatPlayerId)})`
    : '';
  // Not targeting: a plain choice of one permanent or none.
  queueResolveTopOfStackPrompt(ctx, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: args.controllerId as PlayerID,
    sourceId: args.sourceId,
    sourceName: args.sourceName,
    description: `${args.sourceName}: Tap up to one ${args.parsed.selectorText}${playerLabel}`,
    mandatory: true,
    options: [
      ...candidates.map((perm: any) => ({
        id: String(perm.id),
        label: `Tap ${String(perm.card?.name || perm.name || 'Permanent')}`,
        description: String(perm.card?.type_line || perm.type_line || 'Permanent'),
      })),
      { id: 'no', label: "Don't tap" },
    ],
    minSelections: 1,
    maxSelections: 1,
    reflexiveTapThenTarget: true,
    reflexiveTapThenTargetController: args.controllerId,
    reflexiveTapThenTargetSourceName: args.sourceName,
    reflexiveTapThenTargetSourceId: args.sourceId,
    reflexiveTapThenTargetSelector: args.parsed.selectorText,
    reflexiveTapThenTargetFollowup: args.parsed.followup,
    reflexiveTapThenTargetPerOpponent: args.parsed.perOpponent,
    reflexiveTapThenTargetPlayerId: thatPlayerId || '',
    reflexiveTapThenTargetRemainingPlayerIds: rest,
    ...(args.card ? { reflexiveTapThenTargetCard: args.card } : {}),
  } as any);
  return true;
}

function opponentsInTurnOrder(state: any, controllerId: string): string[] {
  const players = ((state?.players || []) as any[])
    .filter((player: any) => player && player.id && player.hasLost !== true)
    .map((player: any) => String(player.id));
  const start = players.indexOf(String(controllerId));
  const ordered = start >= 0 ? [...players.slice(start + 1), ...players.slice(0, start)] : players;
  return ordered.filter((id) => id !== String(controllerId));
}

export function tryDeferReflexiveTapThenTarget(
  ctx: GameContext,
  item: any,
  triggerController: string,
  sourceName: string,
  sourceId: string,
  effectText: string,
): boolean {
  const parsed = parseReflexiveTapThenTarget(effectText);
  if (!parsed) return false;
  if ((ctx as any).isReplaying) return true;
  const state = (ctx as any).state;
  const playerIds = parsed.perOpponent ? opponentsInTurnOrder(state, triggerController) : [''];
  if (playerIds.length === 0) return true;
  queueReflexiveTapChoice(ctx, {
    controllerId: triggerController,
    sourceName,
    // The reflexive ability's source is the permanent (e.g. "as long as you control Nihiloor"), not the stack item.
    sourceId: String(item?.source || item?.permanentId || item?.sourceId || sourceId || ''),
    parsed,
    remainingPlayerIds: playerIds,
    card: item?.card,
  });
  return true;
}
