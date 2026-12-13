/**
 * rules-engine/src/oracleIRExecutorUnlessActionCost.ts
 *
 * Generic "sacrifice it unless you <action cost>" support (Karoo / Lair bounce lands, Balduvian Horde,
 * Hecatomb, Glint Hawk, Command Bridge, Wormfang Drake, Harvest Wurm, ...). The parser lowers these to a
 * conditional {kind:'if', raw:'not (you <cost>)'} wrapping a single self-sacrifice step.
 *
 * - parseUnlessActionCost: return / sacrifice / discard / tap / exile costs with count, card filter,
 *   untapped / random / "total power N or greater" modifiers and the zone the cost is paid from.
 * - listUnlessActionCostCandidates: the objects the controller could pay with (never the source itself).
 * - evaluateUnlessActionCostInner: undefined = not an action cost; false = cost can't be paid (sacrifice);
 *   true/false from a recorded answer; null = the controller must choose (server prompt).
 * - evaluateUnlessStateClause: "an opponent was dealt damage this turn" read from state.
 *
 * Public entry symbols: parseUnlessActionCost, listUnlessActionCostCandidates, isUnlessActionCostPayable,
 * isSelfSacrificeNestedSteps, evaluateUnlessActionCostInner, buildUnlessActionCostChoiceMetadata,
 * evaluateUnlessStateClause, unlessActionCostCardMatches, describeUnlessActionCost.
 */

export type UnlessActionCostVerb = 'return' | 'sacrifice' | 'discard' | 'tap' | 'exile';
export type UnlessActionCostZone = 'battlefield' | 'hand' | 'graveyard';

export interface UnlessActionCost {
  readonly verb: UnlessActionCostVerb;
  readonly count: number;
  readonly zone: UnlessActionCostZone;
  readonly filter: string;
  readonly untapped: boolean;
  readonly random: boolean;
  readonly totalPowerAtLeast?: number;
  /** A "return a <permanent>" cost without "you control" may use any player's permanent. */
  readonly anyController?: boolean;
  readonly raw: string;
}

export interface UnlessActionCostCandidate {
  readonly id: string;
  readonly name: string;
  readonly manaValue: number;
  readonly power: number;
}

const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const UNSUPPORTED_FILTER_RE = /\b(?:target|named|with|without|counter|counters|each|that|those|attacking|blocking|tapped|face-down|token|nontoken|chosen|power|toughness|mana)\b/;
const FILTER_STOP_WORDS = new Set(['card', 'cards', 'permanent', 'permanents']);

function normalize(raw: string): string {
  return String(raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

function singular(word: string): string {
  if (word === 'plains') return word;
  if (/(?:ss|us)$/.test(word)) return word;
  if (word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.endsWith('es') && /(?:ch|sh|x)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s')) return word.slice(0, -1);
  return word;
}

function splitCount(body: string): { count: number; rest: string } | null {
  if (/^another /.test(body)) return { count: 1, rest: body };
  const m = body.match(/^(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (.+)$/);
  if (!m) return null;
  const count = COUNT_WORDS[m[1]] ?? Number(m[1]);
  if (!Number.isFinite(count) || count <= 0) return null;
  return { count, rest: m[2] };
}

function cleanFilter(rest: string): { filter: string; untapped: boolean } | null {
  let filter = rest
    .replace(/ other than (?:this|it|that|~)(?: [a-z]+)?$/, '')
    .replace(/ you control$/, '')
    .replace(/^another /, '')
    .replace(/^other /, '')
    .trim();
  let untapped = false;
  if (/^untapped /.test(filter)) {
    untapped = true;
    filter = filter.replace(/^untapped /, '');
  }
  filter = filter.replace(/ you control$/, '').trim();
  if (!filter || UNSUPPORTED_FILTER_RE.test(filter)) return null;
  if (!/^[a-z' -]+$/.test(filter)) return null;
  return { filter, untapped };
}

/** Parse the inner clause of "not (you <cost>)"; null when it is not a supported action cost. */
export function parseUnlessActionCost(innerRaw: string): UnlessActionCost | null {
  const inner = normalize(innerRaw).replace(/\.$/, '');
  const m = inner.match(/^you (return|sacrifice|discard|tap|exile) (.+)$/);
  if (!m) return null;
  const verb = m[1] as UnlessActionCostVerb;
  let body = m[2];

  if (verb === 'sacrifice') {
    const power = body.match(/^any number of creatures with total power (\d+) or greater$/);
    if (power) {
      return { verb, count: 1, zone: 'battlefield', filter: 'creature', untapped: false, random: false, totalPowerAtLeast: Number(power[1]), raw: inner };
    }
  }

  let zone: UnlessActionCostZone = verb === 'discard' ? 'hand' : 'battlefield';
  let random = false;
  if (verb === 'return') {
    const dest = body.match(/^(.+?) to (?:its|their) owners?'s? hands?$|^(.+?) to your hand$/);
    if (!dest) return null;
    body = String(dest[1] || dest[2] || '').trim();
    if (/ from your graveyard$/.test(body)) {
      zone = 'graveyard';
      body = body.replace(/ from your graveyard$/, '');
    }
  } else if (verb === 'exile') {
    if (/ from your graveyard$/.test(body)) {
      zone = 'graveyard';
      body = body.replace(/ from your graveyard$/, '');
    }
  } else if (verb === 'discard') {
    if (/ at random$/.test(body)) {
      random = true;
      body = body.replace(/ at random$/, '');
    }
    if (/hand\b/.test(body)) return null;
  }

  const counted = splitCount(body);
  if (!counted) return null;
  const cleaned = cleanFilter(counted.rest);
  if (!cleaned) return null;
  if (verb === 'tap' && !cleaned.untapped) return null;
  const anyController = verb === 'return' && zone === 'battlefield' && !/\byou control\b/.test(counted.rest);
  return { verb, count: counted.count, zone, filter: cleaned.filter, untapped: cleaned.untapped, random, ...(anyController ? { anyController } : {}), raw: inner };
}

function typeLineOf(obj: any): string {
  const card = obj?.card || obj;
  return normalize(String(card?.type_line || card?.typeLine || obj?.type_line || ''));
}

function wordMatches(typeLine: string, word: string): boolean {
  if (!word || FILTER_STOP_WORDS.has(word)) return true;
  const neg = word.match(/^non-?(.+)$/);
  if (neg) return !wordMatches(typeLine, singular(neg[1]));
  if (word === 'basic') return /\bbasic\b/.test(typeLine);
  const s = singular(word);
  return new RegExp('\\b' + s.replace(/[^a-z]/g, '') + 's?\\b').test(typeLine);
}

/** Card/permanent filter like "basic land", "non-lair land", "artifact or land", "noncreature card". */
export function unlessActionCostCardMatches(obj: any, filter: string): boolean {
  const typeLine = typeLineOf(obj);
  return normalize(filter).split(/ or |, or |, /).some((alternative) =>
    alternative.split(' ').filter(Boolean).every((word) => wordMatches(typeLine, word)));
}

function numberOf(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toCandidate(obj: any): UnlessActionCostCandidate {
  const card = obj?.card || obj;
  return {
    id: String(obj?.id || card?.id || ''),
    name: String(card?.name || obj?.name || 'Card'),
    manaValue: numberOf(card?.cmc ?? card?.mana_value ?? card?.manaValue),
    power: numberOf(obj?.effectivePower ?? obj?.basePower ?? card?.power),
  };
}

/** Objects the controller could use to pay the cost (sorted cheapest first; never the source). */
export function listUnlessActionCostCandidates(
  state: any,
  controllerId: string,
  cost: UnlessActionCost,
  sourceId?: string,
): UnlessActionCostCandidate[] {
  const pid = String(controllerId || '').trim();
  const src = String(sourceId || '').trim();
  let pool: any[] = [];
  if (cost.zone === 'battlefield') {
    pool = ((state?.battlefield || []) as any[]).filter((perm) =>
      perm && (cost.anyController || String(perm.controller || '') === pid) && String(perm.id || '') !== src
      && (!cost.untapped || !perm.tapped));
  } else {
    const zones = state?.zones?.[pid] || {};
    pool = ((cost.zone === 'hand' ? zones.hand : zones.graveyard) || []) as any[];
    pool = pool.filter((card) => card && typeof card === 'object' && String(card.id || '') !== src);
  }
  return pool
    .filter((obj) => unlessActionCostCardMatches(obj, cost.filter))
    .map(toCandidate)
    .filter((c) => c.id)
    .sort((a, b) => a.manaValue - b.manaValue || a.power - b.power);
}

export function isUnlessActionCostPayable(candidates: readonly UnlessActionCostCandidate[], cost: UnlessActionCost): boolean {
  if (typeof cost.totalPowerAtLeast === 'number') {
    return candidates.reduce((sum, c) => sum + Math.max(0, c.power), 0) >= cost.totalPowerAtLeast;
  }
  return candidates.length >= cost.count;
}

/** True when the nested steps are a single "sacrifice it / this <type> / ~" step. */
export function isSelfSacrificeNestedSteps(steps: readonly any[] | undefined): boolean {
  if (!Array.isArray(steps) || steps.length !== 1) return false;
  const step = steps[0];
  if (step?.kind !== 'sacrifice') return false;
  if (step?.who && step.who.kind !== 'you') return false;
  const text = normalize(String(step?.what?.text || step?.what?.raw || ''));
  return /^(?:it|~|this(?: [a-z]+)?)$/.test(text);
}

/** A conditional folded from "you may <action cost>. If you don't, <effect>" (any decline effect). */
export function isOptionalCostFoldStep(step: any): boolean {
  return step?.kind === 'conditional' && /^you may [^.]+\. if you (?:don't|do not)\b/.test(normalize(String(step?.raw || '')));
}

function sourceIdOf(ctx: any): string {
  return String(ctx?.sourceId || ctx?.selectorContext?.sourceId || '').trim();
}

/** "an opponent was dealt damage this turn" from damageTakenThisTurnByPlayer; undefined for other clauses. */
export function evaluateUnlessStateClause(inner: string, state: any, controllerId: string): boolean | undefined {
  if (normalize(inner) !== 'an opponent was dealt damage this turn') return undefined;
  const byPlayer = state?.damageTakenThisTurnByPlayer || {};
  const pid = String(controllerId || '').trim();
  const players = ((state?.players || []) as any[]).map((p) => String(p?.id || '')).filter(Boolean);
  const opponents = players.length > 0 ? players.filter((id) => id !== pid) : Object.keys(byPlayer).filter((id) => id !== pid);
  return opponents.some((id) => numberOf(byPlayer[id]) > 0);
}

/**
 * Evaluate the inner clause of a self-sacrifice "unless" conditional.
 * undefined: not handled here; true: cost paid (keep); false: not paid / unpayable (sacrifice); null: needs a choice.
 */
export function evaluateUnlessActionCostInner(
  inner: string,
  params: { ctx: any; nextState: any; controllerId: string; pendingSteps?: readonly any[]; step?: any },
): boolean | null | undefined {
  if (!isSelfSacrificeNestedSteps(params.pendingSteps) && !isOptionalCostFoldStep(params.step)) return undefined;
  const stateClause = evaluateUnlessStateClause(inner, params.nextState, params.controllerId);
  if (stateClause !== undefined) return stateClause;
  const cost = parseUnlessActionCost(inner);
  if (!cost) return undefined;
  const answer = params.ctx?.selectorContext?.unlessActionCostPaid ?? params.ctx?.unlessActionCostPaid;
  if (typeof answer === 'boolean') return answer;
  const candidates = listUnlessActionCostCandidates(params.nextState, params.controllerId, cost, sourceIdOf(params.ctx));
  if (!isUnlessActionCostPayable(candidates, cost)) return false;
  return null;
}

/** Metadata for the player_choice gap the executor records when the cost is payable. */
export function buildUnlessActionCostChoiceMetadata(
  step: any,
  state: any,
  controllerId: string,
  ctx: any,
): Record<string, string | number | boolean | readonly string[]> | null {
  const selfSacrifice = step?.kind === 'conditional' && isSelfSacrificeNestedSteps(step.steps);
  if (!selfSacrifice && !isOptionalCostFoldStep(step)) return null;
  const m = normalize(String(step?.condition?.raw || '')).match(/^not \((.+)\)$/);
  if (!m) return null;
  const cost = parseUnlessActionCost(m[1]);
  if (!cost) return null;
  const sourceId = sourceIdOf(ctx);
  const candidates = listUnlessActionCostCandidates(state, controllerId, cost, sourceId);
  if (!isUnlessActionCostPayable(candidates, cost)) return null;
  return {
    unlessActionCostJson: JSON.stringify(cost),
    unlessActionCostConditionRaw: String(step.condition.raw || ''),
    unlessActionCostCandidateIds: candidates.map((c) => c.id),
    ...(sourceId ? { unlessActionCostSourceId: sourceId } : {}),
    ...(selfSacrifice ? {} : { unlessActionCostDeclineStepsJson: JSON.stringify(step.steps), unlessActionCostDeclineRaw: String(step.raw || '').replace(/^.*?\bif you (?:don't|do not),?\s*/i, '') }),
  };
}

/** Short player-facing description, e.g. "return an untapped plains you control to its owner's hand". */
export function describeUnlessActionCost(cost: UnlessActionCost): string {
  return cost.raw.replace(/^you /, '');
}
