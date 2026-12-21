/**
 * rules-engine/src/oracleIRExecutorCopyPermanentPronounSourceResolver.ts
 *
 * Copy sources named by a pronoun plus copy exceptions, e.g.
 *   "become a copy of that card, except its name is ..., it's legendary ..." (Lazav, Dimir Mastermind)
 *   "become a copy of it until end of turn, except ..." (Sarkhan, Soul Aflame)
 * The parser keeps the ", except ..." clause and a trailing "until end of turn" inside the source text, so
 * the plain pronoun match never fired.
 *
 * - "that card": the card the trigger is about (a card put into a graveyard), looked up among the bound ids
 *   in graveyards, preferring the card in an opponent's graveyard when several are bound.
 * - "it": the permanent the trigger is about, among bound battlefield permanents other than the source;
 *   if several are bound, the one that entered the battlefield this turn.
 * When the pronoun's referent cannot be found at all, the copy is impossible (there is nothing to copy).
 *
 * Public entry: resolveCopyPermanentPronounSource, readCopyExceptionsFromSourceText.
 */

import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

export interface PronounCopySourceResult {
  readonly sourceObject?: any;
  readonly missing?: boolean;
}

const PRONOUN = /^(that card|it|the exiled card)$/;

/** Split "that card, except ..." / "it until end of turn, except ..." into the pronoun and the exceptions text. */
export function splitCopyPronounSource(sourceText: string): { pronoun: string; exceptions: string } | null {
  const text = String(sourceText || '').trim().toLowerCase().replace(/\.$/, '');
  const match = text.match(/^(that card|it|the exiled card)(?:\s+until end of turn)?(?:,?\s*except\s+(.+))?$/);
  if (!match) return null;
  if (!match[2] && !/\buntil end of turn\b/.test(text)) return null;
  return { pronoun: match[1], exceptions: String(match[2] || '') };
}

/** Exceptions text embedded in the copy source ("..., except its name is ..."), for exception handling. */
export function readCopyExceptionsFromSourceText(source: any): string {
  if (!source || source.kind !== 'raw') return '';
  return splitCopyPronounSource(String(source.text || ''))?.exceptions || '';
}

function boundIds(ctx: OracleIRExecutionContext): string[] {
  const sc: any = ctx?.selectorContext || {};
  return Array.from(new Set([
    ...(Array.isArray(sc.chosenObjectIds) ? sc.chosenObjectIds : []),
    (ctx as any)?.boundGraveyardCardId,
    (ctx as any)?.graveyardCardId,
    (ctx as any)?.interveningIfSubjectPermanentId,
  ].map((id: any) => String(id || '').trim()).filter(Boolean)));
}

function graveyardCards(state: GameState): Array<{ card: any; ownerId: string }> {
  const out: Array<{ card: any; ownerId: string }> = [];
  const seen = new Set<string>();
  const add = (cards: any, ownerId: string) => {
    for (const card of Array.isArray(cards) ? cards : []) {
      const id = String(card?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ card, ownerId });
    }
  };
  for (const player of ((state as any)?.players || []) as any[]) add(player?.graveyard, String(player?.id || ''));
  const zones: any = (state as any)?.zones || {};
  for (const pid of Object.keys(zones)) add(zones[pid]?.graveyard, pid);
  return out;
}

const typeLineOf = (obj: any): string =>
  String(obj?.card?.type_line || obj?.type_line || obj?.cardType || '').toLowerCase();

export function resolveCopyPermanentPronounSource(
  step: any,
  state: GameState,
  ctx: OracleIRExecutionContext,
): PronounCopySourceResult | null {
  if (step?.source?.kind !== 'raw') return null;
  const split = splitCopyPronounSource(String(step.source.text || ''));
  if (!split || !PRONOUN.test(split.pronoun)) return null;
  const ids = boundIds(ctx);
  const sourceId = String(ctx?.sourceId || '').trim();
  const controllerId = String(ctx?.controllerId || '').trim();

  if (split.pronoun === 'that card' || split.pronoun === 'the exiled card') {
    const inGy = graveyardCards(state).filter((entry) => ids.includes(String(entry.card?.id || '').trim()));
    const creatures = inGy.filter((entry) => /\bcreature\b/.test(typeLineOf(entry.card)));
    const pool = creatures.length > 0 ? creatures : inGy;
    const opponents = pool.filter((entry) => entry.ownerId && entry.ownerId !== controllerId);
    if (opponents.length >= 1) return { sourceObject: opponents[0].card };
    if (pool.length >= 1) return { sourceObject: pool[0].card };
    // Bound permanents that were put into a graveyard may still be referenced by their permanent id.
    return { missing: true };
  }

  const battlefield: any[] = Array.isArray((state as any)?.battlefield) ? (state as any).battlefield : [];
  const candidates = battlefield.filter((perm) => {
    const id = String(perm?.id || '').trim();
    return id && id !== sourceId && ids.includes(id) && /\bcreature\b/.test(typeLineOf(perm));
  });
  if (candidates.length === 1) return { sourceObject: candidates[0] };
  const entered = candidates.filter((perm) =>
    perm?.enteredThisTurn === true || perm?.enteredBattlefieldThisTurn === true || Number(perm?.enteredOnTurn) === Number((state as any)?.turnNumber));
  if (entered.length === 1) return { sourceObject: entered[0] };
  // Several bound creatures, none of which entered this turn: the trigger's "it" is not among them.
  if (candidates.length === 0 || entered.length === 0) return { missing: true };
  return null;
}
