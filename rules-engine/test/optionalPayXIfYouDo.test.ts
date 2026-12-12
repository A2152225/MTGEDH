import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { buildEffectProgramFromOracleIR } from '../src/effectProgram';

function programFor(text: string, name: string) {
  const steps = parseOracleTextToIR(text, name).abilities.flatMap((ability: any) => ability.steps);
  const program = buildEffectProgramFromOracleIR({
    id: 'pay-x',
    controllerId: 'p1' as any,
    sourceId: 'src',
    sourceName: name,
    abilityIndex: 0,
    steps: steps as any,
  } as any);
  return { steps, program };
}

describe('you may pay {X}. If you do', () => {
  it('asks for X instead of a yes/no, then pays that X', () => {
    const { steps, program } = programFor(
      'When you cycle this card, you may pay {X}. If you do, create X 1/1 white Soldier creature tokens.',
      'Decree of Justice',
    );
    const pay = steps.find((step: any) => step.kind === 'pay_mana') as any;
    expect(pay).toMatchObject({ mana: '{X}', optional: true });
    const xChoice: any = program.steps.find((step: any) => step.choiceRequest?.type === 'x_value_selection');
    expect(xChoice).toBeTruthy();
    expect(xChoice.choiceRequest.payload.costPerX).toBe('{1}');
    expect(xChoice.choiceRequest.payload.minX).toBe(0);
    expect(xChoice.choiceRequest.payload.maxFromReferenceAmount).toBeUndefined();
    const payCommand: any = program.steps.find(
      (step: any) => step.kind === 'command' && step.command?.step?.kind === 'pay_mana',
    );
    expect(payCommand.guard).toMatchObject({ bindingKey: xChoice.bindingKey, cancelledEquals: false });
    expect(program.steps.some((step: any) => step.id?.endsWith(':may-choice') && /pay \{x\}/i.test(String(step.raw || '')))).toBe(false);
  });
});
