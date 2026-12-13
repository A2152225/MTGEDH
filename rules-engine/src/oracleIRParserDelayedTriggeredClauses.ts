import type { OracleEffectStep } from './oracleIR';
import { normalizeOracleText } from './oracleIRParserUtils';

type DelayedTriggerTiming =
  | 'next_end_step'
  | 'your_next_end_step'
  | 'next_upkeep'
  | 'your_next_upkeep'
  | 'next_end_of_combat'
  | 'when_dealt_damage';

type WithMeta = <T extends OracleEffectStep>(step: T) => T;

const TIMING_SPECS: readonly {
  readonly timing: DelayedTriggerTiming;
  readonly leading: RegExp;
  readonly trailing: RegExp;
}[] = [
  {
    timing: 'next_end_step',
    leading: /^at\s+the\s+beginning\s+of\s+(?:the\s+)?next\s+end\s+step,\s*(.+)$/i,
    trailing: /^(.+?)\s+at\s+the\s+beginning\s+of\s+(?:the\s+)?next\s+end\s+step\s*$/i,
  },
  {
    timing: 'your_next_end_step',
    leading: /^at\s+the\s+beginning\s+of\s+your\s+next\s+end\s+step,\s*(.+)$/i,
    trailing: /^(.+?)\s+at\s+the\s+beginning\s+of\s+your\s+next\s+end\s+step\s*$/i,
  },
  // Eternal Wanderer / Cloudshift-family: "that player's next end step" is the
  // exiled card's owner's end step. Map to your_next_end_step so the server
  // flicker bridge (owners_next_end_step) schedules the return — without this
  // the clause stayed a mandatory immediate move_zone (AON skip).
  {
    timing: 'your_next_end_step',
    leading: /^at\s+the\s+beginning\s+of\s+that\s+player(?:'|')?s\s+next\s+end\s+step,\s*(.+)$/i,
    trailing: /^(.+?)\s+at\s+the\s+beginning\s+of\s+that\s+player(?:'|')?s\s+next\s+end\s+step\s*$/i,
  },
  {
    timing: 'next_upkeep',
    leading: /^at\s+the\s+beginning\s+of\s+(?:the\s+)?next\s+upkeep,\s*(.+)$/i,
    trailing: /^(.+?)\s+at\s+the\s+beginning\s+of\s+(?:the\s+)?next\s+upkeep\s*$/i,
  },
  {
    timing: 'your_next_upkeep',
    leading: /^at\s+the\s+beginning\s+of\s+your\s+next\s+upkeep,\s*(.+)$/i,
    trailing: /^(.+?)\s+at\s+the\s+beginning\s+of\s+your\s+next\s+upkeep\s*$/i,
  },
  {
    timing: 'next_end_of_combat',
    leading: /^at\s+(?:this\s+turn(?:'|\u2019)s\s+)?next\s+end\s+of\s+combat(?:\s+this\s+turn)?,\s*(.+)$/i,
    trailing: /^(.+?)\s+at\s+(?:this\s+turn(?:'|\u2019)s\s+)?next\s+end\s+of\s+combat(?:\s+this\s+turn)?\s*$/i,
  },
  {
    timing: 'next_upkeep',
    leading: /^at\s+the\s+beginning\s+of\s+(?:the\s+)?next\s+turn(?:'|')?s\s+upkeep,\s*(.+)$/i,
    trailing: /^(.+?)\s+at\s+the\s+beginning\s+of\s+(?:the\s+)?next\s+turn(?:'|')?s\s+upkeep\s*$/i,
  },
];

function normalizeEffectText(rawEffect: string): string {
  return normalizeOracleText(rawEffect).replace(/[.]+$/g, '').trim();
}

function isCompoundCreateTokenTrailingTimingClause(effect: string): boolean {
  const normalized = normalizeEffectText(effect).toLowerCase();
  if (!normalized) return false;
  if (/\bfor each\b/.test(normalized) && /\bcreate\b/.test(normalized) && /\btoken\b/.test(normalized)) {
    return true;
  }
  if (/\bfor each\b.+\bdestroyed this way\b/.test(normalized)) return true;
  return false;
}

export function tryParseDelayedTriggerClause(args: {
  clause: string;
  rawClause: string;
  withMeta: WithMeta;
}): OracleEffectStep | null {
  const { clause, rawClause, withMeta } = args;

  // Reflexive "When you do" (CR 603.12) is a delayed trigger on the same ability,
  // not a new triggered ability line. Keep it as on_event so the server can queue
  // it immediately after the antecedent (e.g. create a token).
  const whenYouDo = clause.match(/^when you do(?: so)?,?\s*(.+)$/i);
  if (whenYouDo) {
    const effect = normalizeEffectText(String(whenYouDo[1] || ''));
    if (effect) {
      return withMeta({
        kind: 'schedule_delayed_trigger',
        timing: 'on_event',
        effect,
        raw: rawClause,
      });
    }
  }

  // "When that creature leaves the battlefield this turn, X" (Kjeldoran Guard, Runesword):
  // a delayed trigger the server watches for the rest of the turn.
  const leavesThisTurn = clause.match(
    /^when (?:that|the targeted|the|this) (?:creature|artifact|permanent|enchantment) leaves the battlefield this turn,?\s*(.+)$/i,
  );
  if (leavesThisTurn) {
    const effect = normalizeEffectText(String(leavesThisTurn[1] || ''));
    if (effect) {
      return withMeta({
        kind: 'schedule_delayed_trigger',
        timing: 'on_event',
        effect,
        raw: rawClause,
      });
    }
  }

  const whenYouNextCast = clause.match(
    /^when you next cast (?:an? )?(.+?) this turn,?\s*(.+)$/i,
  );
  if (whenYouNextCast) {
    const effect = normalizeEffectText(String(whenYouNextCast[2] || ''));
    if (effect) {
      const allowNewTargets = /choose new targets/i.test(`${rawClause} ${effect}`);
      const copiesTwice = /\btwice\b/i.test(effect);
      return withMeta({
        kind: 'schedule_delayed_trigger',
        timing: 'on_event',
        effect,
        steps: [{
          kind: 'copy_spell',
          subject: 'target_spell',
          target: { kind: 'raw', text: 'that spell' },
          ...(copiesTwice ? { copies: { kind: 'number', value: 2 } } : {}),
          ...(allowNewTargets ? { allowNewTargets: true } : {}),
          raw: effect,
        }],
        raw: rawClause,
      });
    }
  }

  // Arcbond-style: "Whenever that creature is dealt damage this turn, …"
  const dealtDamageThisTurn = clause.match(
    /^whenever that creature is dealt damage(?: by (an attacking creature))? this turn,?\s*(.+)$/i,
  );
  if (dealtDamageThisTurn) {
    const effect = normalizeEffectText(String(dealtDamageThisTurn[2] || ''));
    if (effect) {
      return withMeta({
        kind: 'schedule_delayed_trigger',
        timing: 'when_dealt_damage',
        effect,
        ...(dealtDamageThisTurn[1] ? { damageSourceFilter: 'attacking_creature' as const } : {}),
        raw: rawClause,
      });
    }
  }

  for (const spec of TIMING_SPECS) {
    const leading = clause.match(spec.leading);
    if (leading) {
      const effect = normalizeEffectText(String(leading[1] || ''));
      if (!effect) return null;
      return withMeta({
        kind: 'schedule_delayed_trigger',
        timing: spec.timing,
        effect,
        raw: rawClause,
      });
    }

    const trailing = clause.match(spec.trailing);
    if (trailing) {
      const effect = normalizeEffectText(String(trailing[1] || ''));
      if (!effect) return null;
      // "Create a token that's a copy of it at the beginning of the next end step" (Ochre Jelly) delays the
      // copy itself; other trailing-timing create clauses keep their own token lowering.
      if (/^create(?:s)?\b/i.test(effect) && !/^create (?:a|one) token that(?:'s| is) a copy of (?:it|this creature|~)$/i.test(effect)) return null;
      if (isCompoundCreateTokenTrailingTimingClause(effect)) return null;
      return withMeta({
        kind: 'schedule_delayed_trigger',
        timing: spec.timing,
        effect,
        raw: rawClause,
      });
    }
  }

  return null;
}
