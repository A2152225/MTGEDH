import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Oracle (Rhystic Lightning): deals 4 unless that permanent's controller or that
// player pays {2}. If they do, it deals 2 to that same permanent or player.
const ORACLE =
  "Rhystic Lightning deals 4 damage to any target unless that permanent's controller or that player pays {2}. If they do, Rhystic Lightning deals 2 damage to the permanent or player.";

function steps() {
  return parseOracleTextToIR(ORACLE, 'Rhystic Lightning').abilities.flatMap((ability) => ability.steps || []);
}

function state(extraBattlefield: any[] = []) {
  return {
    players: [
      { id: 'p1', life: 40, hand: [], library: [], graveyard: [] },
      { id: 'p2', life: 40, hand: [], library: [], graveyard: [] },
    ],
    battlefield: extraBattlefield,
    stack: [],
    manaPool: {
      p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 2 },
    },
  } as any;
}

function apply(choice: 'pay' | 'decline', target: { permanentId?: string; playerId?: string }, board: any[] = []) {
  const selectorContext: any = { unlessPaysManaChoice: choice };
  if (target.permanentId) {
    selectorContext.targetPermanentId = target.permanentId;
    selectorContext.chosenObjectIds = [target.permanentId];
    selectorContext.targetPlayerId = 'p2';
  }
  if (target.playerId) {
    selectorContext.targetPlayerId = target.playerId;
    selectorContext.chosenObjectIds = [target.playerId];
  }
  return applyOracleIRStepsToGameState(
    state(board),
    steps() as any,
    buildOracleIRExecutionContext({
      controllerId: 'p1',
      sourceId: 'spell-rhystic',
      sourceName: 'Rhystic Lightning',
      ...selectorContext,
    }),
    { allowOptional: true },
  );
}

describe('Rhystic Lightning unless-pay damage', () => {
  it('parses the pay branch as paidSteps and the decline branch as the nested damage', () => {
    const parsed = steps();
    expect(parsed).toHaveLength(1);
    const tax = parsed[0] as any;
    expect(tax.kind).toBe('unless_pays_mana');
    expect(tax.mana).toBe('{2}');
    expect(tax.who.kind).toBe('controller_of_referenced_object');
    expect(tax.steps[0].kind).toBe('deal_damage');
    expect(tax.steps[0].amount.value).toBe(4);
    expect(tax.steps[0].target.text).toBe('any target');
    expect(tax.paidSteps[0].amount.value).toBe(2);
    expect(tax.paidSteps[0].target.text).toBe('the permanent or player');
  });

  it('deals 2 to the chosen player when they pay {2}', () => {
    const result = apply('pay', { playerId: 'p2' });
    expect(result.automationGaps).toEqual([]);
    expect(result.state.players.find((player: any) => player.id === 'p2').life).toBe(38);
    expect(result.state.manaPool.p2.colorless).toBe(0);
  });

  it('deals 4 to the chosen player when they decline', () => {
    const result = apply('decline', { playerId: 'p2' });
    expect(result.automationGaps).toEqual([]);
    expect(result.state.players.find((player: any) => player.id === 'p2').life).toBe(36);
    expect(result.state.manaPool.p2.colorless).toBe(2);
  });

  it('deals 2 loyalty damage to the chosen planeswalker when its controller pays', () => {
    const walker = {
      id: 'walker',
      controller: 'p2',
      owner: 'p2',
      loyalty: 5,
      counters: { loyalty: 5 },
      card: { name: 'Sweep Walker', type_line: 'Legendary Planeswalker — Walker', loyalty: '5' },
    };
    const result = apply('pay', { permanentId: 'walker' }, [walker]);
    expect(result.automationGaps).toEqual([]);
    const after = result.state.battlefield.find((permanent: any) => permanent.id === 'walker');
    expect(after.loyalty).toBe(3);
    expect(result.state.players.find((player: any) => player.id === 'p2').life).toBe(40);
  });
});
