// Origin parent: oracleIRParserPostprocessLookChooseFromTop.ts
// Cluster: "Target player reveals cards from the top of their library until a card with that
// name is revealed. If it is, that player puts the rest ... Otherwise, the player shuffles."
// Public entry: parseChosenNameRevealUntilLibrarySplit.

import type { OracleEffectStep } from './oracleIR';

function stepRaw(step: OracleEffectStep | undefined): string {
  return String((step as { raw?: unknown } | undefined)?.raw || '')
    .replace(/\s+/g, ' ')
    .replace(/[.]+$/g, '')
    .trim();
}

const REVEAL_UNTIL_NAME =
  /^target player reveals cards from the top of their library until a card with that name is revealed$/i;
const IF_IT_IS =
  /^if it is, that player puts the rest of the revealed cards into their graveyard and puts the card with the chosen name on top of their library$/i;
const OTHERWISE_SHUFFLES = /^otherwise, the player shuffles$/i;

export function parseChosenNameRevealUntilLibrarySplit(
  current: OracleEffectStep,
  next: OracleEffectStep | undefined,
  after: OracleEffectStep | undefined,
): { readonly steps: readonly OracleEffectStep[]; readonly consumed: number } | null {
  if (!REVEAL_UNTIL_NAME.test(stepRaw(current))) return null;
  if (!IF_IT_IS.test(stepRaw(next))) return null;
  if (!OTHERWISE_SHUFFLES.test(stepRaw(after))) return null;

  const revealRaw = stepRaw(current);
  const ifRaw = stepRaw(next);
  const otherwiseRaw = stepRaw(after);

  return {
    consumed: 3,
    steps: [
      {
        kind: 'reveal_top',
        who: { kind: 'target_player' },
        amount: { kind: 'reference_amount', raw: 'until a card with the chosen name is revealed' },
        raw: revealRaw,
      } as unknown as OracleEffectStep,
      {
        kind: 'conditional',
        condition: { kind: 'if', raw: 'a card with the chosen name was revealed' },
        steps: [
          {
            kind: 'move_zone',
            what: { kind: 'raw', text: 'the other revealed cards' },
            to: 'graveyard',
            toRaw: 'their graveyard',
            raw: 'that player puts the rest of the revealed cards into their graveyard',
          },
          {
            kind: 'move_zone',
            what: { kind: 'raw', text: 'the card with the chosen name' },
            to: 'library',
            toRaw: 'the top of their library',
            raw: 'puts the card with the chosen name on top of their library',
          },
        ],
        elseSteps: [
          {
            kind: 'shuffle_library',
            who: { kind: 'target_player' },
            raw: 'the player shuffles',
          },
        ],
        raw: `${ifRaw}. ${otherwiseRaw}`,
      } as unknown as OracleEffectStep,
    ],
  };
}
