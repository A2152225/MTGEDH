/**
 * oracleIRExecutorDamageQualifiedMassRecipients.ts
 *
 * deal_damage recipient lists the simple selector scan rejects: qualifiers, combat state, exclusions,
 * several recipient groups and "an additional N damage" riders.
 *   "each creature without flying and each planeswalker" (Magmaquake)
 *   "each blocking creature and each blocked creature" (Warpath)
 *   "each nonblack creature and an additional 1 damage to each green creature" (Kaervek's Hex)
 *   "each attacking or blocking creature target player controls" (Brigid)
 *   "each creature except for tokens you control" (Ajani Unrelenting)
 *   "target player and each creature that player controls" (Chandra's Flame Wave)
 *
 * Damage to one recipient from several groups is summed into one event. Returns null when any part of
 * the phrase is not understood, so the caller's unsupported result stands.
 *
 * Public entries: tryApplyQualifiedMassDamage, tryApplyEachDealsDamageToItself, matchRecipientGroups. The caller injects applyBoundTarget (the parent's
 * applyDealDamageStep) so this leaf never imports the parent.
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';

type DealDamageStep = Extract<OracleEffectStep, { kind: 'deal_damage' }>;
type Pred = (perm: any) => boolean;
type Part = { readonly text: string; readonly amount: number };

type BoundResult = {
  readonly applied: boolean; readonly state?: GameState; readonly log?: readonly string[];
  readonly count?: number; readonly excessDamageDealtThisWay?: number; readonly lastDamagedBattlefieldPermanentIds?: readonly string[];
};

export type QualifiedMassDamageResult = {
  readonly applied: true; readonly state: GameState; readonly log: readonly string[];
  readonly count: number; readonly excessDamageDealtThisWay: number; readonly lastDamagedBattlefieldPermanentIds?: readonly string[];
};

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const KEYWORDS = new Set([
  'flying', 'horsemanship', 'reach', 'trample', 'shadow', 'defender', 'vigilance', 'haste', 'menace', 'deathtouch',
  'lifelink', 'first strike', 'double strike', 'flanking', 'islandwalk', 'swampwalk', 'forestwalk', 'mountainwalk', 'plainswalk',
]);
const NOUNS = new Set(['creature', 'planeswalker', 'permanent', 'token', 'battle']);

const id = (value: unknown) => String(value || '').trim();

/** Color chosen earlier this resolution: word, letter, or `{R}` on the context or selector. */
function chosenColorLetter(ctx: OracleIRExecutionContext): string {
  const raw = String(
    (ctx as { chosenColor?: string }).chosenColor
    || ctx.selectorContext?.chosenColor
    || ctx.selectorContext?.chosenMana
    || (ctx as { chosenMana?: string }).chosenMana
    || '',
  ).trim();
  if (!raw) return '';
  const token = raw.toLowerCase().replace(/[{}]/g, '');
  if (COLORS[token]) return COLORS[token];
  if (/^[wubrg]$/i.test(token)) return token.toUpperCase();
  return '';
}

function colorsOf(perm: any): string[] {
  const raw = Array.isArray(perm?.colors) ? perm.colors : Array.isArray(perm?.card?.colors) ? perm.card.colors : null;
  if (raw) return raw.map((c: unknown) => String(c || '').trim().toUpperCase().slice(0, 1));
  const cost = String(perm?.card?.mana_cost || perm?.mana_cost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((letter) => cost.includes('{' + letter) || cost.includes('/' + letter));
}

function hasKeyword(perm: any, keyword: string): boolean {
  const lists = [perm?.keywords, perm?.card?.keywords, perm?.grantedKeywords, perm?.temporaryKeywords];
  if (lists.some((list) => Array.isArray(list) && list.some((k: unknown) => String(k || '').toLowerCase() === keyword))) return true;
  const text = String(perm?.oracle_text || perm?.card?.oracle_text || '').toLowerCase();
  // Keyword lines ("Flying", "Flying, vigilance"), not mentions inside other abilities.
  return text.split(/\n/).some((line) => line.split(/,\s*/).some((part) => part.trim() === keyword));
}

function isAttacking(perm: any): boolean {
  return Boolean(perm?.attacking || perm?.attackingPlayerId || perm?.isAttacking);
}

function isBlocking(perm: any): boolean {
  return Array.isArray(perm?.blocking) ? perm.blocking.length > 0 : Boolean(perm?.blocking || perm?.isBlocking);
}

function isBlocked(perm: any): boolean {
  return (Array.isArray(perm?.blockedBy) && perm.blockedBy.length > 0) || perm?.blocked === true;
}

function singular(word: string): string {
  if (word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function adjectivePredicate(word: string, ctx: OracleIRExecutionContext): Pred | null {
  if (word === 'attacking') return isAttacking;
  if (word === 'blocking') return isBlocking;
  if (word === 'blocked') return isBlocked;
  if (word === 'unblocked') return (perm) => isAttacking(perm) && !isBlocked(perm);
  if (word === 'tapped') return (perm) => Boolean(perm?.tapped);
  if (word === 'untapped') return (perm) => !perm?.tapped;
  if (word === 'token') return (perm) => Boolean(perm?.isToken);
  if (word === 'nontoken') return (perm) => !perm?.isToken;
  if (word === 'legendary') return (perm) => getExecutorTypeLineLower(perm).includes('legendary');
  if (word === 'nonlegendary') return (perm) => !getExecutorTypeLineLower(perm).includes('legendary');
  if (word === 'multicolored') return (perm) => colorsOf(perm).length > 1;
  if (word === 'monocolored') return (perm) => colorsOf(perm).length === 1;
  if (word === 'colorless') return (perm) => colorsOf(perm).length === 0;
  if (COLORS[word]) return (perm) => colorsOf(perm).includes(COLORS[word]);
  const non = word.match(/^non-?([a-z]+)$/);
  if (non) {
    if (COLORS[non[1]]) return (perm) => !colorsOf(perm).includes(COLORS[non[1]]);
    const type = singular(non[1]);
    return (perm) => !new RegExp('\\b' + type + 's?\\b').test(getExecutorTypeLineLower(perm));
  }
  void ctx;
  return null;
}

/** "attacking or blocking creature", "nonblack creature", "Goblin" -> predicate, or null. */
function descriptorPredicate(text: string, ctx: OracleIRExecutionContext, isSubtype: (word: string) => boolean): Pred | null {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const noun = singular(words[words.length - 1]);
  const preds: Pred[] = [];
  if (noun === 'token') preds.push((perm) => Boolean(perm?.isToken));
  else if (noun === 'permanent') { /* any */ } else if (NOUNS.has(noun)) {
    preds.push((perm) => getExecutorTypeLineLower(perm).includes(noun));
  } else if (/^[a-z][a-z'-]*$/.test(noun) && isSubtype(noun)) {
    // A subtype ("each Goblin"): match the type line words.
    preds.push((perm) => new RegExp('\\b' + noun + 's?\\b').test(getExecutorTypeLineLower(perm)));
  } else return null;
  const adjectives = words.slice(0, -1).join(' ');
  if (adjectives) {
    for (const group of adjectives.split(/,\s*/)) {
      const options = group.split(/\s+(?:or|and\/or)\s+/).map((option) => option.trim()).filter(Boolean);
      const optionPreds: Pred[] = [];
      for (const option of options) {
        const parts = option.split(/\s+/);
        for (const part of parts) {
          const pred = adjectivePredicate(part, ctx);
          if (!pred) return null;
          optionPreds.push(pred);
        }
      }
      if (optionPreds.length === 0) return null;
      preds.push(options.length > 1 ? (perm) => optionPreds.some((p) => p(perm)) : (perm) => optionPreds.every((p) => p(perm)));
    }
  }
  return (perm) => preds.every((p) => p(perm));
}

function targetPlayerOf(ctx: OracleIRExecutionContext): string {
  const sel: any = ctx.selectorContext || {};
  return id(sel.abilityTargetPlayerId || sel.targetPlayerId || (ctx as any).targetPlayerId || sel.targetOpponentId || (ctx as any).targetOpponentId);
}

/** "creature without flying you control" etc. after "each ". */
export function permanentGroupPredicate(raw: string, ctx: OracleIRExecutionContext, isSubtype: (word: string) => boolean): Pred | null {
  let text = raw.trim();
  const preds: Pred[] = [];
  const except = text.match(/^(.+?),? except (?:for )?(.+)$/);
  if (except) {
    text = except[1].trim();
    const excluded = permanentGroupPredicate(except[2].replace(/^(?:each|all|the)\s+/, ''), ctx, isSubtype);
    if (!excluded) return null;
    preds.push((perm) => !excluded(perm));
  }
  const controller = id(ctx.controllerId);
  const control = text.match(/\s+(you control|you don't control|your opponents control|an opponent controls|opponents control|target player controls|target opponent controls|that player controls|that opponent controls)$/);
  if (control) {
    text = text.slice(0, -control[0].length).trim();
    const phrase = control[1];
    if (phrase === 'you control') preds.push((perm) => id(perm?.controller) === controller);
    else if (/^(?:you don't|your opponents|an opponent|opponents)/.test(phrase)) preds.push((perm) => id(perm?.controller) !== controller);
    else {
      const player = targetPlayerOf(ctx);
      if (!player) return null;
      preds.push((perm) => id(perm?.controller) === player);
    }
  }
  const chosenColor = text.match(/\s+of the chosen color$/);
  if (chosenColor) {
    text = text.slice(0, -chosenColor[0].length).trim();
    const letter = chosenColorLetter(ctx);
    if (!letter) return null;
    preds.push((perm) => colorsOf(perm).includes(letter));
  }
  const keyword = text.match(/\s+(with|without)\s+([a-z ]+)$/);
  if (keyword && KEYWORDS.has(keyword[2].trim())) {
    text = text.slice(0, -keyword[0].length).trim();
    const word = keyword[2].trim();
    preds.push(keyword[1] === 'with' ? (perm) => hasKeyword(perm, word) : (perm) => !hasKeyword(perm, word));
  }
  const base = descriptorPredicate(text, ctx, isSubtype);
  if (!base) return null;
  return (perm) => base(perm) && preds.every((p) => p(perm));
}

function splitParts(text: string, amount: number | null): Part[] | null {
  const additional = text.match(/^(.+?) and (?:an? additional (\d+|one|two|three|four|five|six)|(\d+|one|two|three|four|five|six) additional) damage to (.+)$/);
  if (additional) {
    if (amount === null) return null;
    const word = additional[2] || additional[3];
    const extra = NUMBERS[word] ?? Number(word);
    const head = splitParts(additional[1], amount);
    return head ? [...head, { text: additional[4].trim(), amount: extra }] : null;
  }
  if (amount === null) return null;
  return text.split(/\s+and\s+(?=each\b|target (?:player|opponent)\b|you\b)/).map((part) => ({ text: part.trim(), amount }));
}

export function tryApplyQualifiedMassDamage(args: {
  readonly state: GameState;
  readonly step: DealDamageStep;
  readonly ctx: OracleIRExecutionContext;
  readonly amount: number | null;
  readonly applyBoundTarget: (state: GameState, step: DealDamageStep, ctx: OracleIRExecutionContext) => BoundResult;
}): QualifiedMassDamageResult | null {
  const { state, step, ctx } = args;
  const target = step.target as any;
  if (target?.kind !== 'raw') return null;
  const text = String(target.text || '').toLowerCase().replace(/\s+/g, ' ').replace(/[.]$/, '').trim();
  if (!/\beach\b/.test(text)) return null;
  // Subtypes are capitalized in Oracle text ("each Goblin"); an unknown lowercase noun ("each foe") is not one.
  const original = String(target.text || '');
  const isSubtype = (word: string) => new RegExp('\\b' + word.charAt(0).toUpperCase() + word.slice(1) + 's?\\b').test(original);
  const parts = splitParts(text, args.amount);
  if (!parts || parts.length === 0) return null;

  const players = ((state.players || []) as any[]).map((p) => id(p?.id)).filter(Boolean);
  const controller = id(ctx.controllerId);
  const playerDamage = new Map<string, number>();
  const permanentDamage = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, n: number) => map.set(key, (map.get(key) ?? 0) + n);

  for (const part of parts) {
    if (part.text === 'each player') { players.forEach((p) => add(playerDamage, p, part.amount)); continue; }
    if (part.text === 'each opponent' || part.text === 'each of your opponents') {
      players.filter((p) => p !== controller).forEach((p) => add(playerDamage, p, part.amount));
      continue;
    }
    if (part.text === 'you') { add(playerDamage, controller, part.amount); continue; }
    if (part.text === 'target player' || part.text === 'target opponent') {
      const player = targetPlayerOf(ctx);
      if (!player) return null;
      add(playerDamage, player, part.amount);
      continue;
    }
    const group = part.text.match(/^each (?:other )?(.+)$/);
    if (!group) return null;
    const pred = permanentGroupPredicate(group[1], ctx, isSubtype);
    if (!pred) return null;
    const excludeSource = /^each other\b/.test(part.text);
    for (const perm of (state.battlefield || []) as any[]) {
      if (excludeSource && id(perm?.id) === id(ctx.sourceId)) continue;
      if (pred(perm)) add(permanentDamage, id(perm?.id), part.amount);
    }
  }

  let working = state;
  const log: string[] = [];
  const damaged: string[] = [];
  let total = 0;
  let excess = 0;
  const deal = (recipient: string, isPlayer: boolean, n: number) => {
    if (n <= 0) return;
    const perTargetCtx = {
      ...ctx,
      selectorContext: {
        ...(ctx.selectorContext || {}),
        chosenObjectIds: undefined,
        targetPlayerId: isPlayer ? recipient : undefined,
        targetPermanentId: isPlayer ? undefined : recipient,
      },
      targetPlayerId: isPlayer ? recipient : undefined,
      targetPermanentId: isPlayer ? undefined : recipient,
    } as OracleIRExecutionContext;
    const { whereX: _whereX, ...rest } = step as DealDamageStep & { whereX?: unknown };
    const result = args.applyBoundTarget(working, {
      ...rest, target: { kind: 'raw', text: 'any target' }, amount: { kind: 'number', value: n },
    } as DealDamageStep, perTargetCtx);
    if (!result.applied || !result.state) return;
    working = result.state;
    log.push(...(result.log || []));
    total += Number(result.count) || 0;
    excess += Number(result.excessDamageDealtThisWay) || 0;
    damaged.push(...(result.lastDamagedBattlefieldPermanentIds || []));
  };
  for (const [perm, n] of permanentDamage) deal(perm, false, n);
  for (const [player, n] of playerDamage) deal(player, true, n);
  if (permanentDamage.size === 0 && playerDamage.size === 0) log.push('No recipients match: ' + step.raw);
  return {
    applied: true, state: working, log, count: total, excessDamageDealtThisWay: excess,
    ...(damaged.length > 0 ? { lastDamagedBattlefieldPermanentIds: damaged } : {}),
  };
}

/** "Each creature deals damage to itself equal to its power" (Wave of Reckoning, Solar Blaze): each
 * permanent is the source of its own damage, sized by its own power or toughness. */
export function tryApplyEachDealsDamageToItself(args: {
  readonly state: GameState;
  readonly step: DealDamageStep;
  readonly ctx: OracleIRExecutionContext;
  readonly applyBoundTarget: (state: GameState, step: DealDamageStep, ctx: OracleIRExecutionContext) => BoundResult;
}): QualifiedMassDamageResult | null {
  const { state, step, ctx } = args;
  const target = step.target as any;
  const source = (step as any).source;
  const amount = step.amount as any;
  if (target?.kind !== 'raw' || !/^itself$/i.test(String(target.text || '').trim())) return null;
  if (source?.kind !== 'raw' || amount?.kind !== 'object_stat' || (amount.stat !== 'power' && amount.stat !== 'toughness')) return null;
  const group = String(source.text || '').trim().match(/^each (?:other )?(.+)$/i);
  if (!group) return null;
  const original = String(source.text || '');
  const isSubtype = (word: string) => new RegExp('\\b' + word.charAt(0).toUpperCase() + word.slice(1) + 's?\\b').test(original);
  const pred = permanentGroupPredicate(group[1].toLowerCase(), ctx, isSubtype);
  if (!pred) return null;
  const stat = amount.stat as 'power' | 'toughness';
  const subjects = ((state.battlefield || []) as any[]).filter((perm) => pred(perm));
  let working = state;
  const log: string[] = [];
  const damaged: string[] = [];
  let total = 0;
  let excess = 0;
  for (const subject of subjects) {
    const current = (working.battlefield || []).find((perm: any) => id(perm?.id) === id(subject?.id)) as any;
    if (!current) continue;
    const live = (ctx as any).resolveCurrentPowerToughness?.(working, current);
    const value = Number(live?.[stat] ?? current?.[stat] ?? current?.card?.[stat]);
    if (!Number.isFinite(value) || value <= 0) continue;
    const perm = id(current.id);
    const perCtx = {
      ...ctx,
      sourceId: perm,
      selectorContext: { ...(ctx.selectorContext || {}), chosenObjectIds: undefined, targetPlayerId: undefined, targetPermanentId: perm },
      targetPlayerId: undefined,
      targetPermanentId: perm,
    } as OracleIRExecutionContext;
    const { whereX: _whereX, ...rest } = step as DealDamageStep & { whereX?: unknown };
    const result = args.applyBoundTarget(working, {
      ...rest, source: { kind: 'raw', text: 'it' }, target: { kind: 'raw', text: 'any target' }, amount: { kind: 'number', value },
    } as DealDamageStep, perCtx);
    if (!result.applied || !result.state) continue;
    working = result.state;
    log.push(...(result.log || []));
    total += Number(result.count) || 0;
    excess += Number(result.excessDamageDealtThisWay) || 0;
    damaged.push(...(result.lastDamagedBattlefieldPermanentIds || []));
  }
  if (subjects.length === 0) log.push('No permanents match: ' + step.raw);
  return {
    applied: true, state: working, log, count: total, excessDamageDealtThisWay: excess,
    ...(damaged.length > 0 ? { lastDamagedBattlefieldPermanentIds: damaged } : {}),
  };
}

/** Players and permanents named by a recipient list ("each creature you control", "each creature and each
 * player"), or null when a part is not understood. Shared with prevention shields. */
export function matchRecipientGroups(
  state: GameState,
  ctx: OracleIRExecutionContext,
  rawText: string,
): { readonly players: readonly string[]; readonly permanents: readonly string[] } | null {
  const original = String(rawText || '');
  const text = original.toLowerCase().replace(/\s+/g, ' ').replace(/[.]$/, '').trim();
  if (!/\beach\b/.test(text) || /\badditional\b/.test(text)) return null;
  const isSubtype = (word: string) => new RegExp('\\b' + word.charAt(0).toUpperCase() + word.slice(1) + 's?\\b').test(original);
  const players = ((state.players || []) as any[]).map((p) => id(p?.id)).filter(Boolean);
  const controller = id(ctx.controllerId);
  const outPlayers = new Set<string>();
  const outPermanents = new Set<string>();
  for (const part of text.split(/\s+and\s+(?=each\b|target (?:player|opponent)\b|you\b)/).map((p) => p.trim())) {
    if (part === 'each player') { players.forEach((p) => outPlayers.add(p)); continue; }
    if (part === 'each opponent' || part === 'each of your opponents') { players.filter((p) => p !== controller).forEach((p) => outPlayers.add(p)); continue; }
    if (part === 'you') { outPlayers.add(controller); continue; }
    if (part === 'target player' || part === 'target opponent') {
      const player = targetPlayerOf(ctx);
      if (!player) return null;
      outPlayers.add(player);
      continue;
    }
    const group = part.match(/^each (?:other )?(.+)$/);
    if (!group) return null;
    const pred = permanentGroupPredicate(group[1], ctx, isSubtype);
    if (!pred) return null;
    const excludeSource = /^each other\b/.test(part);
    for (const perm of (state.battlefield || []) as any[]) {
      if (excludeSource && id(perm?.id) === id(ctx.sourceId)) continue;
      if (pred(perm)) outPermanents.add(id(perm?.id));
    }
  }
  return { players: [...outPlayers], permanents: [...outPermanents] };
}
