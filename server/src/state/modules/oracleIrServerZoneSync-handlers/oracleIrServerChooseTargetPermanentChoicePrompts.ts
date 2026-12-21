// "Choose target <permanent> [you control] [that ...]" generic player_choice steps (saga chapters such as
// "I, II - Choose target nontoken creature you control that doesn't have the same name as a token you control").
// The chosen permanent is bound as chosenObjectIds so a following "copy of it" copies it, not the source.
// Public: buildChooseTargetPermanentChoicePrompt, isChooseTargetPermanentChoice.
import type { PlayerID } from '../../../../../shared/src/index.js';
import { ResolutionStepType } from '../../resolution/index.js';

type ChooseTargetSpec = {
  noun: string;
  nontoken: boolean;
  control: 'you' | 'opponent' | 'any';
  notSameNameAsYourTokens: boolean;
};

function normalize(raw: unknown): string {
  return String(raw || '')
    .replace(/\u2019/g, "'")
    .trim()
    .replace(/\.$/, '')
    // Saga chapter labels: "I, II - Choose ..."
    .replace(/^[IVX]+(?:,\s*[IVX]+)*\s*[\u2014-]\s*/i, '')
    .trim();
}

function parseChooseTargetPermanent(raw: unknown): ChooseTargetSpec | null {
  const text = normalize(raw).toLowerCase();
  const m = text.match(/^choose target (nontoken )?([a-z]+)(?: (you control|an opponent controls))?( that doesn't have the same name as a token you control)?$/);
  if (!m) return null;
  const noun = String(m[2] || '');
  if (!['creature', 'permanent', 'artifact', 'enchantment', 'land', 'planeswalker'].includes(noun)) return null;
  return {
    noun,
    nontoken: Boolean(m[1]),
    control: m[3] === 'you control' ? 'you' : m[3] === 'an opponent controls' ? 'opponent' : 'any',
    notSameNameAsYourTokens: Boolean(m[4]),
  };
}

export function isChooseTargetPermanentChoice(step: { kind?: string; choice?: string; raw?: string }): boolean {
  if (step?.kind !== 'player_choice' || (step.choice && step.choice !== 'generic')) return false;
  return parseChooseTargetPermanent(step.raw) !== null;
}

function nameOf(permanent: any): string {
  return String(permanent?.card?.name || permanent?.name || '').trim().toLowerCase();
}

export function buildChooseTargetPermanentChoicePrompt(
  state: any,
  step: { kind?: string; choice?: string; raw?: string; optional?: boolean },
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
): Record<string, unknown> | null {
  if (!isChooseTargetPermanentChoice(step)) return null;
  const spec = parseChooseTargetPermanent(step.raw)!;
  const controller = String(params.controller);
  const battlefield = (state?.battlefield || []) as any[];
  const yourTokenNames = new Set(
    battlefield
      .filter((p) => String(p?.controller || '') === controller && (p?.isToken === true || p?.card?.isToken === true))
      .map(nameOf)
      .filter(Boolean),
  );
  const options = battlefield.filter((permanent) => {
    const permController = String(permanent?.controller || '').trim();
    if (spec.control === 'you' && permController !== controller) return false;
    if (spec.control === 'opponent' && permController === controller) return false;
    const typeLine = String(permanent?.card?.type_line || permanent?.type_line || '').toLowerCase();
    if (spec.noun !== 'permanent' && !new RegExp('\\b' + spec.noun + '\\b').test(typeLine)) return false;
    if (spec.nontoken && (permanent?.isToken === true || permanent?.card?.isToken === true)) return false;
    if (spec.notSameNameAsYourTokens && yourTokenNames.has(nameOf(permanent))) return false;
    return true;
  });
  if (options.length === 0) return null;
  const raw = String(step.raw || '').trim();
  return {
    playerId: params.controller,
    description: params.sourceName + ': ' + normalize(step.raw),
    mandatory: step.optional !== true,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    oracleIrAnsweredGapRaws: [raw].filter(Boolean),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
    type: ResolutionStepType.TARGET_SELECTION,
    validTargets: options.map((permanent) => ({
      id: String(permanent.id),
      name: String(permanent?.card?.name || permanent?.name || permanent.id),
      type: spec.noun,
    })),
    targetTypes: [spec.noun],
    minTargets: 1,
    maxTargets: 1,
    targetDescription: normalize(step.raw),
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrPlayerChoiceKind: 'generic',
  };
}
