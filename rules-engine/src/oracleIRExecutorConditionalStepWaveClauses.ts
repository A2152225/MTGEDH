/**
 * Wave 1 generic conditional clause evaluator (AM-60).
 * Origin parent: oracleIRExecutorConditionalStepSupport.ts (runs only after earlier evaluators return null).
 * Public entry symbol: tryEvaluateConditionalWaveClause.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext, OracleIRStepOutcome } from './oracleIRExecutionTypes';
import { resolveReferencedObject } from './oracleIRExecutorReferenceUtils';
import { sourceIdsReferToSamePermanent } from './oracleIRExecutorSourceLastKnown';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';
import { getColorsFromObject, getManaColorsSpentList, normalizeManaColorCode } from './oracleIRExecutorManaUtils';
import { parseConditionCountWord } from './oracleIRExecutorConditionalStepCastHistoryClauses';

const COLOR_CODES: Record<string, string> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

function idOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

function collectSourceRecords(state: GameState, ctx: OracleIRExecutionContext): any[] {
  const out: any[] = [];
  const push = (v: any) => {
    if (!v || typeof v !== 'object') return;
    out.push(v);
    if (v.card && typeof v.card === 'object') out.push(v.card);
  };
  push((ctx as any).stackItem);
  const sourceId = idOf(ctx.sourceId);
  if (!sourceId) return out;
  for (const item of (Array.isArray((state as any)?.stack) ? (state as any).stack : []) as any[]) {
    if (idOf(item?.id) === sourceId) push(item);
  }
  for (const perm of (Array.isArray(state?.battlefield) ? state.battlefield : []) as any[]) {
    if (sourceIdsReferToSamePermanent(idOf(perm?.id), sourceId)) push(perm);
  }
  return out;
}

function countControlledMatching(state: GameState, playerId: string, rawType: string): number {
  const cleaned = rawType.trim().toLowerCase().replace(/\b(?:permanents?|creatures?)\b/g, (m) => m);
  const words = cleaned.split(/\s+/).filter(Boolean).map((w) => (w.endsWith('s') && w.length > 3 ? w.slice(0, -1) : w));
  return ((state?.battlefield || []) as any[]).filter((perm) => {
    if (idOf(perm?.controller) !== playerId) return false;
    const typeLine = getExecutorTypeLineLower(perm);
    const tokens = new Set(typeLine.split(/[\s\u2014-]+/).filter(Boolean));
    return words.every((w) => w === 'permanent' || tokens.has(w));
  }).length;
}

function compareOp(lhs: number, op: string, rhs: number): boolean {
  if (op === 'equal to or less than' || op === 'less than or equal to') return lhs <= rhs;
  if (op === 'equal to or greater than' || op === 'greater than or equal to') return lhs >= rhs;
  if (op === 'less than') return lhs < rhs;
  if (op === 'greater than') return lhs > rhs;
  return lhs === rhs;
}

function countExiledWithSource(state: GameState, sourceId: string): number {
  if (!sourceId) return 0;
  const seen = new Set<string>();
  const checkCard = (card: any) => {
    if (!card || typeof card !== 'object') return;
    const by = idOf(card.exiledWithSourceId ?? card.exiledBy ?? card.exiledById ?? card.exiledWith);
    if (by && sourceIdsReferToSamePermanent(by, sourceId)) {
      const cid = idOf(card.id) || JSON.stringify(card).slice(0, 40);
      seen.add(cid);
    }
  };
  for (const card of (Array.isArray((state as any)?.exile) ? (state as any).exile : []) as any[]) checkCard(card);
  const zones = (state as any)?.zones || {};
  for (const pid of Object.keys(zones)) {
    const ex = zones[pid]?.exile;
    if (Array.isArray(ex)) for (const card of ex) checkCard(card);
  }
  for (const p of (Array.isArray(state?.players) ? state.players : []) as any[]) {
    if (Array.isArray(p?.exile)) for (const card of p.exile) checkCard(card);
  }
  const sourcePerm = ((state?.battlefield || []) as any[]).find((p) => sourceIdsReferToSamePermanent(idOf(p?.id), sourceId));
  if (Array.isArray((sourcePerm as any)?.exiledCards)) {
    for (const c of (sourcePerm as any).exiledCards) {
      const cid = idOf(c?.id ?? c);
      if (cid) seen.add(cid);
    }
  }
  return seen.size;
}

export function tryEvaluateConditionalWaveClause(params: {
  readonly normalizedRaw: string;
  readonly nextState: GameState;
  readonly controllerId: PlayerID;
  readonly ctx: OracleIRExecutionContext;
  readonly lastActionOutcome?: OracleIRStepOutcome;
  readonly lastMovedCards?: readonly any[];
  readonly lastDiscardedCards?: readonly any[];
}): boolean | undefined {
  const { nextState, ctx, lastActionOutcome, lastMovedCards, lastDiscardedCards } = params;
  const controllerId = idOf(params.controllerId);
  const sourceId = idOf(ctx.sourceId);
  const text = String(params.normalizedRaw || '').trim().replace(/\.$/, '');
  if (!text) return undefined;

  // 1. Optional Behold condition: "a Dragon was beheld" / "a Hero was beheld"
  const beheld = text.match(/^(?:a|an) ([a-z]+(?: [a-z]+)?) was beheld$/);
  if (beheld) {
    const wanted = beheld[1]!.trim().toLowerCase();
    const records = collectSourceRecords(nextState, ctx);
    const quality = String(
      ctx.beheldQuality
      ?? (ctx.selectorContext as any)?.beheldQuality
      ?? records.map((r) => r?.beheldQuality).find((v) => typeof v === 'string' && v.trim())
      ?? '',
    ).trim().toLowerCase();
    if (quality) return quality === wanted;
    return false;
  }

  // 2. Mana from a subtype spent to activate/cast (e.g. Treasure)
  const manaFromSubtype = text.match(
    /^mana from (?:a|an) ([a-z]+(?: [a-z]+)?) was spent to (?:activate this ability|cast (?:this spell|it))$/,
  );
  if (manaFromSubtype) {
    const wanted = manaFromSubtype[1]!.trim().toLowerCase();
    const records = collectSourceRecords(nextState, ctx);
    if (wanted === 'treasure') {
      const flag = (ctx as any).manaSpentFromTreasure
        ?? (ctx as any).manaFromTreasure
        ?? (ctx.selectorContext as any)?.manaSpentFromTreasure
        ?? records.map((r) => r?.manaSpentFromTreasure ?? r?.manaFromTreasure).find((v) => typeof v === 'boolean');
      if (typeof flag === 'boolean') return flag;
    }
    const sources: unknown[] = [
      ...((Array.isArray((ctx as any).manaSpentSources) ? (ctx as any).manaSpentSources : []) as unknown[]),
      ...records.flatMap((r) => (Array.isArray(r?.manaSpentSources) ? r.manaSpentSources : [])),
    ];
    if (sources.length > 0) {
      return sources.some((s) => String(s || '').toLowerCase().includes(wanted));
    }
    return false;
  }

  // 3. Colors of mana spent to activate/cast when sourceManaSpentTotal was not stamped
  const colorsSpent = text.match(
    /^(exactly|at least) (\w+) colors? of mana (?:was|were) spent to (?:activate this ability|cast (?:this spell|it))$/,
  );
  if (colorsSpent) {
    const need = parseConditionCountWord(colorsSpent[2]);
    if (need === null) return undefined;
    const records = collectSourceRecords(nextState, ctx);
    const rawList: unknown[] = [];
    if (Array.isArray((ctx as any).sourceManaColorsSpent)) rawList.push(...(ctx as any).sourceManaColorsSpent);
    for (const r of records) {
      const list = getManaColorsSpentList(r);
      if (Array.isArray(list)) rawList.push(...list);
    }
    const colors = new Set(
      rawList
        .map((entry) => normalizeManaColorCode(entry))
        .filter((code): code is string => Boolean(code) && code !== 'C'),
    );
    return colorsSpent[1] === 'exactly' ? colors.size === need : colors.size >= need;
  }

  // 4. Die-roll comparison against controlled permanent count (e.g. Clowning Around)
  const dieCompare = text.match(
    /^the result is (equal to or less than|less than or equal to|equal to or greater than|greater than or equal to|less than|greater than|equal to) the number of (.+?) you control$/,
  );
  if (dieCompare) {
    const rolled = Number(
      (nextState as any)?.lastDieRollByPlayer?.[controllerId]
      ?? (ctx as any)?.lastDieRoll
      ?? NaN,
    );
    if (!Number.isFinite(rolled)) return false;
    const count = countControlledMatching(nextState, controllerId, dieCompare[2]!);
    return compareOp(rolled, dieCompare[1]!, count);
  }

  // 5. Rolled a specific number this turn (e.g. Eelectrocute)
  const rolledNum = text.match(/^you(?:'ve| have) rolled (?:a|an) (\d+) this turn$/);
  if (rolledNum) {
    const target = Number(rolledNum[1]);
    const list = (nextState as any)?.dieRollsThisTurn?.[controllerId];
    if (Array.isArray(list)) return list.some((n: unknown) => Number(n) === target);
    const last = Number((nextState as any)?.lastDieRollByPlayer?.[controllerId]);
    return Number.isFinite(last) ? last === target : false;
  }

  // 6. Coin-flip wins / heads-or-tails (e.g. Fiery Gambit, Odds // Ends)
  const winFlips = text.match(/^you win (\w+) or more flips$/);
  if (winFlips) {
    const need = parseConditionCountWord(winFlips[1]);
    if (need === null) return undefined;
    const wins = Number(
      ctx.coinFlipWinsThisWay
      ?? (nextState as any)?.lastCoinFlipWinsByPlayer?.[controllerId]
      ?? (ctx.wonCoinFlip === true ? 1 : 0),
    );
    return (Number.isFinite(wins) ? wins : 0) >= need;
  }
  const coinFace = text.match(/^it comes up (heads|tails)$/);
  if (coinFace) {
    const face = String((ctx as any)?.lastCoinFlipFace ?? (nextState as any)?.lastCoinFlipFace ?? '').trim().toLowerCase();
    if (face === 'heads' || face === 'tails') return face === coinFace[1];
    if (typeof ctx.wonCoinFlip === 'boolean') return coinFace[1] === 'heads' ? ctx.wonCoinFlip : !ctx.wonCoinFlip;
    return false;
  }

  // 7. Damage dealt this turn on referenced permanent (e.g. Sold Out, Grisly Sigil)
  const dealtDmg = text.match(/^(?:it|that (?:creature|permanent|planeswalker)) was dealt (noncombat |combat )?damage this turn$/);
  if (dealtDmg) {
    const qualifier = String(dealtDmg[1] || '').trim();
    const ref = resolveReferencedObject(nextState, ctx, { lastMovedCards, lastDiscardedCards })
      ?? (Array.isArray(lastMovedCards) && lastMovedCards.length > 0 ? lastMovedCards[lastMovedCards.length - 1] : null);
    if (!ref) return false;
    if (qualifier === 'noncombat') {
      return Boolean((ref as any).dealtNoncombatDamageThisTurn ?? (ref as any).noncombatDamageMarked > 0);
    }
    if (qualifier === 'combat') {
      return Boolean((ref as any).dealtCombatDamageThisTurn ?? (ref as any).combatDamageMarked > 0);
    }
    return Boolean(
      (ref as any).dealtDamageThisTurn
      || Number((ref as any).damageMarked ?? (ref as any).damage ?? 0) > 0,
    );
  }

  // 8. Cast another <color> spell this turn (e.g. Soul Reap)
  const anotherColor = text.match(/^you(?:'ve| have) cast another (white|blue|black|red|green) spell this turn$/);
  if (anotherColor) {
    const wantCode = COLOR_CODES[anotherColor[1]!]!;
    const list = Array.isArray((nextState as any)?.spellsCastThisTurn) ? (nextState as any).spellsCastThisTurn : [];
    const records = collectSourceRecords(nextState, ctx);
    const sourceIds = new Set([sourceId, ...records.map((r) => idOf(r?.id))].filter(Boolean));
    return list.some((entry: any) => {
      if (idOf(entry?.casterId ?? entry?.controller) !== controllerId) return false;
      const eid = idOf(entry?.stackId ?? entry?.id);
      const ecid = idOf(entry?.card?.id);
      if ((eid && sourceIds.has(eid)) || (ecid && sourceIds.has(ecid))) return false;
      return getColorsFromObject(entry?.card ?? entry).includes(wantCode);
    });
  }

  // 9. Cast two named spells this turn (e.g. Sift Through Sands)
  const castTwoNamed = text.match(/^you(?:'ve| have) cast a spell named (.+?) and a spell named (.+?) this turn$/);
  if (castTwoNamed) {
    const list = Array.isArray((nextState as any)?.spellsCastThisTurn) ? (nextState as any).spellsCastThisTurn : [];
    const names = new Set(
      list
        .filter((e: any) => idOf(e?.casterId ?? e?.controller) === controllerId)
        .map((e: any) => String(e?.card?.name ?? e?.name ?? '').trim().toLowerCase())
        .filter(Boolean),
    );
    return names.has(castTwoNamed[1]!.trim().toLowerCase()) && names.has(castTwoNamed[2]!.trim().toLowerCase());
  }

  // 10. Cast from exile / zone (e.g. Ultimate Magic: Meteor)
  const castFrom = text.match(/^(?:this spell|it) was cast from (exile|your graveyard|a graveyard|hand|the command zone|your library)(?:,.*)?$/);
  if (castFrom) {
    const wanted = castFrom[1]!.replace(/^(?:your|a|the)\s+/, '').trim();
    if (wanted === 'exile' && typeof ctx.castFromExile === 'boolean') return ctx.castFromExile;
    const records = collectSourceRecords(nextState, ctx);
    const zone = String(
      ctx.castFromZone
      ?? (ctx.selectorContext as any)?.castFromZone
      ?? records.map((r) => r?.castFromZone ?? r?.castSourceZone).find((z) => typeof z === 'string' && z.trim())
      ?? '',
    ).trim().toLowerCase();
    return zone ? zone.includes(wanted) : false;
  }

  // 11. Exiled with this permanent threshold (e.g. Profane Procession)
  const exiledCount = text.match(
    /^there are (\w+) or more cards exiled with (?:this (?:permanent|artifact|enchantment|creature)|it)$/,
  );
  if (exiledCount) {
    const need = parseConditionCountWord(exiledCount[1]);
    if (need === null) return undefined;
    return countExiledWithSource(nextState, sourceId) >= need;
  }

  // 12. Opponent controls more <type> than you fallback when no targetOpponentId was bound (e.g. Tithe)
  const oppMore = text.match(/^(?:target|an|that) opponent controls more (lands|creatures|artifacts|enchantments|permanents) than you$/);
  if (oppMore) {
    const myCount = countControlledMatching(nextState, controllerId, oppMore[1]!);
    const opponents = ((nextState?.players || []) as any[])
      .map((p) => idOf(p?.id))
      .filter((pid) => pid && pid !== controllerId);
    if (opponents.length === 0) return false;
    return opponents.some((pid) => countControlledMatching(nextState, pid, oppMore[1]!) > myCount);
  }

  // 13. Surveil / discard / put-into-graveyard "this way" when preceding step applied with 0 matching cards
  if (/^(?:you|that player|target player|they|that opponent) discards? (?:a|an|one or more) .+? cards? this way$/.test(text)) {
    if (lastActionOutcome?.kind === 'applied' || lastActionOutcome?.stepKind === 'discard') return false;
  }
  if (/^(?:you put (?:a|an) .+? cards? into your graveyard this way|one or more .+? cards (?:were|was) put into (?:that|your|a|their) graveyard this way)$/.test(text)) {
    if (ctx.surveilResolutionComplete === true || lastActionOutcome?.kind === 'applied') return false;
  }

  // 14. Revealed/exiled fallback outcomes (e.g. Break Out, Beseech the Mirror)
  if (text === "you didn't put the revealed card onto the battlefield this way") {
    const bfIds = new Set(((nextState?.battlefield || []) as any[]).map((p) => idOf(p?.id || p?.card?.id)).filter(Boolean));
    const putOnBf = (lastMovedCards || []).some((c) => bfIds.has(idOf(c?.id || c?.card?.id)));
    return !putOnBf;
  }
  if (text === "it wasn't cast this way") {
    return ctx.spellCastThisWay !== true;
  }

  // 15. Sacrificed creature subtype fallback when lastSacrificedPermanents was empty (e.g. Minsc & Boo)
  const sacSubtype = text.match(/^the sacrificed creature was (?:a|an) ([a-z][a-z -]*)$/);
  if (sacSubtype) {
    const wanted = sacSubtype[1]!.trim().toLowerCase();
    const candidate = (ctx as any).sacrificedPermanent
      ?? (nextState as any)?.lastSacrificedPermanent
      ?? (Array.isArray(lastMovedCards) && lastMovedCards.length > 0 ? lastMovedCards[lastMovedCards.length - 1] : null);
    if (candidate) {
      const tokens = new Set(getExecutorTypeLineLower(candidate).split(/[\s\u2014-]+/).filter(Boolean));
      return tokens.has(wanted);
    }
    if (lastActionOutcome?.stepKind === 'sacrifice' || lastActionOutcome?.kind === 'applied') return false;
  }

  return undefined;
}
