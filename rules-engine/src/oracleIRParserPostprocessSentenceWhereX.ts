/**
 * "Where X is ..." defines X for its whole sentence.
 *
 * "Each opponent loses X life and you gain X life, where X is the number of creatures in your
 * party." splits into lose_life (amount X) and gain_life (amount X, whereX = party size). Only the
 * last clause carries the where-X definition, so the first X is left unknown. Copy the definition
 * onto the earlier steps of the same sentence whose amount is X and that have none of their own.
 * A following sentence that is only "X is ..." (including unpaid cleave brackets) defines those X amounts.
 * Public entry: shareSentenceWhereXDefinitions.
 */
import type { OracleIRAbility } from './oracleIR';
import { unfoldPrintedBracketWords } from './oracleIRExecutorBattlefieldTargetReferenceText';
import { parsePlayerSelector } from './oracleIRParserUtils';

function comparable(text: unknown): string {
  return String(text || '').toLowerCase().replace(/[^a-z0-9+/]+/g, ' ').trim();
}

export function sentencesOf(text: string): string[] {
  return String(text || '')
    .replace(/\([^)]*\)/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map(comparable)
    .filter(Boolean);
}

export function sentenceIndexOf(sentences: readonly string[], raw: unknown): number {
  const probe = comparable(raw);
  if (!probe) return -1;
  return sentences.findIndex((sentence) => sentence.includes(probe));
}

/** A where-X definition never ends in a duration; until end of turn belongs to the effect before the comma. */
export function stripWhereXDuration(whereX: { kind: 'where'; raw: string }): { kind: 'where'; raw: string } {
  const raw = String(whereX.raw || '').replace(/\s+until end of turn\s*$/i, '').trim();
  return raw === whereX.raw ? whereX : { ...whereX, raw };
}

function usesXWithoutDefinition(step: any): boolean {
  if (step?.whereX) return false;
  if (step?.amount?.kind === 'x') return true;
  if (Boolean(step?.powerUsesX) || Boolean(step?.toughnessUsesX)) return true;
  return false;
}

function extractTrailingWhereX(raw: unknown): { kind: 'where'; raw: string } | null {
  const text = String(raw || '').trim();
  const match = text.match(/,?\s*where\s+x\s+is\s+(.+)$/i);
  if (!match) return null;
  const whereRaw = String(match[1] || '').trim().replace(/[.;:,!?]+$/g, '').trim();
  return whereRaw ? { kind: 'where', raw: whereRaw } : null;
}

function extractWhereXFromSteps(steps: readonly any[]): { kind: 'where'; raw: string } | null {
  for (const step of steps) {
    if (step?.whereX?.kind === 'where' && String(step.whereX.raw || '').trim()) {
      return step.whereX;
    }
    const fromRaw = extractTrailingWhereX(step?.raw);
    if (fromRaw) return fromRaw;
    const effectText = Array.isArray(step?.effectText) ? step.effectText.join(' ') : String(step?.effectText || '');
    const fromEffect = extractTrailingWhereX(effectText);
    if (fromEffect) return fromEffect;
  }
  return null;
}

function leftoversRestateEarlierCompound(earlierSteps: readonly any[], leftoverSteps: readonly any[]): boolean {
  const leftoverRaw = comparable(leftoverSteps.map((step) => step?.raw).join(' '));
  const leftoverPrefix = leftoverRaw.replace(/\s*where x is .*$/, '').trim();
  if (!leftoverPrefix) return false;
  // Compare against each earlier clause, not the concatenated ability (which often starts
  // with a choose step that the leftover sentence does not repeat).
  return earlierSteps.some((step) => {
    const clause = comparable(step?.raw);
    if (!clause || /^choose /.test(clause)) return false;
    const probe = clause.slice(0, Math.min(24, clause.length));
    return probe.length >= 12 && leftoverPrefix.includes(probe);
  });
}

/**
 * A leftover ability is often the same "You draw X ... where X is ..." sentence after earlier
 * steps already captured the clauses without the definition. Attach that definition and drop the
 * leftover so the effect is not applied twice.
 */
function attachTrailingWhereXLeftoverAbilities(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  if (abilities.length < 2) return [...abilities];
  const next: OracleIRAbility[] = [];
  for (let index = 0; index < abilities.length; index += 1) {
    const ability = abilities[index]!;
    const leftover = abilities[index + 1];
    const steps = Array.isArray(ability.steps) ? ability.steps : [];
    const leftoverSteps = leftover && Array.isArray(leftover.steps) ? leftover.steps : [];
    const whereX = leftover ? extractWhereXFromSteps(leftoverSteps) : null;
    if (
      leftover &&
      whereX &&
      leftover.type === ability.type &&
      steps.some(usesXWithoutDefinition) &&
      leftoversRestateEarlierCompound(steps, leftoverSteps)
    ) {
      next.push({
        ...ability,
        steps: steps.map((step: any) => (usesXWithoutDefinition(step) ? { ...step, whereX } : step)),
      } as OracleIRAbility);
      index += 1;
      continue;
    }
    next.push(ability);
  }
  return next;
}

/**
 * "Target player draws X cards and loses X life, where X is ..." sometimes leaves only a bare
 * "draw X cards" step. Rebuild both clauses from the ability text when the lose-life half is
 * missing.
 */
function repairDrawAndLoseLifeWhereXFromAbilityText(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  return abilities.map((ability) => {
    const text = String((ability as any).effectText || (ability as any).text || '');
    const match = text.match(
      /(?:^|[.!?]\s+)((target player|target opponent|that player|that opponent|each opponent|each player|you)\s+draws?\s+x\s+cards?\s+and\s+loses?\s+x\s+life,\s*where\s+x\s+is\s+(.+?))(?:[.!?][\s\S]*|$)/i,
    );
    if (!match) return ability;
    const whoRaw = String(match[2] || '').trim();
    const whereRaw = String(match[3] || '').trim().replace(/[.;:,!?]+$/g, '').trim();
    if (!whoRaw || !whereRaw) return ability;
    const who = parsePlayerSelector(whoRaw);
    const whereX = { kind: 'where' as const, raw: whereRaw };
    const drawVerb = /^you$/i.test(whoRaw) ? 'draw' : 'draws';
    const loseVerb = /^you$/i.test(whoRaw) ? 'lose' : 'loses';
    const drawStep = {
      kind: 'draw',
      who,
      amount: { kind: 'x' as const },
      whereX,
      raw: `${whoRaw} ${drawVerb} X cards`,
    };
    const lifeStep = {
      kind: 'lose_life',
      who,
      amount: { kind: 'x' as const },
      whereX,
      raw: `${whoRaw} ${loseVerb} X life`,
    };
    const steps = Array.isArray(ability.steps) ? [...ability.steps] : [];
    const hasComplete =
      steps.some((step: any) => step?.kind === 'draw' && step?.amount?.kind === 'x' && step?.whereX) &&
      steps.some((step: any) => step?.kind === 'lose_life' && step?.amount?.kind === 'x' && step?.whereX);
    if (hasComplete) return ability;
    const drawIndex = steps.findIndex((step: any) => step?.kind === 'draw' && step?.amount?.kind === 'x');
    if (drawIndex >= 0) {
      const next = [...steps];
      const loseIndex = next.findIndex((step: any, index) => index > drawIndex && step?.kind === 'lose_life');
      if (loseIndex >= 0) {
        next[drawIndex] = { ...next[drawIndex], who, amount: { kind: 'x' }, whereX, raw: drawStep.raw };
        next[loseIndex] = { ...next[loseIndex], who, amount: { kind: 'x' }, whereX, raw: lifeStep.raw };
      } else {
        next.splice(drawIndex, 1, drawStep, lifeStep);
      }
      return { ...ability, steps: next } as OracleIRAbility;
    }
    return { ...ability, steps: [...steps, drawStep, lifeStep] } as OracleIRAbility;
  });
}

/** comparable() turns apostrophes into spaces; put them back so "this card's power" stays evaluable. */
function restoreWhereXApostrophes(whereX: { kind: 'where'; raw: string }, source: string): { kind: 'where'; raw: string } {
  const original = source.replace(/\([^)]*\)/g, ' ').replace(/[\u2018\u2019]/g, "'");
  if (!original.includes("'")) return whereX;
  const pattern = whereX.raw.split(' ').map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join("[^a-z0-9+/]+");
  const found = original.match(new RegExp('where[^a-z0-9+/]+x[^a-z0-9+/]+is[^a-z0-9+/]+(' + pattern + ')', 'i'));
  if (!found || !found[1].includes("'")) return whereX;
  const raw = found[1].toLowerCase().replace(/([a-z])'(?=[a-z])/g, '$1\u0000').replace(/[^a-z0-9+/\u0000]+/g, ' ').replace(/\u0000/g, "'").trim();
  return { ...whereX, raw };
}

function standaloneWhereXDefinition(ability: OracleIRAbility): { kind: 'where'; raw: string } | null {
  const source = String(
    (ability as { effectText?: string; text?: string }).effectText
    || (ability as { text?: string }).text
    || (Array.isArray(ability.steps) ? (ability.steps[0] as { raw?: string })?.raw : '')
    || '',
  );
  const text = unfoldPrintedBracketWords(source)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;:,!?]+$/g, '')
    .trim()
    .toLowerCase();
  const match = text.match(/^x is (.+)$/);
  if (!match) return null;
  const whereRaw = String(match[1] || '').trim();
  return whereRaw ? { kind: 'where', raw: whereRaw } : null;
}

/** "[X is the number of creatures you control.]" is the definition for the previous sentence's X. */
function attachFollowingWhereXSentence(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  if (abilities.length < 2) return [...abilities];
  const next: OracleIRAbility[] = [];
  for (let index = 0; index < abilities.length; index += 1) {
    const ability = abilities[index]!;
    const following = abilities[index + 1];
    const whereX = following ? standaloneWhereXDefinition(following) : null;
    const steps = Array.isArray(ability.steps) ? ability.steps : [];
    if (whereX && steps.some(usesXWithoutDefinition)) {
      next.push({
        ...ability,
        steps: steps.map((step: any) => (usesXWithoutDefinition(step) ? { ...step, whereX } : step)),
      } as OracleIRAbility);
      index += 1;
      continue;
    }
    next.push(ability);
  }
  return next;
}

/**
 * "Target player draws X cards, ~ deals X damage to any target, and you gain X life, where X is ..."
 * was collapsing the draw into the damage step ("X cards, this permanent deals X damage").
 */
function repairDrawDamageAndGainWhereX(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  return abilities.map((ability) => {
    const text = String((ability as { effectText?: string; text?: string }).effectText || (ability as { text?: string }).text || '');
    const match = text.match(
      /((?:target player|target opponent|each player|each opponent|you)\s+draws?\s+x\s+cards?),\s+.+?\s+deals?\s+x\s+damage\s+to\s+([^,]+),\s+and\s+you\s+gain\s+x\s+life,\s*where\s+x\s+is\s+(.+?)(?:[.!?]|$)/i,
    );
    if (!match) return ability;
    const whoRaw = String(match[1] || '').replace(/\s+draws?\s+x\s+cards?$/i, '').trim();
    const targetText = String(match[2] || '').trim().replace(/[.;:,]+$/g, '').trim();
    const whereRaw = String(match[3] || '').trim().replace(/[.;:,!?]+$/g, '').trim();
    if (!whoRaw || !targetText || !whereRaw) return ability;
    const who = parsePlayerSelector(whoRaw);
    const whereX = { kind: 'where' as const, raw: whereRaw };
    const drawVerb = /^you$/i.test(whoRaw) ? 'draw' : 'draws';
    const drawStep = {
      kind: 'draw' as const,
      who,
      amount: { kind: 'x' as const },
      whereX,
      raw: `${whoRaw} ${drawVerb} X cards`,
    };
    const damageStep = {
      kind: 'deal_damage' as const,
      amount: { kind: 'x' as const },
      whereX,
      target: { kind: 'raw' as const, text: targetText },
      raw: `this permanent deals X damage to ${targetText}`,
    };
    const lifeStep = {
      kind: 'gain_life' as const,
      who: parsePlayerSelector('you'),
      amount: { kind: 'x' as const },
      whereX,
      raw: 'you gain X life',
    };
    const steps = Array.isArray(ability.steps) ? ability.steps : [];
    const rest = steps.filter((step) => step.kind !== 'draw' && step.kind !== 'deal_damage' && step.kind !== 'gain_life');
    return { ...ability, steps: [drawStep, damageStep, lifeStep, ...rest] } as OracleIRAbility;
  });
}

export function shareSentenceWhereXDefinitions(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  const shared = attachFollowingWhereXSentence(abilities).map((ability) => {
    const steps = Array.isArray(ability.steps) ? ability.steps : [];
    if (!steps.some(usesXWithoutDefinition)) return ability;
    const source = String((ability as any).effectText || (ability as any).text || '');
    const sentences = sentencesOf(source);
    if (sentences.length === 0) return ability;
    let changed = false;
    const next = steps.map((step: any, index) => {
      if (!usesXWithoutDefinition(step)) return step;
      const sentence = sentenceIndexOf(sentences, step.raw);
      if (sentence < 0) return step;
      const definer = steps.slice(index + 1).find((later: any) =>
        later?.whereX && sentenceIndexOf(sentences, later.raw) === sentence) as any;
      if (definer) {
        changed = true;
        return { ...step, whereX: definer.whereX };
      }
      const fromSentence = extractTrailingWhereX(sentences[sentence]);
      if (fromSentence) {
        changed = true;
        return { ...step, whereX: restoreWhereXApostrophes(stripWhereXDuration(fromSentence), source) };
      }
      return step;
    });
    return changed ? ({ ...ability, steps: next } as OracleIRAbility) : ability;
  });
  return repairDrawDamageAndGainWhereX(
    repairDrawAndLoseLifeWhereXFromAbilityText(attachTrailingWhereXLeftoverAbilities(shared)),
  );
}
