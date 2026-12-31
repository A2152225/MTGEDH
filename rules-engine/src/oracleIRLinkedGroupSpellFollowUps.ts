import type { OracleEffectStep } from './oracleIR';

type S = any;
const text = (s: S): string => String(s?.raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
const selector = (s: S): string => s?.kind === 'raw' ? String(s.text || '').replace(/\u2019/g, "'").trim() : '';

export const VOTED_COUNTERS = /^for each (creature|permanent|artifact|enchantment|land) with one or more votes,\s*put that many ([+-]?[a-z0-9/+-]+(?: [a-z]+)?) counters on it\.?$/i;

/** Connect follow-up instructions to the group or target named immediately before them. */
export function prepareLinkedGroupSpellFollowUps(steps: readonly OracleEffectStep[], state?: any): OracleEffectStep[] {
  const input = steps as readonly S[];
  const out: S[] = [];
  let changed = false;
  for (let i = 0; i < input.length; i++) {
    let step = input[i];
    const next = input[i + 1];
    const raw = text(step);
    const nextRaw = text(next).replace(/^then\s+/i, '');

    const block = raw.match(/^(up to one (?:other|another) target creature|another target creature) blocks (it|that creature) this (?:turn|combat) if able\.?$/i);
    if (block && ['grant_static_ability', 'unknown', 'grant_temporary_ability'].includes(step?.kind)) {
      step = {
        kind: 'force_block',
        blocker: { kind: 'raw', text: block[1] },
        attacker: { kind: 'raw', text: block[2] },
        duration: 'end_of_turn',
        raw: step.raw,
        ...(step.sequence ? { sequence: step.sequence } : {}),
      };
      changed = true;
    }

    if (step?.kind === 'tap_or_untap' && next?.kind === 'goad'
        && /^(?:them|those creatures|those permanents)$/i.test(selector(next.target))
        && /^(?:all|each|every)\s+(?:(?:attacking|blocking|tapped|untapped)\s+)?creatures?(?:\s+(?:you control|your opponents control|you don't control))?$/i.test(selector(step.target))) {
      const group = selector(step.target);
      // A group defined by being tapped or untapped changes membership after the first instruction.
      if (!/\b(?:tapped|untapped)\b/i.test(group)) {
        out.push(step, { ...next, linkedTapGroup: group });
        changed = true;
        i++;
        continue;
      }
    }

    if (step?.kind === 'add_counter' && VOTED_COUNTERS.test(raw)
        && (input.slice(0, i).some(s => s?.kind === 'vote') || (state?.votesReceivedByPermanent && state?.lastVoteMeta?.ballot === 'permanents'))) {
      const tap = next?.kind === 'tap_or_untap' && next.mode === 'tap' && /^tap it\.?$/i.test(nextRaw);
      out.push({
        ...step,
        votedCounterDistribution: true,
        ...(tap ? { votedTapFollowUp: next } : {}),
      });
      changed = true;
      if (tap) i++;
      continue;
    }

    const flip = raw.match(/^for each (blocking|attacking|attacking or blocking) creature,\s*flip a coin\.?$/i);
    if (step?.kind === 'flip_coin' && flip && next?.kind === 'conditional' && !next.elseSteps
        && Array.isArray(next.steps) && next.steps.length === 1) {
      const condition = String(next.condition?.raw || '').trim().toLowerCase();
      const inner = next.steps[0];
      const prevent = text(inner).match(/^prevent all (combat )?damage that would be dealt by (?:that creature|it) this turn\.?$/i);
      if ((condition === 'you win the flip' || condition === 'you lose the flip')
          && inner?.kind === 'prevent_damage' && prevent) {
        out.push({
          ...step,
          linkedPerCreaturePrevention: {
            group: flip[1].toLowerCase(),
            condition: condition === 'you win the flip' ? 'win' : 'lose',
            combatOnly: Boolean(prevent[1]),
          },
        });
        changed = true;
        i++;
        continue;
      }
    }
    out.push(step);
  }
  return changed ? out as OracleEffectStep[] : steps as OracleEffectStep[];
}
