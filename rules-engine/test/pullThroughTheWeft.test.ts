import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Oracle: Return up to two target nonland permanent cards from your graveyard
// to your hand, then return up to two target land cards from your graveyard
// to the battlefield tapped.
const ORACLE =
  'Return up to two target nonland permanent cards from your graveyard to your hand, then return up to two target land cards from your graveyard to the battlefield tapped.';

function card(id: string, name: string, typeLine: string) {
  return { id, name, type_line: typeLine };
}

function apply(graveyard: any[], chosenObjectIds: string[] = []) {
  const state: any = {
    players: [
      { id: 'p1', life: 40, hand: [], library: [], graveyard, exile: [] },
      { id: 'p2', life: 40, hand: [], library: [], graveyard: [], exile: [] },
    ],
    battlefield: [],
    stack: [],
  };
  const steps = parseOracleTextToIR(ORACLE, 'Pull Through the Weft').abilities.flatMap((ability) => ability.steps || []);
  return applyOracleIRStepsToGameState(
    state,
    steps as any,
    {
      controllerId: 'p1',
      sourceName: 'Pull Through the Weft',
      selectorContext: { chosenObjectIds },
    } as any,
    { allowOptional: true },
  );
}

describe('Pull Through the Weft', () => {
  it('returns the nonland permanents and not the instant when each group is uniquely determined', () => {
    const result = apply([
      card('gy-bear', 'Grizzly Bears', 'Creature — Bear'),
      card('gy-memnite', 'Memnite', 'Artifact'),
      card('gy-bolt', 'Lightning Bolt', 'Instant'),
      card('gy-forest', 'Forest', 'Basic Land — Forest'),
      card('gy-island', 'Island', 'Basic Land — Island'),
    ]);
    expect(result.automationGaps).toEqual([]);
    const player = result.state.players.find((entry: any) => entry.id === 'p1');
    expect(player.hand.map((entry: any) => entry.id).sort()).toEqual(['gy-bear', 'gy-memnite']);
    expect(player.graveyard.map((entry: any) => entry.id)).toEqual(['gy-bolt']);
    const lands = result.state.battlefield.filter((permanent: any) => /forest|island/i.test(String(permanent?.name || permanent?.card?.name || '')));
    expect(lands.map((permanent: any) => permanent.tapped)).toEqual([true, true]);
  });

  it('moves only the already chosen nonland permanents when the graveyard has more than two', () => {
    const result = apply(
      [
        card('gy-bear', 'Grizzly Bears', 'Creature — Bear'),
        card('gy-elf', 'Llanowar Elves', 'Creature — Elf'),
        card('gy-memnite', 'Memnite', 'Artifact'),
        card('gy-bolt', 'Lightning Bolt', 'Instant'),
        card('gy-forest', 'Forest', 'Basic Land — Forest'),
        card('gy-island', 'Island', 'Basic Land — Island'),
      ],
      ['gy-bear', 'gy-elf', 'gy-forest', 'gy-island'],
    );
    expect(result.automationGaps).toEqual([]);
    const player = result.state.players.find((entry: any) => entry.id === 'p1');
    expect(player.hand.map((entry: any) => entry.id).sort()).toEqual(['gy-bear', 'gy-elf']);
    expect(player.graveyard.map((entry: any) => entry.id).sort()).toEqual(['gy-bolt', 'gy-memnite']);
    expect(result.state.battlefield.filter((permanent: any) => permanent.tapped)).toHaveLength(2);
  });
});
