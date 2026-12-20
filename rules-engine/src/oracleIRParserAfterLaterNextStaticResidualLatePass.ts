/**
 * Origin parent: rules-engine/src/oracleIRParserAfterLaterNextResidualLatePass.ts
 * Cluster: leftover after-later-next static/replacement residual dumps rewritten
 *   onto real grant_static_ability targets.
 * Public: rewriteAfterLaterNextStaticResidualAbilities
 * Leaf must not import oracleIR.ts or oracleIRParserParseOracleTextToIRLatePasses.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalizeClause(raw: unknown): string {
  return String(raw || '')
    .replace(/\u2019/g, "'")
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[.]+$/g, '')
    .trim();
}

function stepRaw(step: OracleEffectStep | undefined): string {
  return normalizeClause((step as { raw?: unknown } | undefined)?.raw);
}

function residualTargetOf(step: OracleEffectStep): string {
  if (step.kind === 'unknown') return 'unknown';
  if (step.kind !== 'grant_static_ability') return '';
  const target = String((step as { target?: { text?: unknown; raw?: unknown } }).target?.text
    || (step as { target?: { text?: unknown; raw?: unknown } }).target?.raw
    || '');
  return /residual/i.test(target) ? target : '';
}

function isResidualDump(step: OracleEffectStep): boolean {
  return Boolean(residualTargetOf(step));
}

function sequenceOf(step: OracleEffectStep): { sequence?: 'then' } {
  return (step as { sequence?: 'then' }).sequence ? { sequence: 'then' } : {};
}

function staticGrant(
  step: OracleEffectStep,
  target: string,
  raw: string,
): OracleEffectStep {
  return {
    kind: 'grant_static_ability',
    target: { kind: 'raw', text: target },
    effectText: [raw],
    duration: /this turn/i.test(raw) ? 'this_turn' : 'static',
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

const STATIC_REWRITES: Array<[RegExp, string]> = [
  [/^each creature you control with a \+1\/\+1 counter on it can block an additional creature each combat$/i, 'each creature you control with a +1/+1 counter on it'],
  [/^each creature you control with toughness greater than its power stations permanents using its toughness rather than its power$/i, 'each creature you control with toughness greater than its power'],
  [/^each creature without mana value of the chosen quality enters tapped$/i, 'each creature without mana value of the chosen quality'],
  [/^each opponent can't venture into the dungeon more than once each turn$/i, 'each opponent'],
  [/^each opponent must attack you or a planeswalker you control with at least one creature each combat if able$/i, 'each opponent'],
  [/^each power-up ability of permanents you control can be activated an additional time$/i, 'permanents you control'],
  [/^each land card in your hand has$/i, 'each land card in your hand'],
  [/^for each kind of counter on this permanent, each other dinosaur you control enters with a counter of that kind on it$/i, 'each other Dinosaur you control'],
  [/^for each \{g\/p\} paid with life, this planeswalker enters with two fewer loyalty counters$/i, 'this planeswalker'],
  [/^it escapes with twelve \+1\/\+1 counters on it instead$/i, 'this creature'],
  [/^it gains "you can't lose the game and your opponents can't win the game\." activate only as a sorcery$/i, 'that Angel'],
  [/^it has enchant land and "enchanted land has '\{t\}: add one mana of any color\.'/i, 'that Aura token'],
  [/^it gains this card's other abilities$/i, 'that creature'],
  [/^it can't phase in for as long as you control this saga$/i, 'that permanent'],
  [/^it gains "this creature can't be blocked" until end of turn unless defending player sacrifices a creature of their choice$/i, 'this creature'],
  [/^if a land is tapped for mana, it produces \{b\} instead of any other type and amount$/i, 'lands'],
  [/^if a land is tapped for two or more mana, it produces \{c\} instead of any other type and amount$/i, 'lands'],
  [/^if a basic land you control is tapped for mana, it produces mana of a color of your choice instead of any other type$/i, 'basic lands you control'],
  [/^if tapped for mana, plains produce \{r\}, swamps produce \{g\}, mountains produce \{w\}, and forests produce \{b\} instead of any other type$/i, 'basic lands'],
  [/^if target plains is tapped for mana, it produces colorless mana instead of white mana$/i, 'target Plains'],
  [/^if a source you control would deal damage this turn, it deals double that damage instead$/i, 'sources you control'],
  [/^if a source you control would deal damage this turn to an opponent or a permanent an opponent controls, it deals triple that damage instead$/i, 'sources you control'],
  [/^if a creature you control that entered this turn would deal damage, it deals twice that much damage instead$/i, 'creatures you control that entered this turn'],
  [/^if a creature would deal combat damage to you and\/or one or more creatures you control, prevent x of that damage, where x is the number of age counters on this enchantment$/i, 'this enchantment'],
  [/^if a source would deal damage to equipped creature, prevent x of that damage, where x is the number of creatures you control$/i, 'equipped creature'],
  [/^if a spell or ability that targets that creature would cause a source to deal damage to that creature this turn, prevent that damage$/i, 'that creature'],
  [/^if you would get one or more poison counters, instead you get one poison counter and you can't get additional poison counters this turn$/i, 'you'],
  [/^if there are exactly two permanents named brothers yamazaki on the battlefield, the "legend rule" doesn't apply to them$/i, 'permanents named Brothers Yamazaki'],
  [/^if this card is in a graveyard, effects from spells named (?:flame burst|muscle burst) count it as a card named (?:flame burst|muscle burst)$/i, 'this card'],
  [/^if it doesn't have this permanent, it gains this permanent$/i, 'that creature'],
  [/^if an opponent would face a villainous choice, they face that choice an additional time$/i, 'each opponent'],
  [/^if a creature you control attacks, this creature also attacks if able$/i, 'this creature'],
  [/^if this creature attacks, all creatures you control attack if able$/i, 'creatures you control'],
  [/^if a creature an opponent controls attacks, all creatures that opponent controls attack if able$/i, 'creatures that opponent controls'],
  [/^if a creature with a magnet counter on it attacks, all creatures with magnet counters on them attack if able$/i, 'creatures with magnet counters'],
  [/^if this permanent's power is negative, he assigns combat damage as though his power were positive$/i, 'this creature'],
  [/^if this spell's additional cost was paid, this effect doesn't affect combat damage that would be dealt by red creatures$/i, 'this effect'],
  [/^if this spell's additional cost was paid, you control that player during their next turn instead$/i, 'target opponent'],
  [/^if that mana is spent on an instant or sorcery spell, that spell can't be countered$/i, 'that mana'],
  [/^if this spell's sneak cost was paid, they enter tapped and attacking$/i, 'those tokens'],
  [/^artifacts and creatures entering the battlefield don't cause abilities to trigger$/i, 'artifacts and creatures'],
  [/^creature spells you control and creature cards you own in any zone other than the battlefield or the stack get \+3\/\+3$/i, 'creature spells you control'],
  [/^this effect doesn't remove this aura$/i, 'this Aura'],
  [/^changing targets this way doesn't trigger abilities of permanents named psychic battle$/i, 'permanents named Psychic Battle'],
  [/^activate each power-up ability only once$/i, 'this permanent'],
];

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  for (const [pattern, target] of STATIC_REWRITES) {
    if (pattern.test(raw)) return [staticGrant(step, target, stepRaw(step))];
  }
  return null;
}

function rewriteSteps(steps: readonly OracleEffectStep[]): readonly OracleEffectStep[] {
  let changed = false;
  const out: OracleEffectStep[] = [];
  for (const step of steps) {
    let current = step;
    if (current.kind === 'conditional') {
      const inner = rewriteSteps((current as { steps?: readonly OracleEffectStep[] }).steps || []);
      const elseSteps = Array.isArray((current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)
        ? rewriteSteps((current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps || [])
        : undefined;
      if (inner !== (current as { steps?: readonly OracleEffectStep[] }).steps
        || (elseSteps && elseSteps !== (current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)) {
        current = {
          ...(current as object),
          steps: inner,
          ...(elseSteps ? { elseSteps } : {}),
        } as unknown as OracleEffectStep;
        changed = true;
      }
    }
    if (current.kind === 'choose_mode' && Array.isArray((current as { modes?: unknown }).modes)) {
      const modes = (((current as unknown as { modes: Array<{ steps?: readonly OracleEffectStep[] }> }).modes) || []).map((mode) => {
        const nextSteps = rewriteSteps(mode.steps || []);
        return nextSteps === mode.steps ? mode : { ...mode, steps: nextSteps };
      });
      if (modes.some((mode, index) => mode !== (((current as unknown as { modes: unknown[] }).modes) || [])[index])) {
        current = { ...(current as object), modes } as unknown as OracleEffectStep;
        changed = true;
      }
    }
    if (isResidualDump(current) || current.kind === 'unknown') {
      const rewritten = rewriteDumpRaw(current, stepRaw(current));
      if (rewritten) {
        out.push(...rewritten);
        changed = true;
        continue;
      }
    }
    out.push(current);
  }
  return changed ? out : steps;
}

export function rewriteAfterLaterNextStaticResidualAbilities<T extends {
  readonly steps?: readonly OracleEffectStep[];
}>(
  abilities: readonly T[],
): T[] {
  let changed = false;
  const rewritten = abilities.map((ability) => {
    const steps = rewriteSteps(ability.steps || []);
    if (steps.length === (ability.steps || []).length
      && steps.every((step, index) => step === (ability.steps || [])[index])) {
      return ability;
    }
    changed = true;
    return { ...ability, steps: [...steps] };
  });
  return changed ? rewritten : [...abilities];
}
