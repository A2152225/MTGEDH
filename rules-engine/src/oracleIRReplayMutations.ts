import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { nextTurnNumberForPlayer } from './goadNextTurn';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { arrivalPermanentState } from './oracleIRReplayArrivalState';

export type EffectProgramCardZone = 'hand' | 'library' | 'graveyard' | 'exile' | 'battlefield' | 'stack';

export type OracleIRReplayMutation =
  | {
      readonly kind: 'setStackEntryCounters';
      readonly stackItemId: string;
      readonly counters: Readonly<Record<string, number>>;
    }
  | { readonly kind: 'mill'; readonly playerId: PlayerID; readonly count: number; readonly cardIds?: readonly string[] }
  | {
      readonly kind: 'drawCards';
      readonly playerId: PlayerID;
      readonly count: number;
      readonly drawnCardIds?: readonly string[];
    }
  | {
      readonly kind: 'shuffleLibrary';
      readonly playerId: PlayerID;
      readonly shuffledLibraryIds: readonly string[];
    }
  | { readonly kind: 'adjustLife'; readonly playerId: PlayerID; readonly delta: number }
  | {
      readonly kind: 'createToken';
      readonly controllerId: PlayerID;
      readonly tokenData: {
        readonly id: string;
        readonly name: string;
        readonly typeLine: string;
        readonly power?: number;
        readonly toughness?: number;
        readonly colors: readonly string[];
        readonly abilities: readonly string[];
        readonly hasHaste: boolean;
        /** The token entered tapped (Powerstone, Treasure from "tapped" clauses). */
        readonly tapped?: boolean;
        /** Except-copy grants (Helm haste) shown as ability badges. Not printed keywords. */
        readonly grantedAbilities?: readonly string[];
        /** CR 707.2 as-enters choices (Morophon type, etc.) */
        readonly chosenCreatureType?: string;
        readonly chosenColor?: string;
        readonly chosenCardName?: string;
        readonly chosenPlayer?: string;
        readonly copiedFromPermanentId?: string;
        readonly isCopyToken?: boolean;
        readonly oracleText?: string;
      };
    }
  | {
      readonly kind: 'discardEffect';
      readonly playerId: PlayerID;
      readonly cardIds: readonly string[];
      readonly destination: 'graveyard' | 'exile';
    }
  | {
      readonly kind: 'putCardFromHandOntoBattlefield';
      readonly playerId: PlayerID;
      readonly cardId: string;
      readonly permanentId: string;
      readonly card: unknown;
      readonly tappedAndAttacking?: boolean;
      /** The permanent entered tapped (put onto the battlefield tapped). */
      readonly tapped?: boolean;
    }
  | {
      readonly kind: 'effectProgramZoneMove';
      readonly playerId: PlayerID;
      readonly fromPlayerId: PlayerID;
      readonly cardId: string;
      readonly fromZone: EffectProgramCardZone;
      readonly toZone: EffectProgramCardZone;
      readonly card: unknown;
      readonly permanentId?: string;
      readonly fromPermanentId?: string;
      readonly libraryPlacement?: 'top' | 'bottom';
      /** Stack object id when fromZone is stack (card id and stack item id differ). */
      readonly stackItemId?: string;
      /** Replay of an already-resolved destroy. Do not re-fire graveyard-from-anywhere triggers per permanent. */
      readonly skipGraveyardEntryTriggers?: boolean;
      /** Save the final destination of a simultaneous removal, not its proposal. */
      readonly committedRemoval?: 'sacrifice' | 'destroy' | 'move';
      /** State the new permanent entered with (tapped, face-down, printed-stat overrides); see oracleIRReplayZoneDepartures.ts. */
      readonly arrivalPermanent?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: 'exilePermanent';
      readonly permanentId: string;
      readonly sourcePermanentId?: string;
      readonly sourceName?: string;
    }
  | {
      readonly kind: 'goad';
      readonly permanentId: string;
      readonly goaderId: PlayerID;
      readonly expiryTurn?: number;
    }
  | { readonly kind: 'grantSkipNextTurn'; readonly effect: unknown }
  | { readonly kind: 'grantSkipNextCombat'; readonly effect: unknown }
  | { readonly kind: 'grantSkipNextUntap'; readonly playerIds: readonly PlayerID[] }
  | { readonly kind: 'grantExtraTurn'; readonly effect: unknown }
  | { readonly kind: 'setPlayerHasLost'; readonly playerId: PlayerID; readonly winner?: PlayerID }
  | { readonly kind: 'setDayNight'; readonly to: 'day' | 'night'; readonly from?: 'day' | 'night' }
  | { readonly kind: 'createEmblem'; readonly playerId: PlayerID; readonly emblem: unknown }
  | {
      /** Countered stack object. `cease` removes an ability or a copied spell with no zone. */
      readonly kind: 'counterStackObject';
      readonly stackItemId: string;
      readonly ownerId: PlayerID;
      readonly destination: 'graveyard' | 'exile' | 'cease';
      readonly wasSpell: boolean;
      readonly card?: unknown;
    };

function normalizeReplayZone(value: unknown): EffectProgramCardZone | null {
  const zone = String(value || '').trim().toLowerCase();
  if (zone === 'hand' || zone === 'library' || zone === 'graveyard' || zone === 'exile' || zone === 'battlefield' || zone === 'stack') {
    return zone;
  }
  return null;
}

function readGrantedAbilityTexts(permanent: any): string[] {
  const raw = Array.isArray(permanent?.grantedAbilities) ? permanent.grantedAbilities : [];
  const out: string[] = [];
  for (const entry of raw) {
    const text = typeof entry === 'string'
      ? entry.trim()
      : String(entry?.ability || entry?.keyword || entry?.name || '').trim();
    if (!text) continue;
    if (out.some((existing) => existing.toLowerCase() === text.toLowerCase())) continue;
    out.push(text);
  }
  return out;
}

function listsExactHaste(values: readonly string[]): boolean {
  return values.some((value) => String(value || '').trim().toLowerCase() === 'haste');
}

function parsePt(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function inferMoveZoneSourceFromWhat(step: Extract<OracleEffectStep, { kind: 'move_zone' }>): EffectProgramCardZone | null {
  const text = String((step.what as any)?.text || (step.what as any)?.raw || step.raw || '').trim().toLowerCase();
  if (!text) return null;
  if (/\bfrom (?:your |the |their |target(?: player'?s| opponent'?s)? |an opponent'?s )?library\b/.test(text)) return 'library';
  if (/\bfrom (?:your |the |their |target(?: player'?s| opponent'?s)? |an opponent'?s )?hand\b/.test(text)) return 'hand';
  if (/\bin (?:your |their |target(?: player'?s| opponent'?s)? )?hand\b/.test(text)) return 'hand';
  if (/\bfrom (?:your |the |their |target(?: player'?s| opponent'?s)? |an opponent'?s )?graveyard\b/.test(text)) return 'graveyard';
  if (/\bfrom (?:your |the |their |target(?: player'?s| opponent'?s)? |an opponent'?s )?exile\b/.test(text)) return 'exile';
  if (/\bfrom (?:your |the |their |target(?: player'?s| opponent'?s)? |an opponent'?s )?battlefield\b/.test(text)) return 'battlefield';
  if (/\bfrom the top of (?:your |their |target(?: player'?s| opponent'?s)? )?library\b/.test(text)) return 'library';
  return null;
}

function resolveMoveZoneDestination(step: Extract<OracleEffectStep, { kind: 'move_zone' }>): EffectProgramCardZone | null {
  const direct = normalizeReplayZone(step.to);
  if (direct) return direct;
  const toRaw = String(step.toRaw || '').trim().toLowerCase();
  if (toRaw.includes('graveyard')) return 'graveyard';
  if (toRaw.includes('hand')) return 'hand';
  if (toRaw.includes('library')) return 'library';
  if (toRaw.includes('exile')) return 'exile';
  if (toRaw.includes('battlefield')) return 'battlefield';
  return null;
}

function findPlayerHoldingCard(state: GameState, cardId: string, zone: EffectProgramCardZone): string {
  if (zone !== 'hand' && zone !== 'graveyard' && zone !== 'exile' && zone !== 'library') return '';
  for (const player of (state.players || []) as any[]) {
    const playerId = String(player?.id || '').trim();
    if (!playerId) continue;
    if (readPlayerZoneCards(state, playerId as PlayerID, player, zone).some((entry: any) => String(entry?.id || '').trim() === cardId)) return playerId;
  }
  return '';
}

function resolveCardOwnerId(card: any, fallbackPlayerId: PlayerID): PlayerID {
  return String(card?.owner || card?.ownerId || card?.controller || card?.controllerId || fallbackPlayerId || '').trim() as PlayerID;
}

export function buildMoveZoneReplayMutations(args: {
  readonly step?: Extract<OracleEffectStep, { kind: 'move_zone' }>;
  readonly fromZone?: EffectProgramCardZone;
  readonly toZone?: EffectProgramCardZone;
  readonly movedCards?: readonly any[];
  readonly movedPermanentIds?: readonly string[];
  readonly state: GameState;
  readonly ctx: OracleIRExecutionContext;
}): OracleIRReplayMutation[] {
  const stepFromZone = args.fromZone ?? (args.step ? inferMoveZoneSourceFromWhat(args.step) : null);
  const toZone = args.toZone ?? (args.step ? resolveMoveZoneDestination(args.step) : null);
  if (!toZone) return [];

  const movedCards = Array.isArray(args.movedCards) ? args.movedCards : [];
  if (movedCards.length === 0) return [];
  // "Return it to the battlefield" names no source zone. Each moved card still carries the zone it
  // left, so use that when it differs from the destination (a stamp equal to the destination is
  // ambiguous and is not trusted).
  const cardOwnFromZone = (card: any): EffectProgramCardZone | null => {
    const own = normalizeReplayZone(card?.zone);
    return own && own !== toZone ? own : null;
  };
  if (!stepFromZone && !movedCards.every((card) => cardOwnFromZone(card))) return [];

  const step = args.step;
  const permanentIds = Array.isArray(args.movedPermanentIds)
    ? args.movedPermanentIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const controllerId = step
    ? resolvePlayers(args.state, step.battlefieldController || { kind: 'you' }, args.ctx)[0] || args.ctx.controllerId
    : args.ctx.controllerId;
  const mutations: OracleIRReplayMutation[] = [];

  movedCards.forEach((card, index) => {
    const cardId = String(card?.id || '').trim();
    if (!cardId) return;
    const fromZone = (stepFromZone ?? cardOwnFromZone(card)) as EffectProgramCardZone;

    // A card with no owner stamp (graveyard and exile cards often carry none) belongs to the player whose zone it landed in;
    // falling back to the controller moved another player's card out of the wrong zone on replay.
    const explicitOwnerId = String(card?.owner || card?.ownerId || '').trim();
    const fromPlayerId = (explicitOwnerId
      || findPlayerHoldingCard(args.state, cardId, toZone)
      || resolveCardOwnerId(card, args.ctx.controllerId)) as PlayerID;
    const playerId = toZone === 'battlefield'
      ? (permanentIds[index]
        ? String((args.state.battlefield || []).find((perm: any) => String(perm?.id || '') === permanentIds[index])?.controller || controllerId).trim() as PlayerID
        : controllerId)
      : fromPlayerId;

    if (fromZone === 'hand' && toZone === 'battlefield') {
      const permanentId = permanentIds[index] || cardId;
      const permanent = (args.state.battlefield || []).find((entry: any) => String(entry?.id || '') === permanentId);
      mutations.push({
        kind: 'putCardFromHandOntoBattlefield',
        playerId: fromPlayerId,
        cardId,
        permanentId,
        card,
        tappedAndAttacking: permanent?.isAttacking === true,
        ...(permanent?.tapped === true ? { tapped: true } : {}),
      });
      return;
    }

    if (fromZone === 'hand' && toZone === 'graveyard') {
      mutations.push({
        kind: 'discardEffect',
        playerId: fromPlayerId,
        cardIds: [cardId],
        destination: 'graveyard',
      });
      return;
    }

    mutations.push({
      kind: 'effectProgramZoneMove',
      playerId,
      fromPlayerId,
      cardId,
      fromZone,
      toZone,
      card,
      ...(toZone === 'battlefield' && permanentIds[index] ? { permanentId: permanentIds[index] } : {}),
      ...(toZone === 'battlefield' && permanentIds[index]
        ? arrivalPermanentState((args.state.battlefield || []).find((perm: any) => String(perm?.id || '') === permanentIds[index]))
        : {}),
      ...(fromZone === 'battlefield' && permanentIds[index] ? { fromPermanentId: permanentIds[index] } : {}),
      ...(fromZone === 'stack'
        ? (() => {
            const stackItemId = String((card as any)?.copiedFromStackItemId || (card as any)?.stackItemId || '').trim();
            return stackItemId ? { stackItemId } : {};
          })()
        : {}),
      ...(toZone === 'library' && step
        ? (() => {
            const toRaw = String(step.toRaw || '').trim().toLowerCase();
            const raw = String(step.raw || '').trim().toLowerCase();
            if (step.libraryPlacement === 'top' || step.libraryPlacement === 'bottom') {
              return { libraryPlacement: step.libraryPlacement };
            }
            // "top or bottom" collapses to top, same as getLibraryPlacement, so the live placement and the saved one agree.
            const hasTop = /\btop\b/i.test(toRaw) || /\bon top\b/i.test(raw);
            const hasBottom = /\bbottom\b/i.test(toRaw) || /\bon the bottom\b/i.test(raw);
            if (hasTop && hasBottom) return { libraryPlacement: 'top' as const };
            if (hasBottom) {
              return { libraryPlacement: 'bottom' as const };
            }
            if (/\btop\b/i.test(toRaw) || /\bon top\b/i.test(raw)) {
              return { libraryPlacement: 'top' as const };
            }
            return {};
          })()
        : {}),
    });
  });

  return mutations;
}

export function buildCreateTokenReplayMutations(
  state: GameState,
  createdTokenIds: readonly string[] | undefined,
): OracleIRReplayMutation[] {
  if (!Array.isArray(createdTokenIds) || createdTokenIds.length === 0) return [];

  const battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
  const mutations: OracleIRReplayMutation[] = [];

  for (const tokenId of createdTokenIds) {
    const permanentId = String(tokenId || '').trim();
    if (!permanentId) continue;

    const permanent = battlefield.find((entry: any) => String(entry?.id || '') === permanentId);
    if (!permanent || (permanent as any).isToken !== true) continue;

    const card = (permanent as any).card || permanent;
    const keywords = Array.isArray(card?.keywords) ? card.keywords : [];
    const chosenCreatureType = String(
      (permanent as any).chosenCreatureType || card?.chosenCreatureType || '',
    ).trim();
    const chosenColor = String((permanent as any).chosenColor || card?.chosenColor || '').trim();
    const chosenCardName = String((permanent as any).chosenCardName || card?.chosenCardName || '').trim();
    const chosenPlayer = String((permanent as any).chosenPlayer || card?.chosenPlayer || '').trim();
    const copiedFromPermanentId = String((permanent as any).copiedFromPermanentId || '').trim();
    const oracleText = String(card?.oracle_text || '').trim();
    const grantedAbilities = readGrantedAbilityTexts(permanent);
    const keywordTexts = keywords.map((keyword: unknown) => String(keyword || ''));
    mutations.push({
      kind: 'createToken',
      controllerId: String((permanent as any).controller || '').trim() as PlayerID,
      tokenData: {
        id: permanentId,
        name: String(card?.name || 'Token'),
        typeLine: String(card?.type_line || 'Token'),
        power: parsePt((permanent as any).basePower ?? card?.power),
        toughness: parsePt((permanent as any).baseToughness ?? card?.toughness),
        colors: Array.isArray(card?.colors) ? [...card.colors] : [],
        abilities: keywordTexts,
        hasHaste: listsExactHaste(keywordTexts) || listsExactHaste(grantedAbilities),
        ...((permanent as any).tapped === true ? { tapped: true } : {}),
        ...(grantedAbilities.length > 0 ? { grantedAbilities } : {}),
        ...(chosenCreatureType ? { chosenCreatureType } : {}),
        ...(chosenColor ? { chosenColor } : {}),
        ...(chosenCardName ? { chosenCardName } : {}),
        ...(chosenPlayer ? { chosenPlayer } : {}),
        ...(copiedFromPermanentId ? { copiedFromPermanentId } : {}),
        ...((permanent as any).isCopyToken || (permanent as any).isCopyOfPrintedCard || copiedFromPermanentId
          ? { isCopyToken: true }
          : {}),
        ...(oracleText ? { oracleText } : {}),
      },
    });
  }

  return mutations;
}

function collectDiscardReplayMutations(
  step: Extract<OracleEffectStep, { kind: 'discard' }>,
  appliedResult: Record<string, unknown>,
  state: GameState,
  ctx: OracleIRExecutionContext,
): OracleIRReplayMutation[] {
  const cards = Array.isArray(appliedResult.lastDiscardedCards) ? appliedResult.lastDiscardedCards as any[] : [];
  if (cards.length === 0) return [];

  const destination = /\bexile\b/i.test(String(step.raw || '')) ? 'exile' : 'graveyard';
  return buildDiscardEffectReplayMutationsFromCards(cards, destination, {
    fallbackPlayerId: resolvePlayers(state, step.who, ctx)[0] || ctx.controllerId,
  });
}

/**
 * Group discarded cards into per-player discardEffect replay mutations.
 * Prefer discardedByPlayerId, then ownerId/owner (server-bridge stamps), then fallback.
 */
export function buildDiscardEffectReplayMutationsFromCards(
  cards: readonly any[],
  destination: 'graveyard' | 'exile' = 'graveyard',
  options?: { fallbackPlayerId?: PlayerID },
): OracleIRReplayMutation[] {
  if (!Array.isArray(cards) || cards.length === 0) return [];

  const byPlayer = new Map<PlayerID, string[]>();
  const fallback = String(options?.fallbackPlayerId || '').trim() as PlayerID;

  for (const card of cards) {
    const cardId = String(card?.id || '').trim();
    if (!cardId) continue;
    const playerId = (
      String(card?.discardedByPlayerId || '').trim()
      || String(card?.ownerId || '').trim()
      || String(card?.owner || '').trim()
      || fallback
    ) as PlayerID;
    if (!playerId) continue;
    const list = byPlayer.get(playerId) || [];
    list.push(cardId);
    byPlayer.set(playerId, list);
  }

  return [...byPlayer.entries()]
    .filter(([, cardIds]) => cardIds.length > 0)
    .map(([playerId, cardIds]) => ({
      kind: 'discardEffect' as const,
      playerId,
      cardIds,
      destination,
    }));
}

function collectMoveZoneReplayMutations(
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  appliedResult: Record<string, unknown>,
  state: GameState,
  ctx: OracleIRExecutionContext,
): OracleIRReplayMutation[] {
  return buildMoveZoneReplayMutations({
    step,
    fromZone: normalizeReplayZone((appliedResult as any).fromZone) ?? undefined,
    toZone: normalizeReplayZone((appliedResult as any).toZone) ?? undefined,
    movedCards: Array.isArray(appliedResult.lastMovedCards) ? appliedResult.lastMovedCards as any[] : [],
    movedPermanentIds: Array.isArray(appliedResult.lastMovedBattlefieldPermanentIds)
      ? appliedResult.lastMovedBattlefieldPermanentIds as string[]
      : [],
    state,
    ctx,
  });
}

function collectGoadReplayMutations(
  appliedResult: Record<string, unknown>,
  state: GameState,
  ctx: OracleIRExecutionContext,
): OracleIRReplayMutation[] {
  const goaderId = String(ctx.controllerId || '').trim() as PlayerID;
  if (!goaderId) return [];

  const creatures = Array.isArray(appliedResult.lastGoadedCreatures)
    ? (appliedResult.lastGoadedCreatures as readonly any[])
    : [];
  if (creatures.length === 0) return [];

  return creatures.flatMap((permanent) => {
    const permanentId = String((permanent as any)?.id || '').trim();
    if (!permanentId) return [];
    const until = (permanent as any)?.goadedUntil?.[goaderId];
    // Goad lasts until the goader's next turn; derive it the same way the executor does when the
    // goaded snapshot doesn't carry goadedUntil.
    const expiryTurn = typeof until === 'number' && Number.isFinite(until)
      ? until
      : nextTurnNumberForPlayer(state, goaderId) || undefined;
    return [{
      kind: 'goad' as const,
      permanentId,
      goaderId,
      ...(expiryTurn !== undefined ? { expiryTurn } : {}),
    }];
  });
}

function collectExileReplayMutations(
  appliedResult: Record<string, unknown>,
  ctx: OracleIRExecutionContext,
): OracleIRReplayMutation[] {
  const permanentIds = Array.from(new Set(
    [
      ...(Array.isArray(appliedResult.lastExiledBattlefieldPermanentIds)
        ? appliedResult.lastExiledBattlefieldPermanentIds as readonly string[]
        : []),
      ...(Array.isArray(appliedResult.lastMovedBattlefieldPermanentIds)
        ? appliedResult.lastMovedBattlefieldPermanentIds as readonly string[]
        : []),
    ]
      .map((id) => String(id || '').trim())
      .filter(Boolean),
  ));
  if (permanentIds.length === 0) return [];

  const sourcePermanentId = String(ctx.sourceId || '').trim() || undefined;
  const sourceName = String(ctx.sourceName || '').trim() || undefined;

  return permanentIds.map((permanentId) => ({
    kind: 'exilePermanent' as const,
    permanentId,
    ...(sourcePermanentId ? { sourcePermanentId } : {}),
    ...(sourceName ? { sourceName } : {}),
  }));
}

/**
 * Cards and tokens that left the battlefield to a destroy or sacrifice effect.
 * With a committed state, follow destination replacements, not just intent.
 * Undo replays these zone moves; a controller-null patch is not a removal.
 */
export function buildBattlefieldRemovalReplayMutations(
  permanents: readonly any[],
  commit?: { before: GameState; after: GameState; action: 'sacrifice' | 'destroy' | 'move' },
): OracleIRReplayMutation[] {
  const mutations: OracleIRReplayMutation[] = [];
  for (const perm of permanents) {
    const fromPermanentId = String(perm?.id || '').trim();
    if (!fromPermanentId) continue;
    const rawCard = perm?.card && typeof perm.card === 'object' && !Array.isArray(perm.card)
      ? perm.card
      : null;
    const owner = String(
      perm?.owner || perm?.ownerId || rawCard?.owner || rawCard?.ownerId || perm?.controller || perm?.controllerId || '',
    ).trim();
    if (!owner) continue;
    const isToken = perm?.isToken === true || rawCard?.isToken === true;
    const cardId = String(rawCard?.id || fromPermanentId);
    let toZone: EffectProgramCardZone = 'graveyard';
    let movedCard;
    if (commit && !isToken) {
      const before = commit.before.players.find(entry => entry.id === owner);
      const after = commit.after.players.find(entry => entry.id === owner);
      // Only inspect objects this commit added, including library-top inserts
      // (Plow Under). The removal bridge usually appends, but library top does not.
      for (const zone of ['graveyard', 'exile', 'hand', 'library'] as const) {
        const beforeIds = new Set((before?.[zone] || []).map((entry: any) => String(entry?.id || '').trim()).filter(Boolean));
        movedCard = (after?.[zone] || []).find((entry: any) => {
          const id = String(entry?.id || '').trim();
          return id === cardId && !beforeIds.has(id);
        });
        if (movedCard) {
          toZone = zone;
          break;
        }
      }
    }
    const card = {
      ...(movedCard ?? rawCard ?? { id: fromPermanentId, name: String(perm?.name || 'Permanent') }),
      zone: toZone,
      ...(isToken ? { isToken: true } : {}),
    };
    mutations.push({
      kind: 'effectProgramZoneMove',
      playerId: owner as PlayerID,
      fromPlayerId: owner as PlayerID,
      cardId,
      fromZone: 'battlefield',
      toZone,
      card,
      fromPermanentId,
      skipGraveyardEntryTriggers: true,
      ...(commit ? { committedRemoval: commit.action } : {}),
      ...(toZone === 'library'
        ? {
            libraryPlacement: String(((commit?.after.players.find(entry => entry.id === owner) as any)?.library || [])[0]?.id || '') === cardId
              ? 'top' as const
              : 'bottom' as const,
          }
        : {}),
    });
  }
  return mutations;
}

export function buildBattlefieldDestroyReplayMutations(
  permanents: readonly unknown[], commit?: { before: GameState; after: GameState },
) {
  return buildBattlefieldRemovalReplayMutations(permanents, commit && { ...commit, action: 'destroy' });
}

export function collectReplayMutationsFromAppliedStep(
  step: OracleEffectStep,
  appliedResult: Record<string, unknown>,
  state: GameState,
  ctx: OracleIRExecutionContext,
): OracleIRReplayMutation[] {
  if (Array.isArray(appliedResult.replayMutations) && appliedResult.replayMutations.length > 0) {
    return appliedResult.replayMutations as OracleIRReplayMutation[];
  }

  switch (step.kind) {
    case 'create_token':
      return buildCreateTokenReplayMutations(state, appliedResult.createdTokenIds as readonly string[] | undefined);
    case 'discard':
      return collectDiscardReplayMutations(step, appliedResult, state, ctx);
    case 'move_zone':
      return collectMoveZoneReplayMutations(step, appliedResult, state, ctx);
    case 'exile':
      return collectExileReplayMutations(appliedResult, ctx);
    case 'goad':
      return collectGoadReplayMutations(appliedResult, state, ctx);
    case 'skip_next_turn': {
      const effects = Array.isArray((appliedResult.state as any)?.skipNextTurnEffects)
        ? (appliedResult.state as any).skipNextTurnEffects
        : [];
      const last = effects[effects.length - 1];
      return last ? [{ kind: 'grantSkipNextTurn' as const, effect: last }] : [];
    }
    case 'take_extra_turn': {
      const extraTurns = Array.isArray((appliedResult.state as any)?.extraTurns)
        ? (appliedResult.state as any).extraTurns
        : [];
      const last = extraTurns[0];
      return last ? [{ kind: 'grantExtraTurn' as const, effect: last }] : [];
    }
    case 'skip_next_combat_phase': {
      const effects = Array.isArray((appliedResult.state as any)?.skipNextCombatPhaseEffects)
        ? (appliedResult.state as any).skipNextCombatPhaseEffects
        : [];
      const last = effects[effects.length - 1];
      return last ? [{ kind: 'grantSkipNextCombat' as const, effect: last }] : [];
    }
    case 'skip_next_untap': {
      const flags = (appliedResult.state as any)?.skipNextUntapStepByPlayer;
      if (!flags || typeof flags !== 'object') return [];
      const playerIds = Object.keys(flags).filter((id) => flags[id] === true) as PlayerID[];
      return playerIds.length > 0 ? [{ kind: 'grantSkipNextUntap' as const, playerIds }] : [];
    }
    case 'lose_game': {
      const beforeLost = new Set(
        ((state.players || []) as any[])
          .filter((player) => player?.hasLost)
          .map((player) => String(player?.id || '').trim())
          .filter(Boolean),
      );
      const losers = ((appliedResult.state as any)?.players || []).filter((player: any) =>
        player?.hasLost && !beforeLost.has(String(player?.id || '').trim()),
      );
      if (losers.length === 0) return [];
      const winner = (appliedResult.state as any)?.winner
        ? { winner: String((appliedResult.state as any).winner) as PlayerID }
        : {};
      return losers.map((loser: any) => ({
        kind: 'setPlayerHasLost' as const,
        playerId: String(loser.id) as PlayerID,
        ...winner,
      }));
    }
    case 'create_emblem': {
      const players = ((appliedResult.state as any)?.players || []) as any[];
      const mutations: OracleIRReplayMutation[] = [];
      for (const player of players) {
        const emblems = Array.isArray(player?.emblems) ? player.emblems : [];
        if (emblems.length === 0) continue;
        mutations.push({ kind: 'createEmblem', playerId: String(player.id) as PlayerID, emblem: emblems[emblems.length - 1] });
      }
      return mutations.slice(-1);
    }
    default:
      return [];
  }
}

export function mergeReplayMutations(
  base: readonly OracleIRReplayMutation[],
  next: readonly OracleIRReplayMutation[],
): OracleIRReplayMutation[] {
  if (next.length === 0) return [...base];
  if (base.length === 0) return [...next];
  return [...base, ...next];
}
