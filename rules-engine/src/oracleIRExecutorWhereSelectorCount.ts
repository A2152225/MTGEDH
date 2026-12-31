/**
 * Origin: am17 cluster 9 (unknown_amount). Generic fallbacks for "X is ..." amounts that the
 * specialized ModifyPtWhere evaluators leave unresolved:
 * - "the number of <permanent selector> <controller phrase>" (basic/nonbasic/legendary/multicolored/
 *   nontoken/untapped/subtype/named/other ... permanents you control, target player controls, ...)
 * - "the number of counters among <permanent selector>"
 * - "the number of opponents"
 * - "the greatest mana value among <permanent selector>"
 * - "<expr> or <expr>, whichever is greater|less" and "(a number of) cards|life equal to <expr>"
 * Public: tryEvaluateWhereSelectorCount. Returns null for any word it does not understand, so the
 * caller keeps its gap instead of guessing.
 */
import { readFilterPower } from './oracleIRFilterPowerToughness';
import type { GameState, PlayerID } from '../../shared/src';
import { normalizeCreatureTypeWord } from '../../shared/src/creatureTypes.js';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';

type Pred = (perm: any) => boolean;

const COLOR_LETTERS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const CARD_TYPES = ['artifact', 'battle', 'creature', 'enchantment', 'land', 'planeswalker'];
const NONCREATURE_SUBTYPES = new Set([
  'plains', 'island', 'swamp', 'mountain', 'forest', 'desert', 'gate', 'cave', 'sphere', 'lair', 'locus', 'mine', 'tower', 'town',
  'equipment', 'vehicle', 'food', 'treasure', 'clue', 'blood', 'gold', 'powerstone', 'map', 'incubator', 'junk', 'fortification',
  'contraption', 'attraction', 'spacecraft', 'lander', 'aura', 'shrine', 'saga', 'role', 'class', 'room', 'curse', 'cartouche',
  'rune', 'background', 'case',
]);
const PLAYER_CONTROL = /\s+(you control|they control|target player controls|target opponent controls|that player controls|your opponents control|an opponent controls|opponents control|you don't control|on the battlefield)$/;

function id(value: unknown): string {
  return String(value || '').trim();
}

function singular(word: string): string {
  if (NONCREATURE_SUBTYPES.has(word)) return word;
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
  if (/(?:ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function subtypesOf(perm: any): string[] {
  const typeLine = getExecutorTypeLineLower(perm);
  const parts = typeLine.split(/\s[\u2014\u2013-]\s/);
  return parts.length > 1 ? parts.slice(1).join(' ').split(/\s+/).filter(Boolean) : [];
}

function hasChangeling(perm: any): boolean {
  const lists = [perm?.keywords, perm?.card?.keywords];
  if (lists.some((list) => Array.isArray(list) && list.some((k: unknown) => String(k || '').toLowerCase() === 'changeling'))) return true;
  return /\bchangeling\b/i.test(String(perm?.oracle_text || perm?.card?.oracle_text || ''));
}

function colorsOf(perm: any): string[] {
  const raw = Array.isArray(perm?.colors) ? perm.colors : Array.isArray(perm?.card?.colors) ? perm.card.colors : null;
  if (raw) return [...new Set(raw.map((c: unknown) => String(c || '').trim().toUpperCase().slice(0, 1)).filter(Boolean))] as string[];
  const cost = String(perm?.card?.mana_cost || perm?.mana_cost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((letter) => cost.includes('{' + letter) || cost.includes('/' + letter));
}

function manaValueOf(perm: any): number | null {
  for (const value of [perm?.cmc, perm?.card?.cmc, perm?.manaValue, perm?.card?.manaValue, perm?.mana_value, perm?.card?.mana_value]) {
    const parsed = Number(value);
    if (value !== undefined && value !== null && Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  const cost = String(perm?.card?.mana_cost || perm?.mana_cost || '');
  if (!cost) return null;
  let total = 0;
  for (const symbol of cost.match(/\{[^}]+\}/g) || []) {
    const inner = symbol.slice(1, -1).toUpperCase();
    if (/^\d+$/.test(inner)) total += Number(inner);
    else if (inner === 'X' || inner === 'Y' || inner === 'Z') total += 0;
    else if (/^2\//.test(inner)) total += 2;
    else total += 1;
  }
  return total;
}

function counterTotal(perm: any): number {
  const counters = perm?.counters;
  if (!counters) return 0;
  if (Array.isArray(counters)) return counters.length;
  return Object.values(counters as Record<string, unknown>).reduce<number>((sum, value) => {
    const count = Number(value);
    return sum + (Number.isFinite(count) && count > 0 ? count : 0);
  }, 0);
}

function namedCounterCount(perm: any, name: string): number {
  const counters = perm?.counters;
  if (!counters || Array.isArray(counters)) return 0;
  const count = Number((counters as Record<string, unknown>)[name]);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function readPower(perm: any): number | null {
  for (const value of [perm?.effectivePower, perm?.power, perm?.card?.power]) {
    const parsed = Number(value);
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** One alternative of a descriptor ("nontoken villain", "basic land", "legendary enchantment"). */
function descriptorPredicate(words: readonly string[]): Pred | null {
  const preds: Pred[] = [];
  let sawNoun = false;
  let creatureSubtype: string | null = null;
  let otherSubtype: string | null = null;
  const colorWords: string[] = [];
  for (const word of words) {
    const base = singular(word);
    if (base === 'permanent') {
      sawNoun = true;
    } else if (CARD_TYPES.includes(base)) {
      sawNoun = true;
      preds.push((perm) => new RegExp('\\b' + base + '\\b').test(getExecutorTypeLineLower(perm)));
    } else if (base === 'token') {
      sawNoun = true;
      preds.push((perm) => Boolean(perm?.isToken));
    } else if (word === 'nontoken') {
      preds.push((perm) => !perm?.isToken);
    } else if (word === 'basic' || word === 'legendary' || word === 'snow') {
      preds.push((perm) => new RegExp('\\b' + word + '\\b').test(getExecutorTypeLineLower(perm)));
    } else if (word === 'nonbasic' || word === 'nonlegendary' || word === 'nonsnow') {
      const sup = word.slice(3);
      preds.push((perm) => !new RegExp('\\b' + sup + '\\b').test(getExecutorTypeLineLower(perm)));
    } else if (word === 'historic') {
      preds.push((perm) => /\b(?:legendary|artifact|saga)\b/.test(getExecutorTypeLineLower(perm)));
    } else if (word === 'tapped') {
      preds.push((perm) => Boolean(perm?.tapped));
    } else if (word === 'untapped') {
      preds.push((perm) => !perm?.tapped);
    } else if (word === 'multicolored') {
      preds.push((perm) => colorsOf(perm).length >= 2);
    } else if (word === 'monocolored') {
      preds.push((perm) => colorsOf(perm).length === 1);
    } else if (word === 'colorless') {
      preds.push((perm) => colorsOf(perm).length === 0);
    } else if (word in COLOR_LETTERS) {
      colorWords.push(COLOR_LETTERS[word]);
    } else if (/^non-?(?:white|blue|black|red|green)$/.test(word)) {
      const letter = COLOR_LETTERS[word.replace(/^non-?/, '')];
      preds.push((perm) => !colorsOf(perm).includes(letter));
    } else if (/^non-?(?:artifact|battle|creature|enchantment|land|planeswalker)s?$/.test(word)) {
      const type = singular(word.replace(/^non-?/, ''));
      preds.push((perm) => !new RegExp('\\b' + type + '\\b').test(getExecutorTypeLineLower(perm)));
    } else if (word === 'attacking') {
      preds.push((perm) => Boolean(perm?.attacking || perm?.isAttacking || perm?.defendingPlayerId));
    } else {
      if (creatureSubtype || otherSubtype) return null;
      const creatureType = normalizeCreatureTypeWord(word);
      if (creatureType) creatureSubtype = creatureType;
      else if (NONCREATURE_SUBTYPES.has(base)) otherSubtype = base;
      else return null;
    }
  }
  if (!sawNoun && !creatureSubtype && !otherSubtype) return null;
  if (colorWords.length > 0) preds.push((perm) => colorWords.every((letter) => colorsOf(perm).includes(letter)));
  if (creatureSubtype) {
    const wanted = creatureSubtype;
    preds.push((perm) => subtypesOf(perm).includes(wanted) || (/\bcreature\b/.test(getExecutorTypeLineLower(perm)) && hasChangeling(perm)));
  }
  if (otherSubtype) {
    const wanted = otherSubtype;
    preds.push((perm) => subtypesOf(perm).includes(wanted));
  }
  return (perm) => preds.every((pred) => pred(perm));
}

/** Permanents matched by a full selector with its controller phrase, or null when not understood. */
export function matchSelectorPermanents(
  state: GameState,
  selectorRaw: string,
  controllerId: PlayerID,
  ctx?: OracleIRExecutionContext,
): any[] | null {
  let text = String(selectorRaw || '').toLowerCase().replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const battlefield = ((state as any)?.battlefield || []) as any[];
  const sourceId = id(ctx?.sourceId);
  const extra: Pred[] = [];

  const named = text.match(/ named (.+)$/);
  if (named) {
    const nameText = named[1].trim();
    const source = battlefield.find((perm) => id(perm?.id) === sourceId);
    const wanted = /^(?:this (?:creature|permanent)|~)$/.test(nameText)
      ? String(source?.name || source?.card?.name || (ctx as any)?.sourceName || '').trim().toLowerCase()
      : nameText;
    if (!wanted) return null;
    extra.push((perm) => String(perm?.name || perm?.card?.name || '').trim().toLowerCase() === wanted);
    text = text.slice(0, named.index).trim();
  }

  const withClause = text.match(/ with (.+)$/);
  if (withClause) {
    const qualifier = withClause[1].trim();
    const counter = qualifier.match(/^(?:a|an|one or more) (?:([a-z0-9+/-]+) )?counters? on (?:it|them)$/);
    const power = qualifier.match(/^power (\d+) or (greater|less)$/);
    if (counter) {
      const name = counter[1];
      extra.push(name ? (perm) => namedCounterCount(perm, name) > 0 : (perm) => counterTotal(perm) > 0);
    } else if (power) {
      const limit = Number(power[1]);
      const greater = power[2] === 'greater';
      extra.push((perm) => {
        const value = readFilterPower(perm, state) ?? readPower(perm);
        return value !== null && (greater ? value >= limit : value <= limit);
      });
    } else {
      return null;
    }
    text = text.slice(0, withClause.index).trim();
  }

  const control = text.match(PLAYER_CONTROL);
  if (!control) return null;
  const phrase = control[1];
  text = text.slice(0, control.index).trim();
  const self = id(controllerId);
  if (phrase === 'you control' || phrase === 'they control') {
    extra.push((perm) => id(perm?.controller) === self);
  } else if (phrase === "you don't control" || phrase === 'your opponents control' || phrase === 'an opponent controls' || phrase === 'opponents control') {
    extra.push((perm) => id(perm?.controller) !== self);
  } else if (phrase !== 'on the battlefield') {
    const sel: any = ctx?.selectorContext || {};
    // A per-player amount rebinds targetPlayerId to the affected player; the ability's own target stays in abilityTargetPlayerId.
    const abilityTarget = id(sel.abilityTargetPlayerId);
    const playerId = phrase === 'target opponent controls'
      ? id(abilityTarget || sel.targetOpponentId || (ctx as any)?.targetOpponentId || sel.targetPlayerId || (ctx as any)?.targetPlayerId)
      : phrase === 'that player controls'
        ? id(sel.targetPlayerId || (ctx as any)?.targetPlayerId)
        : id(abilityTarget || sel.targetPlayerId || (ctx as any)?.targetPlayerId);
    if (!playerId) return null;
    extra.push((perm) => id(perm?.controller) === playerId);
  }

  let excludeSource = false;
  if (/^other /.test(text)) {
    excludeSource = true;
    text = text.slice(6);
  }
  if (!text || /\b(?:another|target|that|those|each|all|this|it)\b/.test(text)) return null;
  const alternatives = text.split(/,? (?:and\/or|or|and) |, /).map((part) => part.trim()).filter(Boolean);
  const preds: Pred[] = [];
  for (const alternative of alternatives) {
    const pred = descriptorPredicate(alternative.split(' ').filter(Boolean));
    if (!pred) return null;
    preds.push(pred);
  }
  if (preds.length === 0) return null;
  return battlefield.filter((perm) => {
    if (!perm) return false;
    if (excludeSource && sourceId && id(perm?.id) === sourceId) return false;
    if (!extra.every((pred) => pred(perm))) return false;
    return preds.some((pred) => pred(perm));
  });
}

export function tryEvaluateWhereSelectorCount(args: {
  readonly state: GameState;
  readonly raw: string;
  readonly controllerId: PlayerID;
  readonly ctx?: OracleIRExecutionContext;
  readonly evaluateInner?: (expr: string) => number | null;
}): number | null {
  const { state, controllerId, ctx, evaluateInner } = args;
  const raw = String(args.raw || '').toLowerCase().replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  // Token text after the count ("... you control with \"{2}, {T}, Sacrifice this token: ...\"") is not part of it.
  const body = raw.replace(/^x is\s+/, '').replace(/\s+with\s+".*$/, '').replace(/[\s"'.;:)\]]+$/, '').trim();
  if (!body) return null;

  // Arithmetic on the announced X: "half X cards, rounded down", "twice X cards", "X plus 3".
  const xValue = Number((ctx as { xValue?: unknown } | undefined)?.xValue ?? NaN);
  const xScaled = body.match(/^(half|twice|three times) x(?: cards?| life| damage)?(?:,? rounded (down|up))?$/);
  if (xScaled) {
    if (!Number.isFinite(xValue)) return null;
    const x = Math.max(0, Math.floor(xValue));
    if (xScaled[1] === 'twice') return x * 2;
    if (xScaled[1] === 'three times') return x * 3;
    return xScaled[2] === 'up' ? Math.ceil(x / 2) : Math.floor(x / 2);
  }
  const xPlus = body.match(/^x plus (\d+|one|two|three|four|five)$/);
  if (xPlus) {
    if (!Number.isFinite(xValue)) return null;
    const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    return Math.max(0, Math.floor(xValue)) + (words[xPlus[1]] ?? Number(xPlus[1]));
  }

  // Counters paid as a cost ("the number of eyeball counters removed this way").
  if (/^the number of (?:[a-z0-9+/-]+ )?counters? removed this way$/.test(body)) {
    const removed = Number((ctx as { countersRemovedThisWay?: unknown } | undefined)?.countersRemovedThisWay ?? NaN);
    return Number.isFinite(removed) ? Math.max(0, removed) : null;
  }

  if (evaluateInner) {
    const whichever = body.match(/^(.+?) or (the .+?),? whichever is (greater|less)$/);
    if (whichever) {
      const left = evaluateInner(whichever[1]);
      const right = evaluateInner(whichever[2]);
      if (left === null || right === null) return null;
      return whichever[3] === 'greater' ? Math.max(left, right) : Math.min(left, right);
    }
    const equalTo = body.match(/^(?:a number of )?(?:cards?|life|damage|counters?) equal to (.+)$/);
    if (equalTo) return evaluateInner(equalTo[1]);
    const scaledInner = body.match(/^(half|twice|three times|four times) ((?:the|this|its|that|your) .+?)(?:,? rounded (down|up))?$/);
    if (scaledInner) {
      const inner = evaluateInner(scaledInner[2]);
      if (inner === null || !Number.isFinite(inner)) return null;
      if (scaledInner[1] === 'half') return scaledInner[3] === 'up' ? Math.ceil(inner / 2) : Math.floor(inner / 2);
      return inner * (scaledInner[1] === 'twice' ? 2 : scaledInner[1] === 'three times' ? 3 : 4);
    }
  }

  if (/^the number of (?:your )?opponents(?: you have)?$/.test(body)) {
    return (((state as any)?.players || []) as any[]).filter((player) => id(player?.id) !== id(controllerId)).length;
  }

  const greatestMv = body.match(/^the (greatest|highest|least|lowest) mana value among (.+)$/);
  if (greatestMv) {
    const matched = matchSelectorPermanents(state, greatestMv[2], controllerId, ctx);
    if (!matched) return null;
    const values = matched.map(manaValueOf).filter((value): value is number => value !== null);
    if (values.length === 0) return 0;
    return /greatest|highest/.test(greatestMv[1]) ? Math.max(...values) : Math.min(...values);
  }

  const count = body.match(/^the (?:total )?number of (.+)$/);
  if (!count) return null;
  const expr = count[1].trim();
  const counters = expr.match(/^counters among (.+)$/);
  const matched = matchSelectorPermanents(state, counters ? counters[1] : expr, controllerId, ctx);
  if (!matched) return null;
  if (!counters) return matched.length;
  return matched.reduce((sum, perm) => sum + counterTotal(perm), 0);
}
