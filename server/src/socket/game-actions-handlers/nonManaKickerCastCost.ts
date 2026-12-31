import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";
// Nonmana kicker costs ("Kicker—Sacrifice two lands.", "Kicker—Return a creature you control..."):
// paid through the ordinary additional-cost prompts only when the caster chose to kick.
// Public: takeKickerNonManaAdditionalCost, queueKickerReturnCost, queueRequestCastKickerReturnCost.
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";

const COUNTS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };
const KICKER_LINE = /^\s*kicker\s*(?:[-—–]\s*)?(?:(?:\{[^}]+\})+\s*,\s*)?(.*)$/i;

function choseKicker(alternateCostId: unknown, card: any, options?: any): boolean {
  const alternate = String(alternateCostId || options?.forcedAlternateCostId || '').trim().toLowerCase();
  if (alternate === 'kicker') return true;
  if (Number(options?.timesKicked || 0) > 0) return true;
  if (alternate) return false;
  return card?.castWithKicker === true || card?.wasKicked === true || card?.payKicker === true
    || Number(card?.timesKicked || 0) > 0;
}

function singular(word: string): string {
  if (/^(?:permanent|permanents)$/i.test(word)) return 'permanent';
  if (/ies$/i.test(word) && word.length > 4) return word.slice(0, -3) + 'y';
  if (/(?:shes|ches|xes)$/i.test(word)) return word.slice(0, -2);
  if (/ss$/i.test(word)) return word;
  return word.replace(/s$/i, '');
}

export function parseKickerNonManaCost(oracleText: string):
  | { type: 'sacrifice'; amount: number; filter: string; kickerNonMana: true }
  | { type: 'return'; amount: number; filter: string; kickerNonMana: true }
  | null {
  for (const raw of String(oracleText || '').split(/\r?\n/)) {
    const line = raw.replace(/\([^)]*\)/g, '').trim();
    const kicker = line.match(KICKER_LINE);
    if (!kicker) continue;
    const cost = kicker[1].replace(/\.$/, '').trim();
    const sacrifice = cost.match(/^sacrifice\s+(a|an|one|two|three|four|five|\d+)\s+([a-z]+)(?:\s+or\s+([a-z]+))?$/i);
    if (sacrifice) {
      const amount = COUNTS[sacrifice[1].toLowerCase()] ?? Number(sacrifice[1]);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const filter = [sacrifice[2], sacrifice[3]].filter(Boolean)
        .map((word) => singular(String(word).toLowerCase())).join(' or ');
      return { type: 'sacrifice', amount, filter, kickerNonMana: true };
    }
    const returned = cost.match(/^return\s+(a|an|one)\s+(creature|land|artifact|enchantment|permanent)\s+you\s+control\s+to\s+its\s+owner(?:'s|’s)\s+hand$/i);
    if (returned) return { type: 'return', amount: 1, filter: returned[2].toLowerCase(), kickerNonMana: true };
  }
  return null;
}

export function takeKickerNonManaAdditionalCost(args: {
  oracleText: string;
  alternateCostId?: unknown;
  card?: any;
  options?: any;
}) {
  if (!choseKicker(args.alternateCostId, args.card, args.options)) return null;
  return parseKickerNonManaCost(args.oracleText);
}

export function queueKickerReturnCost(args: {
  game: any;
  gameId: string;
  playerId: string;
  cardId: string;
  cardName: string;
  cardInHand: any;
  cardForCast?: any;
  effectId: string;
  additionalCost: any;
  selectedFaceIndex?: number;
  castSourceZone?: string;
  chosenXValue?: number;
  options?: any;
  isFreeCast?: boolean;
  bypassExilePermissionCheck?: boolean;
  ignoreTimingRestrictions?: boolean;
  onError?: (error: { code: string; message: string }) => void;
}): any | null {
  const cost = args.additionalCost;
  const filter = String(cost?.filter || 'creature').toLowerCase();
  const amount = Math.max(1, Number(cost?.amount || 1));
  const pool = ((args.game.state?.battlefield || []) as any[]).filter((p) => {
    if (!p || p.phasedOut === true || String(p.controller || '') !== String(args.playerId)) return false;
    const typeLine = String(p.card?.type_line || p.type_line || '').toLowerCase();
    return filter === 'permanent' || typeLine.split(/[^a-z]+/).includes(filter);
  });
  if (pool.length < amount) {
    if (args.game.state?.pendingSpellCasts) delete args.game.state.pendingSpellCasts[args.effectId];
    args.onError?.({
      code: 'CANNOT_PAY_COST',
      message: "Cannot cast " + args.cardName + ": You need to return " + amount + " " + filter
        + " you control to its owner's hand.",
    });
    return null;
  }
  const image = args.cardForCast?.image_uris?.small || args.cardForCast?.image_uris?.normal
    || args.cardInHand?.image_uris?.small || args.cardInHand?.image_uris?.normal;
  return ResolutionQueueManager.addStep(args.gameId, {
    type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
    playerId: args.playerId as any,
    sourceId: args.effectId,
    sourceName: args.cardName,
    sourceImage: image,
    description: "As an additional cost to kick " + args.cardName + ", return " + amount + " " + filter
      + " you control to its owner's hand.",
    mandatory: true,
    cancellable: true,
    cardId: args.cardId,
    cardName: args.cardName,
    costType: 'return',
    amount,
    filter,
    kickerReturnCreature: filter === 'creature',
    title: "Return " + filter + " to hand to kick " + args.cardName,
    imageUrl: image,
    availableTargets: pool.map((p: any) => ({
      id: p.id,
      name: p.card?.name || 'Unknown',
      imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
      typeLine: p.card?.type_line,
    })),
    castSpellFromHandArgs: {
      cardId: args.cardId,
      faceIndex: args.selectedFaceIndex,
      fromZone: args.castSourceZone,
      xValue: args.chosenXValue,
      alternateCostId: args.options?.forcedAlternateCostId || 'kicker',
      castWithoutPayingManaCost: args.isFreeCast,
      bypassExilePermissionCheck: args.bypassExilePermissionCheck,
      ignoreTimingRestrictions: args.ignoreTimingRestrictions,
      skipPriorityCheck: true,
    },
  } as any);
}

export function queueRequestCastKickerReturnCost(args: any, socket: any): boolean {
  if (!args.additionalCost || args.additionalCost.type !== 'return') return false;
  const step = queueKickerReturnCost({ ...args, onError: (error) => socket.emit('error', error) });
  if (step) {
    persistQueuedSpellCastStepContinuation(args.gameId, args.game, {
      playerId: args.playerId,
      cardId: args.cardId,
      effectId: args.effectId,
      pendingSpellCast: { ...(args.game.state?.pendingSpellCasts?.[args.effectId] || {}) },
      queuedResolutionStep: { ...(step as any) },
    });
  }
  return true;
}
