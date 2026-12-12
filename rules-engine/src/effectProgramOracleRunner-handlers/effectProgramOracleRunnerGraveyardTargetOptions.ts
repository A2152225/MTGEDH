// Origin: effectProgramOracleRunnerChoiceOptions.ts (buildOracleIRTargetSelectionOptions).
// Per-mode target prompts whose phrase names a card in a graveyard ("return target creature card
// from your graveyard", "exile target card from a graveyard"): the legal targets are graveyard
// cards (CR 115.1), scoped by whose graveyard and filtered by the same criteria move_zone applies.
// Public entry symbols: readGraveyardCardTargetPhrase, buildGraveyardCardTargetOptions.
// Leaf must not import effectProgramOracleRunner.ts or effectProgramOracleRunner-handlers/index.ts.

import type { GameState } from '../../../shared/src';
import type { ChoiceOption } from '../choiceEventsTypes';
import { parseMoveZoneSingleTargetCriteria } from '../oracleIRExecutorZoneOpsSingleTargetCriteria';
import { cardMatchesMoveZoneSingleTargetCriteria } from '../oracleIRExecutorZoneOpsSingleTargetMatchers';

const GRAVEYARD_CARD_TARGET =
  /\b(up to one )?target\s+(.+?\bcards?)\s+(?:from|in)\s+(your|a|an opponent's|target player's|that player's)\s+graveyard\b/i;
const RESOLUTION_DEPENDENT = /\b(?:x|its|it|that|this|those|equal|chosen|named)\b/i;

export type GraveyardCardTargetPhrase = {
  readonly typeText: string;
  readonly scope: 'you' | 'opponents' | 'any';
  readonly optional: boolean;
};

export function readGraveyardCardTargetPhrase(text: string): GraveyardCardTargetPhrase | undefined {
  const match = String(text || '').replace(/[\u2019]/g, "'").match(GRAVEYARD_CARD_TARGET);
  if (!match) return undefined;
  const owner = String(match[3] || '').toLowerCase();
  return {
    typeText: String(match[2] || '').replace(/\bcards\b/i, 'card').trim(),
    scope: owner === 'your' ? 'you' : owner === "an opponent's" ? 'opponents' : 'any',
    optional: Boolean(match[1]),
  };
}

export function buildGraveyardCardTargetOptions(
  state: GameState,
  controllerId: string,
  phrase: GraveyardCardTargetPhrase,
): readonly ChoiceOption[] {
  const criteria = RESOLUTION_DEPENDENT.test(phrase.typeText)
    ? null
    : parseMoveZoneSingleTargetCriteria(phrase.typeText);
  const zones = ((state as any)?.zones || {}) as Record<string, any>;
  const options: ChoiceOption[] = [];
  for (const [playerId, playerZones] of Object.entries(zones)) {
    if (phrase.scope === 'you' && playerId !== controllerId) continue;
    if (phrase.scope === 'opponents' && playerId === controllerId) continue;
    const graveyard = Array.isArray(playerZones?.graveyard) ? playerZones.graveyard : [];
    for (const card of graveyard) {
      const id = String(card?.id || '').trim();
      if (!id) continue;
      if (criteria && !cardMatchesMoveZoneSingleTargetCriteria(card, criteria)) continue;
      options.push({
        id,
        label: String(card?.name || id),
        description: String(card?.type_line || 'Card'),
        controller: playerId,
      } as ChoiceOption);
    }
  }
  return options;
}
