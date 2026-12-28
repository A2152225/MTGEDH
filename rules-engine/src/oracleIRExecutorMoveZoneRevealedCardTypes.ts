/**
 * Handles Atraxa, Grand Unifier-style revealed-card-type selection:
 *   "For each card type, you may put a card of that type from among the revealed cards into your hand.
 *    Put the rest on the bottom of your library in a random order."
 */
import type { PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { getChosenObjectIds, getControllerId } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import { resolveAntecedentContextualCards } from './oracleIRLedgerCardAccess';

const MTG_CARD_TYPES = [
  'artifact',
  'battle',
  'creature',
  'enchantment',
  'instant',
  'kindred',
  'land',
  'planeswalker',
  'sorcery',
] as const;

function cardIdOf(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

function cardTypesOf(card: any): string[] {
  const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  const mainPart = typeLine.split(/[\u2014\-]/)[0] || typeLine;
  const found: string[] = [];
  for (const t of MTG_CARD_TYPES) {
    if (new RegExp('\\b' + t + '\\b', 'i').test(mainPart)) found.push(t);
  }
  return found;
}

export function tryApplyRevealedCardTypesMoveZoneGuard(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, whatText } = args;
  if (step.to !== 'hand') return undefined;
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  const what = String(whatText || '').trim();
  const matchesPattern =
    /^a card of each matching type from among the revealed cards$/i.test(what) ||
    /for each card type,\s+you may put a card of that type from among the revealed cards into your hand/i.test(raw);
  if (!matchesPattern) return undefined;

  const controllerId = getControllerId(ctx) as PlayerID;
  const player = (nextState.players || []).find((p: any) => String(p?.id || '') === String(controllerId)) as any;
  if (!player) {
    return buildAppliedResult({ state: nextState, log: ['No controller for revealed card-type selection'] });
  }

  const library = readPlayerZoneCards(nextState, controllerId, player, 'library');
  const hand = readPlayerZoneCards(nextState, controllerId, player, 'hand');
  const revealedPool = [
    ...(Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : []),
    ...(Array.isArray((ctx as any).lastLookedCards) ? (ctx as any).lastLookedCards : []),
    ...(Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : []),
    ...(resolveAntecedentContextualCards(ctx) as any[]),
  ];

  const seen = new Set<string>();
  const libById = new Map<string, any>();
  for (const c of library) {
    const id = cardIdOf(c);
    if (id) libById.set(id, c);
  }
  const revealedInLib: any[] = [];
  for (const c of revealedPool) {
    const id = cardIdOf(c);
    if (!id || seen.has(id) || !libById.has(id)) continue;
    seen.add(id);
    revealedInLib.push(libById.get(id)!);
  }
  if (revealedInLib.length === 0) {
    return buildAppliedResult({ state: nextState, log: ['No revealed cards available in library'] });
  }

  const chosenIds = new Set(getChosenObjectIds(ctx));
  const pickedIds = new Set<string>();
  const usedTypes = new Set<string>();

  const ordered = [
    ...revealedInLib.filter((c) => chosenIds.has(cardIdOf(c))),
    ...revealedInLib.filter((c) => !chosenIds.has(cardIdOf(c))),
  ];
  const prioritized = chosenIds.size > 0
    ? ordered
    : [...ordered].sort((a, b) => cardTypesOf(a).length - cardTypesOf(b).length);

  for (const card of prioritized) {
    const id = cardIdOf(card);
    if (!id || pickedIds.has(id)) continue;
    const types = cardTypesOf(card);
    const availableType = types.find((t) => !usedTypes.has(t));
    if (!availableType) continue;
    usedTypes.add(availableType);
    pickedIds.add(id);
  }

  const toHand = revealedInLib.filter((c) => pickedIds.has(cardIdOf(c)));
  const toBottom = revealedInLib.filter((c) => !pickedIds.has(cardIdOf(c)));
  const revealedIdSet = new Set(revealedInLib.map(cardIdOf));
  const untouchedLib = library.filter((c) => !revealedIdSet.has(cardIdOf(c)));

  const nextHand = [...hand, ...toHand];
  const nextLibrary = [...untouchedLib, ...toBottom];
  writePlayerZoneCards(nextState, controllerId, player, 'hand', nextHand);
  writePlayerZoneCards(nextState, controllerId, player, 'library', nextLibrary);

  return buildAppliedResult({
    state: nextState,
    log: [`Put ${toHand.length} card(s) of distinct card types into hand and ${toBottom.length} on bottom of library`],
    lastMovedCards: toHand,
  });
}
