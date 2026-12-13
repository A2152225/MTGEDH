// server/src/state/modules/oracleIrServerChosenSourcePrompt.ts
// Source picker for prevent_damage "a [red] source of your choice" (Pay No Heed, Burrenton Forge-Tender,
// Kithkin Armor, Shadowbane). The executor skips the step as player_choice_required until a source is
// chosen; the generic IR TARGET_SELECTION prompt offers permanents and spells (filtered by the named
// color) and resumes the step with the chosen id. The source is chosen on resolution and is not a target
// (CR 609.7a), so hexproof/shroud don't restrict it. Also the AI default: the opponent's biggest threat.

import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import type { PlayerID } from '../../../../shared/src/index.js';
import { ResolutionStepType } from '../resolution/index.js';

const COLOR_LETTER: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const SOURCE_CHOICE_RE = /\b(?:an? )?(?:(white|blue|black|red|green) )?source of your choice\b/i;

function objectColors(obj: any): string[] {
  const card = obj?.card || obj || {};
  const listed = [obj?.colors, card?.colors, card?.color_identity && !card?.colors ? [] : undefined]
    .find((value) => Array.isArray(value)) as unknown[] | undefined;
  if (listed && listed.length > 0) return listed.map((c) => String(c || '').toUpperCase());
  const cost = String(card?.mana_cost || obj?.mana_cost || '').toUpperCase();
  return ['W', 'U', 'B', 'R', 'G'].filter((letter) => cost.includes('{' + letter) || cost.includes('/' + letter));
}

function powerOf(perm: any): number {
  const raw = perm?.basePower ?? perm?.power ?? perm?.card?.power ?? 0;
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) ? n : 0;
}

function sourceChoiceColor(step: OracleEffectStep): string | null {
  if (step.kind !== 'prevent_damage') return null;
  const raw = String((step as any).raw || '').replace(/\s+/g, ' ');
  const match = raw.match(SOURCE_CHOICE_RE);
  return match ? String(match[1] || '').toLowerCase() : null;
}

export function buildChosenSourceTargetPrompt(
  state: any,
  step: OracleEffectStep,
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
): Record<string, unknown> | null {
  const color = sourceChoiceColor(step);
  if (color === null) return null;
  const letter = color ? COLOR_LETTER[color] : '';
  const matchesColor = (obj: any) => !letter || objectColors(obj).includes(letter);
  const options: { id: string; label: string; type: string; description?: string }[] = [];
  for (const perm of (state?.battlefield || []) as any[]) {
    const id = String(perm?.id || '').trim();
    if (!id || !matchesColor(perm)) continue;
    options.push({ id, label: String(perm?.card?.name || perm?.name || id), type: 'permanent' });
  }
  for (const item of (Array.isArray(state?.stack) ? state.stack : []) as any[]) {
    const id = String(item?.id || '').trim();
    if (!id || String(item?.type || 'spell') !== 'spell' || !matchesColor(item)) continue;
    options.push({ id, label: String(item?.card?.name || item?.name || id), type: 'spell', description: 'Spell on the stack' });
  }
  if (options.length === 0) return null;
  const targetDescription = (color ? 'a ' + color + ' ' : 'a ') + 'source of your choice';
  return {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: params.controller,
    description: params.sourceName + ': ' + String((step as any).raw || 'Choose a source'),
    mandatory: true,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    validTargets: options,
    targetTypes: ['permanent', 'spell'],
    minTargets: 1,
    maxTargets: 1,
    targetDescription,
    chosenDamageSourceChoice: true,
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
  };
}

/** AI default: the opponent-controlled source with the most power (else any opponent source, else the first). */
export function chooseAIChosenDamageSource(
  game: any,
  playerId: PlayerID,
  choiceSteps: readonly any[],
  validTargets: readonly any[],
): string[] | null {
  if (!choiceSteps.some((entry) => sourceChoiceColor(entry as OracleEffectStep) !== null)) return null;
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  const stack: any[] = Array.isArray(game?.state?.stack) ? game.state.stack : [];
  const ranked = validTargets
    .map((option: any) => {
      const id = String(option?.id || '').trim();
      const perm = battlefield.find((p) => String(p?.id || '') === id);
      const spell = perm ? null : stack.find((s) => String(s?.id || '') === id);
      const controller = String(perm?.controller || spell?.controller || '').trim();
      const hostile = Boolean(controller) && controller !== String(playerId);
      return { id, score: (hostile ? 100 : 0) + (spell ? 50 : powerOf(perm)) };
    })
    .filter((entry) => entry.id)
    .sort((a, b) => b.score - a.score);
  return ranked.length > 0 ? [ranked[0].id] : null;
}
