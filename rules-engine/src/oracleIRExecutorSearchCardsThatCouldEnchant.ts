/**
 * Library search criteria "<card type> that could enchant it/this creature" (e.g. Auratouched Mage:
 * "search your library for an Aura card that could enchant it").
 *
 * The plain matcher compares the whole criteria text against the type line, so "aura that could enchant it"
 * never matched an Aura. This splits off the "that could enchant ..." qualifier, matches the card part by its
 * type line, and keeps only cards whose "Enchant ..." ability could legally attach to the referenced permanent
 * (the source for "it" / "this creature"). Returns undefined when the criteria is not this shape.
 */
import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { canCardEnterAttachedToTarget } from './oracleIRExecutorZoneOpsBattlefieldEntry';

const PATTERN = /^(?:an?\s+)?(.+?)(?:\s+cards?)?\s+that could enchant (it|this creature|this permanent|that creature)\.?$/i;

function typeLineOf(card: any): string {
  return String(card?.type_line || card?.card?.type_line || '').toLowerCase();
}

export function tryMatchSearchCardsThatCouldEnchant(
  cards: readonly any[],
  criteriaText: string,
  state: GameState,
  ctx: OracleIRExecutionContext,
): any[] | undefined {
  const text = String(criteriaText || '').replace(/\u2019/g, "'").trim();
  const match = text.match(PATTERN);
  if (!match) return undefined;
  const cardPart = String(match[1] || '').trim().toLowerCase().replace(/^(?:an?|target)\s+/, '');
  if (!cardPart) return undefined;
  const words = cardPart.split(/\s+/).filter(Boolean);
  const sourceId = String(ctx.sourceId || (ctx as any).sourcePermanentId || '').trim();
  const battlefield = ((state as any).battlefield || []) as any[];
  const host = battlefield.find((perm) => String(perm?.id || '').trim() === sourceId)
    || (String(match[2]).toLowerCase() === 'that creature' && ctx.selectorContext?.targetCreatureId
      ? battlefield.find((perm) => String(perm?.id || '').trim() === String(ctx.selectorContext?.targetCreatureId))
      : undefined);
  const controllerId = String(ctx.controllerId || '').trim() as any;
  return cards.filter((card) => {
    const typeLine = typeLineOf(card);
    if (!words.every((word) => typeLine.includes(word))) return false;
    if (!host) return false;
    if (!/\baura\b|\benchant/.test(typeLine + ' ' + String(card?.oracle_text || '').toLowerCase())) return false;
    return canCardEnterAttachedToTarget(card, controllerId, host);
  });
}
