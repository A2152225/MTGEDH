// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerGenericPlayerChoicePrompts.ts
// Origin parent: oracleIrServerConnivePlayerChoicePrompts.ts (queuePlayerChoicePromptsFromOracleIRResult).
//
// Generic "choose ..." player_choice steps the parser could not type, opened with existing prompt types by
// choice kind so the effect resumes with the answer:
//   - "Choose a number [between A and B]" (Expel the Interlopers, By Invitation Only): X_VALUE_SELECTION that
//     resumes a choose_number step, binding the chosen number for "the chosen number" / "that many".
//   - "Choose a creature [or planeswalker] you control" / "Choose a nonland permanent" (Final Showdown,
//     Sculpted Sunburst, Gideon's Sacrifice): TARGET_SELECTION of the matching permanents; the answer binds the
//     player_choice step's chosen object.
//   - "Choose a player" / "Choose an opponent" / "Choose another player" (Spectral Searchlight, Valleymaker):
//     TARGET_SELECTION of players (not targeting); the answer binds "that player" (targetPlayerId).
//   - "Choose a permanent type" / "Choose creature or land" / "Choose hexproof or indestructible" (Creeping
//     Renaissance, Winding Way, Linvala): OPTION_CHOICE; the answer binds chosenCardType / chosenKeyword.
//   - "Choose a creature card exiled with ~" / "Choose an exiled card an opponent owns with a void counter on it"
//     (Koh, Dauthi Voidwalker): TARGET_SELECTION of the matching exiled cards; the answer binds the chosen object.
//   - "Choose a counter on target permanent or suspended card" / "Remove that counter or put another of those
//     counters on it" (Clockspinning): OPTION_CHOICE of counter types, then add or remove.
//
// Public entry symbols: buildGenericPlayerChoicePrompt, isGenericPlayerChoiceBridgeable

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import { ResolutionStepType } from '../../resolution/index.js';
import { parseChosenTypeOrKeywordChoice } from '../../../../../rules-engine/src/oracleIRExecutorChosenCardTypeText.js';
import { buildChooseTargetPermanentChoicePrompt, isChooseTargetPermanentChoice } from './oracleIrServerChooseTargetPermanentChoicePrompts.js';

type PlayerChoiceStep = Extract<OracleEffectStep, { kind: 'player_choice' }>;

/** "Choose a number" with no printed range: offer 0..this many. */
const UNBOUNDED_NUMBER_MAX = 20;

const PERMANENT_TYPES = ['creature', 'planeswalker', 'artifact', 'enchantment', 'land', 'battle'] as const;

function normalizeRaw(raw: unknown): string {
  return String(raw || '').replace(/\u2019/g, "'").trim().replace(/\.$/, '').trim();
}

function base(step: PlayerChoiceStep, params: { controller: PlayerID; sourceName: string; sourceId?: string }) {
  return {
    playerId: params.controller,
    description: params.sourceName + ': ' + normalizeRaw(step.raw),
    mandatory: step.optional !== true,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    oracleIrAnsweredGapRaws: [String(step.raw || '').trim()].filter(Boolean),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
  };
}

function buildNumberPrompt(step: PlayerChoiceStep, params: { controller: PlayerID; sourceName: string; sourceId?: string }) {
  const match = normalizeRaw(step.raw).toLowerCase().match(/^choose a number(?: (?:between|from) (\d+) (?:and|to) (\d+))?$/);
  if (!match) return null;
  const minValue = match[1] !== undefined ? Number(match[1]) : 0;
  const maxValue = match[2] !== undefined ? Number(match[2]) : UNBOUNDED_NUMBER_MAX;
  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue) || maxValue < minValue) return null;
  const chooseNumberStep = {
    kind: 'choose_number',
    who: { kind: 'you' },
    min: minValue,
    max: maxValue,
    raw: step.raw,
    ...(step.sequence ? { sequence: step.sequence } : {}),
  };
  return {
    ...base(step, params),
    type: ResolutionStepType.X_VALUE_SELECTION,
    mandatory: true,
    minValue,
    maxValue,
    oracleIrChooseNumberChoice: true,
    oracleIrChoiceStepJson: JSON.stringify([chooseNumberStep]),
  };
}

type PermanentChoiceSpec = { types: string[]; negated: string[]; control: 'you' | 'opponent' | 'not_you' | 'any' };

function parsePermanentChoice(raw: string): PermanentChoiceSpec | null {
  const match = raw.toLowerCase().match(/^choose (?:a|an|one|another) ((?:non[a-z]+ )*[a-z ]+?)(?: (you control|an opponent controls|you don't control))?$/);
  if (!match) return null;
  const words = String(match[1] || '').split(/\s+or\s+|\s+/).filter(Boolean);
  const types: string[] = [];
  const negated: string[] = [];
  for (const word of words) {
    if (word === 'permanent') continue;
    const non = word.match(/^non(.+)$/);
    const typeWord = non ? non[1]! : word;
    if (!(PERMANENT_TYPES as readonly string[]).includes(typeWord)) return null;
    (non ? negated : types).push(typeWord);
  }
  if (!words.includes('permanent') && types.length === 0) return null;
  const control = match[2] === 'you control' ? 'you'
    : match[2] === 'an opponent controls' ? 'opponent'
    : match[2] === "you don't control" ? 'not_you'
    : 'any';
  return { types, negated, control };
}

function buildPermanentPrompt(
  state: any,
  step: PlayerChoiceStep,
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
) {
  const spec = parsePermanentChoice(normalizeRaw(step.raw));
  if (!spec) return null;
  const controller = String(params.controller);
  const options = ((state?.battlefield || []) as any[]).filter((permanent) => {
    const permController = String(permanent?.controller || '').trim();
    if (spec.control === 'you' && permController !== controller) return false;
    if ((spec.control === 'opponent' || spec.control === 'not_you') && permController === controller) return false;
    const typeLine = String(permanent?.card?.type_line || permanent?.type_line || '').toLowerCase();
    if (spec.types.length > 0 && !spec.types.some((type) => typeLine.includes(type))) return false;
    return !spec.negated.some((type) => typeLine.includes(type));
  });
  if (options.length === 0) return null;
  return {
    ...base(step, params),
    type: ResolutionStepType.TARGET_SELECTION,
    validTargets: options.map((permanent) => ({
      id: String(permanent.id),
      name: String(permanent?.card?.name || permanent?.name || permanent.id),
      type: spec.types[0] || 'permanent',
    })),
    targetTypes: spec.types.length > 0 ? [...spec.types] : ['permanent'],
    minTargets: 1,
    maxTargets: 1,
    targetDescription: normalizeRaw(step.raw),
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrPlayerChoiceKind: step.choice,
  };
}

function buildTypeOrKeywordPrompt(step: PlayerChoiceStep, params: { controller: PlayerID; sourceName: string; sourceId?: string }) {
  const choice = parseChosenTypeOrKeywordChoice(step.raw);
  if (!choice) return null;
  return {
    ...base(step, params),
    type: ResolutionStepType.OPTION_CHOICE,
    mandatory: true,
    options: choice.options.map((id) => ({ id, label: id.charAt(0).toUpperCase() + id.slice(1) })),
    minSelections: 1,
    maxSelections: 1,
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrPlayerChoiceKind: choice.kind === 'card_type' ? 'chosen_card_type' : 'chosen_keyword',
  };
}

type ExiledCardChoiceSpec = { type: string; owner: 'you' | 'opponent' | 'any'; withSource: boolean; counter: string };

/** "Choose a creature card exiled with Koh" / "Choose an exiled card an opponent owns with a void counter on it". */
function parseExiledCardChoice(raw: string): ExiledCardChoiceSpec | null {
  const text = raw.toLowerCase();
  const match = text.match(/^choose (?:a|an|one) (?:exiled )?(?:([a-z]+) )?card\b(.*)$/);
  if (!match || !/\bexiled\b/.test(text)) return null;
  const rest = String(match[2] || '');
  const leftover = rest
    .replace(/\s*exiled with [^,]+?(?=\s+(?:an opponent owns|you own|with an? [a-z0-9+/-]+ counter on it)|$)/, '')
    .replace(/\s*(?:an opponent owns|you own)/, '')
    .replace(/\s*with an? [a-z0-9+/-]+ counter on it/, '')
    .trim();
  if (leftover) return null;
  return {
    type: match[1] && match[1] !== 'exiled' ? match[1] : '',
    owner: /\ban opponent owns\b/.test(rest) ? 'opponent' : /\byou own\b/.test(rest) ? 'you' : 'any',
    withSource: /\bexiled with\b/.test(rest),
    counter: (rest.match(/with an? ([a-z0-9+/-]+) counter on it/) || [])[1] || '',
  };
}

function exiledWithSource(card: any, sourceId: string): boolean {
  if (!sourceId) return false;
  return [card?.exiledBy, card?.exiledWith, card?.exiledWithSourceId, card?.card?.exiledBy, card?.card?.exiledWith, card?.card?.exiledWithSourceId]
    .some((value) => String(value || '').trim() === sourceId);
}

function buildExiledCardPrompt(
  state: any,
  step: PlayerChoiceStep,
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
) {
  const spec = parseExiledCardChoice(normalizeRaw(step.raw));
  if (!spec) return null;
  const controller = String(params.controller);
  const sourceId = String(params.sourceId || '').trim();
  const options: any[] = [];
  for (const player of (state?.players || []) as any[]) {
    for (const card of (Array.isArray(player?.exile) ? player.exile : []) as any[]) {
      const owner = String(card?.owner || card?.ownerId || card?.card?.owner || player?.id || '').trim();
      if (spec.owner === 'you' && owner !== controller) continue;
      if (spec.owner === 'opponent' && owner === controller) continue;
      if (spec.withSource && !exiledWithSource(card, sourceId)) continue;
      if (spec.counter && !(Number((card?.counters || card?.card?.counters || {})[spec.counter]) > 0)) continue;
      const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      if (spec.type && !typeLine.includes(spec.type)) continue;
      if (card?.id) options.push(card);
    }
  }
  if (options.length === 0) return null;
  return {
    ...base(step, params),
    type: ResolutionStepType.TARGET_SELECTION,
    validTargets: options.map((card) => ({ id: String(card.id), name: String(card?.name || card?.card?.name || card.id), type: 'card', zone: 'exile' })),
    targetTypes: ['card'],
    minTargets: 1,
    maxTargets: 1,
    targetDescription: normalizeRaw(step.raw),
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrPlayerChoiceKind: step.choice,
  };
}

const PLAYER_CHOICE_RE = /^choose (?:a|an|another|one) (player|opponent)$/i;

/** Follow-ups that hurt "that player" (the AI then chooses an opponent; otherwise itself). */
const HARMFUL_FOLLOW_UP_KINDS = new Set(['lose_life', 'discard', 'mill', 'sacrifice', 'deal_damage', 'destroy', 'exile_top']);

function buildPlayerPrompt(
  state: any,
  step: PlayerChoiceStep,
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
  followingSteps?: readonly unknown[],
) {
  const raw = normalizeRaw(step.raw);
  const match = raw.match(PLAYER_CHOICE_RE);
  if (!match) return null;
  const controller = String(params.controller);
  const excludeController = match[1]!.toLowerCase() === 'opponent' || /^choose another\b/i.test(raw);
  const players = ((state?.players || []) as any[])
    .filter((player) => player && !player.hasLost && !player.eliminated && !player.isSpectator)
    .filter((player) => !excludeController || String(player.id) !== controller)
    .sort((a, b) => Number(String(b.id) === controller) - Number(String(a.id) === controller));
  if (players.length === 0) return null;
  const harmful = (followingSteps || []).some((next) => HARMFUL_FOLLOW_UP_KINDS.has(String((next as any)?.kind || '')));
  const suggested = harmful
    ? players.find((player) => String(player.id) !== controller) || players[0]
    : players[0];
  return {
    ...base(step, params),
    type: ResolutionStepType.TARGET_SELECTION,
    aiSuggestedSelections: [String(suggested.id)],
    validTargets: players.map((player) => ({ id: String(player.id), name: String(player.name || player.id), type: 'player' })),
    targetTypes: ['player'],
    minTargets: 1,
    maxTargets: 1,
    targetDescription: raw,
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrPlayerChoiceKind: step.choice,
    oracleIrChosenPlayerChoice: true,
  };
}

/**
 * "Choose a nonland permanent you don't control, then each other player chooses ..." (Fortunate Few, Sculpted Sunburst):
 * every player's pick matters to the follow-up, so one controller prompt would not complete the effect.
 */
function isMultiPlayerChooseFamily(followingSteps: readonly unknown[] | undefined): boolean {
  return (followingSteps || []).some((next) =>
    /\b(?:each|every) (?:other )?(?:player|opponent) chooses\b|\bchosen (?:by any player )?this way\b|\bnot chosen\b/i.test(String((next as any)?.raw || '')));
}

function counterTypesOnPermanent(permanent: any): string[] {
  const counters = permanent?.counters && typeof permanent.counters === 'object' ? permanent.counters : {};
  return Object.entries(counters)
    .filter(([, amount]) => Number(amount) > 0)
    .map(([kind]) => String(kind || '').trim())
    .filter(Boolean);
}

function buildCounterChoicePrompt(
  state: any,
  step: PlayerChoiceStep,
  params: { controller: PlayerID; sourceName: string; sourceId?: string; targetPermanentId?: string },
) {
  const raw = normalizeRaw(step.raw);
  if (/^remove that counter or put another of those counters on it$/i.test(raw)) {
    return {
      ...base(step, params),
      type: ResolutionStepType.OPTION_CHOICE,
      options: [
        { id: 'remove', label: 'Remove that counter', description: 'Remove that counter' },
        { id: 'add', label: 'Put another of those counters', description: 'Put another of those counters' },
      ],
      minSelections: 1,
      maxSelections: 1,
      oracleIrChoiceStepJson: JSON.stringify([step]),
      oracleIrPlayerChoiceKind: step.choice,
      ...(String(params.targetPermanentId || '').trim()
        ? { oracleIrTargetPermanentId: String(params.targetPermanentId).trim() }
        : {}),
    };
  }
  if (!/^choose a counter on target permanent or suspended card$/i.test(raw)) return null;
  const targetId = String(params.targetPermanentId || '').trim();
  const permanent = ((state?.battlefield || []) as any[]).find((entry) => String(entry?.id || '').trim() === targetId)
    || ((state?.battlefield || []) as any[])[0];
  const types = counterTypesOnPermanent(permanent);
  if (types.length === 0) return null;
  return {
    ...base(step, params),
    type: ResolutionStepType.OPTION_CHOICE,
    options: types.map((kind) => ({ id: kind, label: kind, description: kind })),
    minSelections: 1,
    maxSelections: 1,
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrPlayerChoiceKind: step.choice,
    ...(targetId ? { oracleIrTargetPermanentId: targetId } : {}),
  };
}

/** Prompt for a generic player_choice step by choice kind, or null when the kind is not one of these. */
export function buildGenericPlayerChoicePrompt(
  state: any,
  step: PlayerChoiceStep,
  params: { controller: PlayerID; sourceName: string; sourceId?: string; targetPermanentId?: string },
  followingSteps?: readonly unknown[],
): Record<string, unknown> | null {
  if (step.kind !== 'player_choice' || (step.choice && step.choice !== 'generic')) return null;
  if (isMultiPlayerChooseFamily(followingSteps)) return null;
  return buildNumberPrompt(step, params) || buildTypeOrKeywordPrompt(step, params) || buildPlayerPrompt(state, step, params, followingSteps) || buildPermanentPrompt(state, step, params)
    || buildChooseTargetPermanentChoicePrompt(state, step, params)
    || buildExiledCardPrompt(state, step, params)
    || buildCounterChoicePrompt(state, step, params);
}

/** True when a generic player_choice step has a direct prompt bridge here (number / player / permanent choice). */
export function isGenericPlayerChoiceBridgeable(
  step: { kind?: string; choice?: string; raw?: string },
  followingSteps?: readonly unknown[],
): boolean {
  if (step?.kind !== 'player_choice' || (step.choice && step.choice !== 'generic')) return false;
  if (isMultiPlayerChooseFamily(followingSteps)) return false;
  const raw = normalizeRaw(step.raw);
  return /^choose a number(?: (?:between|from) \d+ (?:and|to) \d+)?$/i.test(raw)
    || PLAYER_CHOICE_RE.test(raw)
    || parseChosenTypeOrKeywordChoice(raw) !== null
    || parsePermanentChoice(raw) !== null
    || parseExiledCardChoice(raw) !== null
    || /^choose a counter on target permanent or suspended card$/i.test(raw)
    || /^remove that counter or put another of those counters on it$/i.test(raw)
    || isChooseTargetPermanentChoice(step);
}
