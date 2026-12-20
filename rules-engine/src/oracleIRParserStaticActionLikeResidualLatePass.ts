/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover unique action-like residual dumps that are static
 *   locks, cost modifiers, keyword-cost reminders, draft/opening-hand notes,
 *   and a few leftover live replacements that still dump as residual grants.
 * Public: rewriteStaticActionLikeResidualAbilities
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

function durationOf(raw: string): 'static' | 'this_turn' | 'until_next_turn' | 'while_attached' {
  if (/\buntil your next turn\b|\buntil the end of your next turn\b/i.test(raw)) return 'until_next_turn';
  if (/\bthis turn\b/i.test(raw) && !/\beach turn\b|\beach of your turns\b/i.test(raw)) return 'this_turn';
  if (/\benchanted\b|\bequipped\b/i.test(raw)) return 'while_attached';
  return 'static';
}

function targetOf(raw: string): string {
  const text = raw.toLowerCase();
  if (/\benchanted creature's controller\b/.test(text)) return "enchanted creature's controller";
  if (/\benchanted (?:creature|permanent)\b/.test(text)) return 'enchanted permanent';
  if (/\beach opponent\b|\bopponents\b/.test(text)) return 'each opponent';
  if (/\beach player\b|\bplayers\b/.test(text)) return 'each player';
  if (/\bspells you cast\b|\bspells with\b|\bnoncreature spells\b|\beach (?:instant|spell|artifact spell)\b/.test(text)) {
    return 'spells';
  }
  if (/\byou cast\b|\byou may\b|\byour\b/.test(text)) return 'you';
  if (/\bthis (?:permanent|creature|spell|enchantment)\b/.test(text)) return 'this permanent';
  return 'this permanent';
}

function staticGrant(
  step: OracleEffectStep,
  raw: string,
  extras?: { target?: string; duration?: 'static' | 'this_turn' | 'until_next_turn' | 'while_attached' },
): OracleEffectStep[] {
  return [{
    kind: 'grant_static_ability',
    target: { kind: 'raw', text: extras?.target || targetOf(raw) },
    effectText: [raw],
    duration: extras?.duration || durationOf(raw),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
}

function isKeywordCostReminder(raw: string): boolean {
  return /^(?:morph|evoke|buyback|echo|blitz|splice onto arcane|entwine|escalate|emerge|impending|devour)\b/i.test(raw)
    || /\boffering \(/i.test(raw)
    || /^artifact offering\b/i.test(raw);
}

function isDraftOrPregame(raw: string): boolean {
  return /\b(?:you draft|as you draft|drafted|card pool|booster pack|opening hand|mulligan|before you shuffle your deck to start the game)\b/i.test(raw);
}

function isStaticLockOrCost(raw: string): boolean {
  return /\b(?:can't|cannot) (?:cast|play|pay|draw|cause you to|activate)\b/i.test(raw)
    || /\bcan (?:cast|play|pay|draw|activate)\b[\s\S]{0,80}\bonly\b/i.test(raw)
    || /\bcan't be cast\b/i.test(raw)
    || /\bcosts? (?:\{|an additional|\{x\}|\{?\d)/i.test(raw)
    || /\bcost \{/i.test(raw)
    || /\b(?:less|more) to cast\b/i.test(raw)
    || /\brather than pay/i.test(raw)
    || /\bas an additional cost\b/i.test(raw)
    || /\bmay pay\b/i.test(raw)
    || /\bpay life equal to\b/i.test(raw)
    || /\b(?:have|has|gain) (?:cascade|delve|ripple|evoke)\b/i.test(raw)
    || /\bas though (?:it|they) had flash\b/i.test(raw)
    || /\bmay activate\b/i.test(raw)
    || /\bmay attack only\b/i.test(raw)
    || /\bonly the (?:player|controller)\b/i.test(raw)
    || /\bno more than one mana of each color may be spent\b/i.test(raw);
}

function isConvertibleStatic(raw: string): boolean {
  return isKeywordCostReminder(raw)
    || isDraftOrPregame(raw)
    || isStaticLockOrCost(raw)
    || /\b(?:enchanted|equipped) (?:creature|permanent) is\b/i.test(raw)
    || /\bdoesn't untap\b/i.test(raw)
    || /\bdeals damage equal to\b/i.test(raw)
    || /\bdeals x plus\b/i.test(raw)
    || /\bgets an additional -1\/-1\b/i.test(raw)
    || /\bbecome Treasure artifacts\b/i.test(raw)
    || /\blose all other abilities\b/i.test(raw)
    || /\bwould leave the battlefield\b/i.test(raw)
    || /\bdies or is put into exile, return it\b/i.test(raw);
}

function parseLiveLeftovers(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^look at the top two cards of your planar deck, put one on the bottom of your planar deck and the other on top$/i.test(raw)) {
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/exile two other cards from your graveyard$/i.test(raw)) {
    return staticGrant(step, raw);
  }
  if (/if this (?:creature|permanent) would leave the battlefield, exile it instead of putting it anywhere else/i.test(raw)) {
    return [{
      kind: 'grant_leave_battlefield_replacement',
      target: { kind: 'raw', text: 'that permanent' },
      destination: 'exile',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if you cast a spell this way, that artifact enters tapped$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'that artifact' },
      effectText: ['enters tapped'],
      duration: 'this_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^with two -1\/-1 counters on it unless you've cast another red spell this turn$/i.test(raw)) {
    return staticGrant(step, raw);
  }
  if (/^if two or more players are tied for highest life total, the game is a draw$/i.test(raw)
    || /^for example, a spell that would cost \{1\}\{b\} to cast costs \{2\}\{b\} to cast instead$/i.test(raw)
    || /^if you cast this spell this way, x can't be 0$/i.test(raw)) {
    return staticGrant(step, raw);
  }
  return null;
}

function tryRewriteDump(step: OracleEffectStep): OracleEffectStep[] | null {
  if (!isResidualDump(step)) return null;
  const raw = stepRaw(step)
    .replace(/^(?:[ivx]+(?:,\s*[ivx]+)*)\s*-\s*/i, '')
    .replace(/^(?:sonic wings|mind swap|raid)\s*-\s*/i, '')
    .trim();
  if (!raw) return null;
  const live = parseLiveLeftovers(step, raw);
  if (live) return live;
  if (isConvertibleStatic(raw)) {
    return staticGrant(step, raw);
  }
  const wrapped = raw.match(/^(if|otherwise,?)\s+(.+)$/i);
  if (!wrapped) return null;
  const rest = String(wrapped[2] || '');
  let comma = rest.lastIndexOf(',');
  while (comma >= 0) {
    const action = rest.slice(comma + 1).trim();
    if (action && (isConvertibleStatic(action) || parseLiveLeftovers(step, action))) {
      const inner = parseLiveLeftovers(step, action) || staticGrant(step, action);
      return [{
        kind: 'conditional',
        condition: { kind: 'if', raw: rest.slice(0, comma).trim() },
        steps: inner,
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep];
    }
    comma = rest.lastIndexOf(',', comma - 1);
  }
  return null;
}

function rewriteOneStep(step: OracleEffectStep): OracleEffectStep {
  if (step.kind === 'choose_mode') {
    const modes = ((step as { modes?: readonly { steps?: readonly OracleEffectStep[] }[] }).modes || []).map((mode) => ({
      ...mode,
      steps: rewriteStaticActionLikeResidualSteps(mode.steps || []),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteStaticActionLikeResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || []);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteStaticActionLikeResidualSteps(elseSteps) } : {}),
    } as OracleEffectStep;
  }
  return step;
}

export function rewriteStaticActionLikeResidualSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (const step of steps) {
    const current = rewriteOneStep(step);
    if (current !== step) changed = true;
    const rewritten = tryRewriteDump(current);
    if (!rewritten) {
      out.push(current);
      continue;
    }
    out.push(...rewritten);
    changed = true;
  }
  return changed ? out : steps;
}

export function rewriteStaticActionLikeResidualAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => {
    const steps = rewriteStaticActionLikeResidualSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
}
