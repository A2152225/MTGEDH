/**
 * Outcome sweep mana-addition signal. Mana added by an effect can be invisible in the pool totals:
 * an enters trigger that adds mana shares its snapshot with the cast that paid for the permanent, and a
 * one-for-one mana filter spends as much as it adds. The pool also keeps stale short keys (W/U/...) next to
 * the live long keys, so totals can hide a gain. The engine records each addition as a saved event
 * (addManaToPool from spell/trigger resolution, activateManaAbility for mana abilities), so the phase
 * counts additions recorded while it ran.
 */
import { getEvents } from '../../src/db/index.js';
import { captureCountedManaBoard, withoutPositiveCountedMana, type CountedManaBoard } from './sweepCountedManaBoardSeeds.js';

export function sweepEventCount(gameId: string): number {
  try { return getEvents(gameId).length; } catch { return 0; }
}

function positiveSum(value: unknown): number {
  if (!value || typeof value !== 'object') return 0;
  return Object.values(value as Record<string, unknown>).reduce<number>((sum: number, entry) => sum + Math.max(0, Number(entry) || 0), 0);
}

/** Mana additions recorded after the first `from` saved events of this game, as "player color amount (source)". */
/**
 * Variable mana ("add {R} for each Goblin", "add X mana", "for each color among ...") can legitimately be zero,
 * and a recorded addition there may itself be the bug. Fixed additions are evidence, as are counts per battlefield
 * permanent type or subtype when the board before the action held a matching permanent.
 */
export function manaAdditionCanBeZero(state: any, beforeBoard?: CountedManaBoard): boolean {
  const texts: string[] = [];
  const source = (state?.battlefield || []).find((perm: any) => String(perm?.card?.id) === 'sweep_source');
  if (source?.card?.oracle_text) texts.push(String(source.card.oracle_text));
  for (const item of state?.stack || []) {
    const text = item?.card?.oracle_text || item?.effect || item?.description;
    if (text) texts.push(String(text));
  }
  for (const zones of Object.values(state?.zones || {}) as any[]) {
    const card = zones?.graveyard?.find?.((entry: any) => String(entry?.id) === 'sweep_source');
    if (card?.oracle_text) texts.push(String(card.oracle_text));
  }
  return texts.some((text) => {
    const effective = withoutPositiveCountedMana(text, beforeBoard || captureCountedManaBoard(state));
    return /\badd\b[^.]*\b(?:for each|for every|equal to|where x|x mana|that many)\b/i.test(effective);
  });
}

/** Mana additions recorded after the first saved events of this game, as "player color amount (source)". */
export function manaAdditionsSince(gameId: string, from: number, skip = false): string[] {
  if (skip) return [];
  let events: Array<{ type: string; payload: any }> = [];
  try { events = getEvents(gameId).slice(from) as any; } catch { return []; }
  const out: string[] = [];
  for (const event of events) {
    const payload = event?.payload || {};
    if (event.type === 'addManaToPool') {
      const amount = Number(payload.amount) || 0;
      if (amount > 0) out.push(`${String(payload.playerId || '?')} ${String(payload.color || '?')} +${amount}${payload.oracleIrSourceName ? ' (' + payload.oracleIrSourceName + ')' : ''}`);
    } else if (event.type === 'activateManaAbility') {
      const added = positiveSum(payload.addedMana);
      if (added > 0) out.push(`${String(payload.playerId || '?')} +${added} (${String(payload.cardName || 'mana ability')})`);
    }
  }
  return out;
}
