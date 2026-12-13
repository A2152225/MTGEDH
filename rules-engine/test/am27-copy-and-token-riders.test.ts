import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

/** AM-27: token enters-with-counters riders and copy_spell riders (parser folds + executor). */
const stepsOf = (text: string, name: string): any[] => (parseOracleTextToIR(text, name) as any).abilities.flatMap((a: any) => a.steps);
function flat(steps: readonly any[]): any[] {
  return steps.flatMap((step: any) => [step, ...(step?.kind === 'conditional' ? flat([...(step.steps || []), ...(step.elseSteps || [])]) : [])]);
}
const OCHRE = 'Trample\nOchre Jelly enters with X +1/+1 counters on it.\nSplit — When Ochre Jelly dies, if it had two or more +1/+1 counters on it, create a token that\'s a copy of it at the beginning of the next end step. The token enters with half that many +1/+1 counters on it, rounded down.';

function baseState(): any {
  return {
    players: [{ id: 'p1', life: 40, library: [], hand: [], graveyard: [], exile: [] }, { id: 'p2', life: 40, library: [], hand: [], graveyard: [], exile: [] }],
    battlefield: [],
    stack: [],
    turnPlayer: 'p1',
    phase: 'main1',
  };
}

describe('AM-27 token enters-with-counters rider', () => {
  it('folds a fixed counter rider onto create_token and the token enters with it', () => {
    const steps = stepsOf('Create a 1/1 white Soldier creature token. The token enters with two +1/+1 counters on it.', 'Test Rider');
    const all = flat(steps);
    expect(all.some((s) => s.kind === 'unknown')).toBe(false);
    const create = all.find((s) => s.kind === 'create_token');
    expect(create?.withCounters).toEqual({ '+1/+1': 2 });
    const result: any = applyOracleIRStepsToGameState(baseState(), steps, { controllerId: 'p1', sourceName: 'Test Rider' } as any, { allowOptional: true } as any);
    const token = (result.state.battlefield || []).find((p: any) => p?.isToken);
    expect(token?.counters?.['+1/+1']).toBe(2);
  });

  it('Ochre Jelly keeps a half-that-many rider on the delayed token copy and resolves it from last-known counters', () => {
    const all = flat(stepsOf(OCHRE, 'Ochre Jelly'));
    expect(all.some((s) => s.kind === 'unknown' && /token enters with/i.test(String(s.raw || '')))).toBe(false);
    const delayed = all.find((s) => s.kind === 'schedule_delayed_trigger');
    expect(delayed?.tokenEntersWithCountersRider).toMatchObject({ counter: '+1/+1', thatManyFactor: 0.5, round: 'down' });
    const lastKnown = { id: 'ochre', controller: 'p1', owner: 'p1', counters: { '+1/+1': 5 }, card: { id: 'ochre_c', name: 'Ochre Jelly', type_line: 'Creature — Ooze', oracle_text: OCHRE } };
    const result: any = applyOracleIRStepsToGameState(baseState(), [delayed], { controllerId: 'p1', sourceId: 'ochre', sourceName: 'Ochre Jelly', sourceLastKnownPermanent: lastKnown } as any, { allowOptional: true } as any);
    expect(JSON.stringify(result.state)).toMatch(/The token enters with 2 \+1\/\+1 counters on it/);
  });
});

describe('AM-27 copy_spell riders', () => {
  it('reads "three times" / "twice" after a target spell as the copy count', () => {
    const myojin = flat(stepsOf('{3}, Remove three divinity counters from Myojin of Cryptic Dreams: Copy target permanent spell you control three times. (The copies become tokens.)', 'Myojin of Cryptic Dreams')).find((s) => s.kind === 'copy_spell');
    expect(myojin?.copies).toEqual({ kind: 'number', value: 3 });
    expect(String(myojin?.target?.text || '')).not.toMatch(/three times/);
    const venser = flat(stepsOf('Whenever you cast a spell, copy target instant or sorcery spell an opponent controls twice. You may choose new targets for the copies.', 'Venser, Fervent Forger')).find((s) => s.kind === 'copy_spell');
    expect(venser).toMatchObject({ copies: { kind: 'number', value: 2 }, allowNewTargets: true });
  });

  it('folds the retarget rider onto a copy inside a cast condition (Lutri)', () => {
    const all = flat(stepsOf('When Lutri, the Spellchaser enters, if you cast it, copy target instant or sorcery spell you control. You may choose new targets for the copy.', 'Lutri, the Spellchaser'));
    expect(all.some((s) => s.kind === 'unknown')).toBe(false);
    expect(all.find((s) => s.kind === 'copy_spell')?.allowNewTargets).toBe(true);
  });

  it('folds a kicked "copy that spell twice instead" rider onto the next-spell copy (Sea Gate Stormcaller)', () => {
    const all = flat(stepsOf('Kicker {4}{U}\nWhen Sea Gate Stormcaller enters, copy the next instant or sorcery spell with mana value 2 or less you cast this turn when you cast it. If Sea Gate Stormcaller was kicked, copy that spell twice instead. You may choose new targets for the copies.', 'Sea Gate Stormcaller'));
    const copy = all.find((s) => s.kind === 'copy_spell');
    expect(copy?.kickedCopies).toBe(2);
    expect(all.some((s) => /was kicked/i.test(String(s.raw || '')) && s.kind !== 'copy_spell')).toBe(false);
  });
});

describe('AM-27 Ghostly Flicker', () => {
  it('returns "those cards" exiled by the bound two-target exile', () => {
    const text = 'Exile two target artifacts, creatures, and/or lands you control, then return those cards to the battlefield under your control.';
    const mk = (id: string, typeLine: string) => ({ id, controller: 'p1', owner: 'p1', counters: {}, card: { id: id + '_card', name: id, type_line: typeLine, oracle_text: '' } });
    const state = { ...baseState(), battlefield: [mk('relic', 'Artifact'), mk('bear', 'Creature — Bear'), mk('other', 'Creature — Elf')] };
    const result: any = applyOracleIRStepsToGameState(state, stepsOf(text, 'Ghostly Flicker'), { controllerId: 'p1', sourceName: 'Ghostly Flicker', selectorContext: { chosenObjectIds: ['relic', 'bear'] } } as any, { allowOptional: true } as any);
    expect((result.automationGaps || []).length).toBe(0);
    const names = result.state.battlefield.map((p: any) => p.card?.name).sort();
    expect(names).toEqual(['bear', 'other', 'relic']);
    expect(result.state.battlefield.filter((p: any) => p.id === 'relic' || p.id === 'bear')).toHaveLength(0);
    expect(result.state.players[0].exile).toHaveLength(0);
  });
});

describe('AM-27 Vulshok Battlemaster', () => {
  it('"it" in a self-enters attach trigger is the source permanent', () => {
    const text = 'Haste\nWhen Vulshok Battlemaster enters, attach all Equipment on the battlefield to it. (Control of the Equipment doesn\'t change.)';
    const steps = stepsOf(text, 'Vulshok Battlemaster').filter((s: any) => s.kind === 'attach');
    const mk = (id: string, typeLine: string, controller = 'p1', extra: any = {}) => ({ id, controller, owner: controller, counters: {}, ...extra, card: { id: id + '_card', name: id, type_line: typeLine, oracle_text: '' } });
    const state = { ...baseState(), battlefield: [
      { ...mk('src', 'Creature — Human Warrior'), card: { id: 'src_card', name: 'Vulshok Battlemaster', type_line: 'Creature — Human Warrior', oracle_text: text } },
      mk('bear', 'Creature — Bear', 'p2'), mk('eq1', 'Artifact — Equipment'), mk('eq2', 'Artifact — Equipment', 'p2', { attachedTo: 'bear' }),
    ] };
    const result: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'src', sourceName: 'Vulshok Battlemaster' } as any, { allowOptional: true } as any);
    const byId = (id: string) => result.state.battlefield.find((p: any) => p.id === id);
    expect(byId('eq1')?.attachedTo).toBe('src');
    expect(byId('eq2')?.attachedTo).toBe('src');
    expect(byId('eq2')?.controller).toBe('p2');
  });

  it('attaching all Equipment when there is none is a legal no-op, not a gap', () => {
    const text = 'Haste\nWhen Vulshok Battlemaster enters, attach all Equipment on the battlefield to it. (Control of the Equipment doesn\'t change.)';
    const steps = stepsOf(text, 'Vulshok Battlemaster').filter((s: any) => s.kind === 'attach');
    const state = { ...baseState(), battlefield: [{ id: 'src', controller: 'p1', owner: 'p1', counters: {}, card: { id: 'src_card', name: 'Vulshok Battlemaster', type_line: 'Creature — Human Warrior', oracle_text: text } }] };
    const result: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'src', sourceName: 'Vulshok Battlemaster' } as any, { allowOptional: true } as any);
    expect((result.automationGaps || []).length).toBe(0);
    expect(result.appliedSteps.some((s: any) => s.kind === 'attach')).toBe(true);
  });
});

