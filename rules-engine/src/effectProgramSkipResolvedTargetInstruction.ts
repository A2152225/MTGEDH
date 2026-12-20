import type { BuildEffectProgramFromOracleIRInput } from './effectProgram-handlers/effectProgramTypes.js';
import type { OracleEffectStep } from './oracleIR.js';

const CAST_TIME_TARGET_CHOICE_KINDS = new Set([
  'choose_target_creature',
  'choose_target_permanent',
  'choose_targets',
]);

/**
 * "Choose [up to] N target …" is a targeting instruction carried out when the
 * spell or ability is put on the stack (CR 601.2c / 601.2d). Effect Program
 * must not re-offer it as a resolution may / choice — including "up to N"
 * when zero or more targets were already bound (Hunted).
 *
 * A required target ("choose target creature") with nothing bound means this
 * caller never ran cast-time targeting, so the program still asks for it
 * (otherwise "that creature" would silently resolve to nothing).
 */
export function shouldSkipResolvedTargetInstruction(
  step: OracleEffectStep | undefined,
  input?: BuildEffectProgramFromOracleIRInput,
): boolean {
  const kind = String((step as any)?.kind || '');
  if (!CAST_TIME_TARGET_CHOICE_KINDS.has(kind)) return false;
  const raw = String((step as any)?.raw || '');
  if (!/\btarget\b/i.test(raw)) return false;
  // Resolution-time "for each opponent, choose up to one target creature" is not
  // a cast-time targeting instruction (Mega Flare).
  if (/\bfor each opponent\b/i.test(raw) && /\bchoose\b/i.test(raw)) return false;
  if (/\bup to\b/i.test(raw)) return true;
  return Array.isArray(input?.chosenObjectIds) && input!.chosenObjectIds!.length > 0;
}
