/**
 * Conditional clauses answered from how the resolving spell or ability was cast or activated, and from
 * per-turn / per-game history the server already tracks on the game state:
 *   - "this spell's madness cost was paid", "its spectacle cost was paid", "that creature was cast for its warp cost"
 *   - "{U}{B} was spent to cast this spell", "at least seven red mana was spent to cast this spell"
 *   - "exactly three colors of mana were spent to activate this ability"
 *   - "this spell is the first spell you've cast this game", "you've cast another instant or sorcery spell this turn"
 *   - "you've drawn three or more cards this turn", "you've committed a crime this turn"
 *   - "this spell wasn't cast from your hand", "this spell was kicked with its {2}{R} kicker" (unkicked spells only)
 * Origin parent: oracleIRExecutorConditionalStepSupport.ts (evaluateConditionalWrapperCondition chain); it runs
 * only after the older evaluators returned null, so it never overrides an existing answer.
 * Public entry symbol: tryEvaluateConditionalCastHistoryClause.
 * Returns undefined when the clause is not one of these shapes or the needed record is missing, so the caller
 * keeps recording the automation gap instead of guessing.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getAmountOfSpecificManaSymbolSpent, getManaColorsSpentList, normalizeManaColorCode } from './oracleIRExecutorManaUtils';
import { sourceIdsReferToSamePermanent } from './oracleIRExecutorSourceLastKnown';
import { resolveReferencedObject } from './oracleIRExecutorReferenceUtils';

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const COLOR_CODES: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G', colorless: 'C' };

/** Lowercased if-clause body without "then", "if" and curly apostrophes, as the wrapper chain matches it. */
export function normalizeIfConditionClauseRaw(raw: unknown): string {
  let text = String(raw || '').trim().toLowerCase().replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  if (text.startsWith('then ')) text = text.replace(/^then\s+(?:if\s+)?/, '').trim();
  if (text.startsWith('if ')) text = text.replace(/^if\s+/, '').trim();
  return text;
}

export function parseConditionCountWord(word: string | undefined): number | null {
  const text = String(word || '').trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  return text in NUMBER_WORDS ? NUMBER_WORDS[text]! : null;
}

function idOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

/** The resolving source's cast records: stack item (if still present), permanent, last-known copy, and their cards. */
function collectSourceCastRecords(state: GameState, ctx: OracleIRExecutionContext): any[] {
  const records: any[] = [];
  const push = (value: any): void => {
    if (!value || typeof value !== 'object') return;
    records.push(value);
    if (value.card && typeof value.card === 'object') records.push(value.card);
  };
  push((ctx as any).stackItem);
  const sourceId = idOf(ctx.sourceId);
  if (!sourceId) return records;
  for (const item of (Array.isArray((state as any)?.stack) ? (state as any).stack : []) as any[]) {
    if (idOf(item?.id) === sourceId) push(item);
  }
  for (const perm of (Array.isArray(state?.battlefield) ? state.battlefield : []) as any[]) {
    if (sourceIdsReferToSamePermanent(idOf(perm?.id), sourceId)) push(perm);
  }
  const lastKnown = (ctx as any).sourceLastKnownPermanent;
  if (lastKnown && sourceIdsReferToSamePermanent(idOf(lastKnown.id) || sourceId, sourceId)) push(lastKnown);
  return records;
}

function capitalize(word: string): string {
  return word ? word[0]!.toUpperCase() + word.slice(1) : word;
}

/** Alternative-cost stamps written by the cast path (alternateCostId plus <kind>CostWasPaid booleans). */
function evaluateAlternativeCostPaid(records: readonly any[], ctx: OracleIRExecutionContext, kind: string): boolean | undefined {
  const ctxFlag = (ctx as any)[kind + 'CostWasPaid'] ?? (ctx as any)[kind + 'CostPaid'] ?? (ctx as any)['castWith' + capitalize(kind)];
  if (typeof ctxFlag === 'boolean') return ctxFlag;
  for (const record of records) {
    const alt = record?.alternateCostId ?? record?.alternativeCost;
    if (typeof alt === 'string' && alt.trim()) return alt.trim().toLowerCase() === kind;
  }
  const castAlternateCostId = (ctx as any).castAlternateCostId;
  if (typeof castAlternateCostId === 'string' && castAlternateCostId.trim()) return castAlternateCostId.trim().toLowerCase() === kind;
  for (const record of records) {
    for (const key of [kind + 'CostWasPaid', kind + 'CostPaid', 'paid' + capitalize(kind) + 'Cost', 'castWith' + capitalize(kind)]) {
      if (typeof record?.[key] === 'boolean') return record[key];
    }
  }
  // The cast path stamps every chosen alternative cost on the stack item and its card, so a located cast
  // record without a stamp was cast (or put onto the battlefield) without paying that cost.
  return records.length > 0 || castAlternateCostId === null ? false : undefined;
}

function manaAmountSpent(records: readonly any[], ctx: OracleIRExecutionContext, code: string): { amount: number; exact: boolean } | null {
  for (const record of records) {
    const amount = getAmountOfSpecificManaSymbolSpent(record, code);
    if (amount !== null) return { amount, exact: true };
  }
  if (code === 'C') return null;
  const lists = [...records.map((record) => getManaColorsSpentList(record)), (ctx as any).sourceManaColorsSpent ?? null];
  for (const list of lists) {
    if (!Array.isArray(list) || list.length === 0) continue;
    return {
      amount: list.filter((entry) => normalizeManaColorCode(entry) === code).length,
      exact: true,
    };
  }
  return null;
}

function evaluateSymbolsSpent(records: readonly any[], ctx: OracleIRExecutionContext, symbolsRaw: string): boolean | undefined {
  const need = new Map<string, number>();
  for (const match of symbolsRaw.matchAll(/\{([wubrgc])\}/g)) {
    const code = match[1]!.toUpperCase();
    need.set(code, (need.get(code) ?? 0) + 1);
  }
  if (need.size === 0) return undefined;
  for (const [code, count] of need) {
    const spent = manaAmountSpent(records, ctx, code);
    if (!spent) return undefined;
    if (!spent.exact && count > 1 && spent.amount > 0) return undefined;
    if (spent.amount < count) return false;
  }
  return true;
}

function spellsCastThisTurnBy(state: GameState, controllerId: PlayerID): any[] | null {
  const list = (state as any)?.spellsCastThisTurn;
  if (!Array.isArray(list)) return null;
  const controller = String(controllerId || '').trim();
  return list.filter((entry: any) => String(entry?.casterId ?? entry?.controller ?? '').trim() === controller);
}

function isThisSpellEntry(entry: any, ctx: OracleIRExecutionContext, records: readonly any[]): boolean {
  const sourceId = idOf(ctx.sourceId);
  if (sourceId && (idOf(entry?.stackId) === sourceId || idOf(entry?.id) === sourceId)) return true;
  const cardIds = new Set(records.map((record) => idOf(record?.id)).filter(Boolean));
  return cardIds.has(idOf(entry?.id)) || cardIds.has(idOf(entry?.card?.id));
}

function readCastZone(state: GameState, ctx: OracleIRExecutionContext, controllerId: PlayerID, records: readonly any[]): string | null {
  const direct = (ctx as any).castFromZone ?? (ctx.selectorContext as any)?.castFromZone;
  if (typeof direct === 'string' && direct.trim()) return direct.trim().toLowerCase();
  if (typeof (ctx as any).castFromHand === 'boolean') return (ctx as any).castFromHand ? 'hand' : 'elsewhere';
  for (const record of records) {
    const zone = record?.castSourceZone ?? record?.castFromZone ?? record?.castFrom;
    if (typeof zone === 'string' && zone.trim()) return zone.trim().toLowerCase();
  }
  const entry = (spellsCastThisTurnBy(state, controllerId) || []).find((item) => isThisSpellEntry(item, ctx, records));
  const zone = entry?.castSourceZone;
  return typeof zone === 'string' && zone.trim() ? zone.trim().toLowerCase() : null;
}

function readPlayerFlagMap(state: GameState, keys: readonly string[], controllerId: PlayerID): boolean | undefined {
  let tracked = false;
  for (const key of keys) {
    const map = (state as any)?.[key];
    if (!map || typeof map !== 'object') continue;
    tracked = true;
    const value = map[String(controllerId || '').trim()];
    if (typeof value === 'boolean') return value;
  }
  return tracked ? false : undefined;
}

export function tryEvaluateConditionalCastHistoryClause(params: {
  readonly normalizedRaw: string;
  readonly nextState: GameState;
  readonly controllerId: PlayerID;
  readonly ctx: OracleIRExecutionContext;
  readonly lastMovedCards?: readonly any[];
}): boolean | undefined {
  const { nextState, controllerId, ctx } = params;
  const text = String(params.normalizedRaw || '').trim().replace(/\.$/, '');
  if (!text) return undefined;

  const altCost = text.match(/^(?:this spell's|its|his|her|their|this creature's|this permanent's) ([a-z-]+) cost was paid$/);
  if (altCost) return evaluateAlternativeCostPaid(collectSourceCastRecords(nextState, ctx), ctx, altCost[1]!);

  const castForCost = text.match(/^(that creature|that permanent|it|this spell|this creature|this permanent) was cast for its ([a-z-]+) cost$/);
  if (castForCost) {
    if (castForCost[1]!.startsWith('that')) {
      const referenced = resolveReferencedObject(nextState, ctx, { lastMovedCards: params.lastMovedCards });
      if (!referenced) return undefined;
      const records = [referenced, ...(referenced.card && typeof referenced.card === 'object' ? [referenced.card] : [])];
      return evaluateAlternativeCostPaid(records, {} as OracleIRExecutionContext, castForCost[2]!);
    }
    return evaluateAlternativeCostPaid(collectSourceCastRecords(nextState, ctx), ctx, castForCost[2]!);
  }

  const symbolsSpent = text.match(/^((?:\{[wubrgc]\})+) (?:was|were) spent to cast (?:this spell|it)$/);
  if (symbolsSpent) return evaluateSymbolsSpent(collectSourceCastRecords(nextState, ctx), ctx, symbolsSpent[1]!);

  const atLeastColor = text.match(/^at least (\w+) (white|blue|black|red|green|colorless) mana was spent to cast (?:this spell|it)$/);
  if (atLeastColor) {
    const need = parseConditionCountWord(atLeastColor[1]);
    if (need === null) return undefined;
    const spent = manaAmountSpent(collectSourceCastRecords(nextState, ctx), ctx, COLOR_CODES[atLeastColor[2]!]!);
    if (!spent) return undefined;
    if (!spent.exact) return spent.amount === 0 && need > 0 ? false : undefined;
    return spent.amount >= need;
  }

  const colorsToActivate = text.match(/^(exactly|at least) (\w+) colors? of mana (?:was|were) spent to activate this ability$/);
  if (colorsToActivate) {
    const need = parseConditionCountWord(colorsToActivate[2]);
    const total = Number((ctx as any).sourceManaSpentTotal);
    if (need === null || !Number.isFinite(total)) return undefined;
    const list = (ctx as any).sourceManaColorsSpent;
    const colors = new Set((Array.isArray(list) ? list : []).map((entry: unknown) => normalizeManaColorCode(entry)).filter((code: string | null) => code && code !== 'C'));
    return colorsToActivate[1] === 'exactly' ? colors.size === need : colors.size >= need;
  }

  if (/^this spell is the first spell you(?:'ve| have) cast this game$/.test(text)) {
    const ledger = (nextState as any)?.namedSpellsCastThisGame;
    if (!ledger || typeof ledger !== 'object') return undefined;
    const list = ledger[String(controllerId || '').trim()];
    // The cast path records this spell before it resolves, so "first" means at most this one entry.
    return (Array.isArray(list) ? list.length : 0) <= 1;
  }

  const anotherSpell = text.match(/^you(?:'ve| have) cast another (instant or sorcery|instant|sorcery|creature|noncreature|artifact|enchantment) spell this turn$/);
  if (anotherSpell) {
    const entries = spellsCastThisTurnBy(nextState, controllerId);
    if (!entries) return undefined;
    const records = collectSourceCastRecords(nextState, ctx);
    const wanted = anotherSpell[1]!;
    return entries.some((entry) => {
      if (isThisSpellEntry(entry, ctx, records)) return false;
      const line = String(entry?.card?.type_line ?? entry?.type_line ?? '').toLowerCase();
      if (wanted === 'instant or sorcery') return /\b(?:instant|sorcery)\b/.test(line);
      if (wanted === 'noncreature') return Boolean(line) && !/\bcreature\b/.test(line);
      return new RegExp('\\b' + wanted + '\\b').test(line);
    });
  }

  const drawn = text.match(/^you(?:'ve| have) drawn (\w+) or more cards this turn$/);
  if (drawn) {
    const need = parseConditionCountWord(drawn[1]);
    const map = (nextState as any)?.cardsDrawnThisTurn;
    if (need === null || !map || typeof map !== 'object') return undefined;
    return Number(map[String(controllerId || '').trim()] || 0) >= need;
  }

  if (/^you(?:'ve| have) committed a crime this turn$/.test(text)) {
    return readPlayerFlagMap(nextState, ['committedCrimeThisTurn', 'crimeCommittedThisTurn', 'hasCommittedCrimeThisTurn'], controllerId);
  }

  const fromHand = text.match(/^this spell (was|wasn't|was not) cast from your hand$/);
  if (fromHand) {
    const zone = readCastZone(nextState, ctx, controllerId, collectSourceCastRecords(nextState, ctx));
    if (!zone) return undefined;
    const wasFromHand = zone === 'hand';
    return fromHand[1] === 'was' ? wasFromHand : !wasFromHand;
  }

  if (/^this spell was kicked with its (?:\{[^}]+\})+ kicker$/.test(text)) {
    // Which of several kickers was paid is not recorded; an unkicked spell answers every one of them.
    if (ctx.sourceObjectType === 'spell' && (ctx as any).wasKicked !== true) return false;
    return undefined;
  }

  return undefined;
}
