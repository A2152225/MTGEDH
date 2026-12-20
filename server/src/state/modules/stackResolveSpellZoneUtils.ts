import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { appendEvent } from '../../db/index.js';
import { spellHasGrantedRebound } from './spellReboundGrant.js';
import { debug, debugWarn } from '../../utils/debug.js';
import { normalizeOracleResolutionText } from './oracleIrSpellLegacySupplemental.js';
import { shouldExileStackCardInsteadOfGraveyard } from './stack-zone-replacements.js';
import { pushCardToPlayerGraveyardWithReplacements } from './graveyardEntryUtils.js';
import { queueInitiativeVentureTrigger, resolveVentureProgress } from './triggerVentureUtils.js';
import {
  queueResolvedSpellCopyChoice,
  shouldQueueResolvedSpellCopyChoice,
  wasSpellCastFromGraveyard,
} from './stackResolveSpellCopyChoiceUtils.js';
import { repairCardIdAwayFromZones } from './stackReplayUtils.js';
import { moveResolvedSpellBySelfMove, takeResolvingSpellSelfMove } from './stackResolveSpellSelfMove.js';
import { isOracleIrSpellPrimaryEnabled } from './oracleIrFeatureFlags.js';
import { applyOracleIRStepsOnServer } from './oracleIrServerZoneSync-handlers/oracleIrServerApplyOnServer.js';
import { collectSpellResolutionEffectSteps } from './trigger-runtime-wiring.js';
import { buildOracleIRExecutionContext } from '../../../../rules-engine/src/oracleIRExecutor.js';
import { withoutCastFromGraveyardGrant } from './castFromAnyGraveyard.js';

type ResolvedInstantOrSorceryDestination = 'graveyard' | 'exile' | 'library' | 'hand' | 'ceased';

export function persistMoveResolvedInstantOrSorceryEvent(
  ctx: GameContext,
  options: {
    controller: PlayerID;
    card: any;
    destination: ResolvedInstantOrSorceryDestination;
    stackItemId?: string;
    libraryPosition?: 'top' | 'bottom' | 'shuffle';
    /** CR 400.3: owner whose graveyard/exile received the card when it differs from the controller. */
    zoneOwner?: PlayerID;
  },
): void {
  if ((ctx as any).isReplaying) return;

  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return;

  const cardId = String(options.card?.id || '').trim();
  if (!cardId) return;

  try {
    // Prefer the live game seq so replay ordering matches surrounding events.
    // Previously this often persisted as seq=0 during Oracle IR resolution, which
    // made reconnect/replay miss the graveyard move.
    if (typeof (ctx as any).bumpSeq === 'function') {
      (ctx as any).bumpSeq();
    }
    const seq = Number(
      (ctx as any).seq
      ?? (ctx as any).game?.seq
      ?? (ctx.state as any)?.seq
      ?? 0,
    );
    appendEvent(
      gameId,
      seq,
      'moveResolvedInstantOrSorcery',
      {
        controller: options.controller,
        playerId: options.controller,
        cardId,
        destination: options.destination,
        ...(options.stackItemId ? { stackItemId: options.stackItemId } : {}),
        ...(options.libraryPosition ? { libraryPosition: options.libraryPosition } : {}),
        ...(options.zoneOwner && String(options.zoneOwner) !== String(options.controller) ? { zoneOwner: options.zoneOwner } : {}),
        card: { ...options.card },
      },
    );
  } catch (err) {
    debugWarn(1, '[moveResolvedInstantOrSorcery] appendEvent failed:', err);
  }
}

function isWinIfCastSameNameThisGameFamily(oracleText: string): boolean {
  const normalized = String(oracleText || '').replace(/\s+/g, ' ').trim();
  return /if this spell was cast from your hand and you've cast another spell named .+ this game,\s*you win the game/i.test(normalized)
    && /seventh from the top/i.test(normalized);
}

export function tryResolveApproachOfTheSecondSunAfterEffects(
  ctx: GameContext,
  options: {
    controller: PlayerID;
    card: any;
    effectiveCard: any;
    oracleTextLower: string;
    oracleText?: string;
    item?: any;
  },
): boolean {
  // IR primary owns win-if-cast-same-name-this-game (win or otherwise seventh+life).
  if (isOracleIrSpellPrimaryEnabled()) {
    return false;
  }

  const oracleText = String(options.oracleText || options.oracleTextLower || '').trim();
  if (!isWinIfCastSameNameThisGameFamily(oracleText) && !isWinIfCastSameNameThisGameFamily(options.oracleTextLower)) {
    return false;
  }

  const spellName = String(options.effectiveCard?.name || options.card?.name || 'spell');
  const sourceId = String(options.item?.id || options.card?.id || options.effectiveCard?.id || '').trim();
  const state = (ctx as any).state;
  const stack = Array.isArray(state?.stack) ? state.stack : [];
  const alreadyOnStack = sourceId
    && stack.some((entry: any) => String(entry?.id || '') === sourceId || String(entry?.card?.id || '') === sourceId);
  if (!alreadyOnStack && options.card) {
    state.stack = [
      ...stack,
      {
        id: sourceId || options.card.id,
        controller: options.controller,
        owner: options.controller,
        card: options.card,
      },
    ];
  }

  const steps = collectSpellResolutionEffectSteps(oracleText, spellName);
  if (steps.length === 0) return false;

  const castFromGraveyard = wasSpellCastFromGraveyard(options.item);
  const irCtx = buildOracleIRExecutionContext({
    controllerId: options.controller,
    sourceId,
    sourceName: spellName,
    sourceObjectType: 'spell',
    ...(castFromGraveyard ? { castFromZone: 'graveyard' as const } : { castFromZone: 'hand' as const }),
  });
  const result = applyOracleIRStepsOnServer(
    ctx,
    state,
    steps,
    irCtx,
    { allowOptional: true },
    {
      controller: options.controller,
      oracleText,
    },
  );
  return (result.appliedSteps || []).length > 0;
}

export function applyResolvedInstantSorceryInitiativeVentureRiders(
  ctx: GameContext,
  options: {
    controller: PlayerID;
    effectiveCard: any;
    item: any;
    card: any;
    oracleTextLower: string;
  },
): void {
  const state = (ctx as any).state;
  const controller = options.controller;
  const effectiveCard = options.effectiveCard;
  const item = options.item;
  const card = options.card;
  const oracleTextLower = String(options.oracleTextLower || '');

  const spellSourceId = String(item?.id || card?.id || '').trim();
  if (oracleTextLower.includes('take the initiative') || oracleTextLower.includes('you take the initiative')) {
    (state as any).initiative = controller;
    const alreadyQueued = (Array.isArray((state as any).stack) ? (state as any).stack : []).some(
      (entry: any) => entry?.initiativeVentureTrigger === true && String(entry?.controller || '') === String(controller),
    );
    if (!alreadyQueued) {
      queueInitiativeVentureTrigger(ctx, controller, spellSourceId);
    }
  } else if (oracleTextLower.includes('venture into undercity')) {
    resolveVentureProgress(ctx, controller, effectiveCard?.name || 'Spell', spellSourceId, 'undercity');
  } else if (oracleTextLower.includes('venture into the dungeon')) {
    resolveVentureProgress(ctx, controller, effectiveCard?.name || 'Spell', spellSourceId, 'dungeon');
  }
}

export function finalizeResolvedInstantOrSorceryResolution(
  ctx: GameContext,
  options: {
    controller: PlayerID;
    card: any;
    effectiveCard: any;
    item: any;
    oracleText: string;
    oracleTextLower: string;
  },
): boolean {
  if (tryResolveApproachOfTheSecondSunAfterEffects(ctx, options)) {
    return true;
  }

  if (shouldQueueResolvedSpellCopyChoice(options.item, options.oracleText, ctx)) {
    queueResolvedSpellCopyChoice(
      ctx,
      options.item,
      options.controller,
      String(options.effectiveCard?.name || options.card?.name || 'Spell').trim() || 'Spell',
    );
  }

  moveResolvedInstantOrSorceryAfterResolution(ctx, options);
  applyResolvedInstantSorceryInitiativeVentureRiders(ctx, options);
  return false;
}

export function moveResolvedInstantOrSorceryAfterResolution(
  ctx: GameContext,
  options: {
    controller: PlayerID;
    card: any;
    effectiveCard: any;
    item: any;
    oracleText: string;
  },
): void {
  const state = (ctx as any).state;
  const controller = options.controller;
  const card = withoutCastFromGraveyardGrant(options.card);
  const effectiveCard = options.effectiveCard;
  const item = options.item;
  const oracleText = String(options.oracleText || '');

  const zones = state?.zones || {};
  const playerZones = zones[controller];
  if (!playerZones) return;
  // CR 400.3: a resolved spell goes to its OWNER's graveyard (or exile, via replacement),
  // e.g. a card cast from an opponent's graveyard (Halo Forager).
  const cardOwner = String(card?.owner || '').trim();
  const zoneOwner = (cardOwner && cardOwner !== String(controller) && zones[cardOwner] ? cardOwner : String(controller)) as PlayerID;
  const ownerZones = zones[zoneOwner];

  const layout = (card as any)?.layout;
  const wasAdventure = item?.castAsAdventure === true;

  const hasRebound = /\brebound\b/i.test(oracleText) || spellHasGrantedRebound(state, String(controller), effectiveCard || card); // B46 granted rebound
  const wasCastFromHand = item?.castFromHand === true || item?.source === 'hand';
  const wasCastFromRebound = item?.castFromRebound === true;
  const castWithAbility = String(
    item?.card?.castWithAbility
    || item?.castWithAbility
    || card?.castWithAbility
    || effectiveCard?.castWithAbility
    || '',
  ).trim().toLowerCase();
  const shouldExileAfterResolutionFromGraveyardAbility =
    shouldExileStackCardInsteadOfGraveyard(item)
    || item?.exileAfterResolution === true
    || item?.card?.exileAfterResolution === true
    || card?.exileAfterResolution === true
    || effectiveCard?.exileAfterResolution === true
    || ['flashback', 'jump-start', 'escape', 'disturb', 'harmonize', 'beam-me-up'].includes(castWithAbility);

  const hasParadigm = /\bparadigm\b/i.test(oracleText);
  const stateAny = state as any;
  const normalizedParadigmName = normalizeOracleResolutionText(String(card?.name || effectiveCard?.name || ''));
  const paradigmResolvedNames = (stateAny.paradigmResolvedSpellNames = stateAny.paradigmResolvedSpellNames || {});
  const controllerParadigmNames = (paradigmResolvedNames[controller] = paradigmResolvedNames[controller] || {});
  const firstParadigmResolution = Boolean(
    hasParadigm && normalizedParadigmName && controllerParadigmNames[normalizedParadigmName] !== true,
  );

  // CR 608.2n: "Exile ~" / "Shuffle ~ into its owner's library" moved the spell itself.
  // Flashback-style "exile instead" still wins (CR 702.34a), and a copy still ceases to exist.
  const selfMove = takeResolvingSpellSelfMove(state, [card?.id, effectiveCard?.id, item?.id, item?.card?.id]);
  if (selfMove && (card as any)?.ceaseOnResolution !== true && !(layout === 'adventure' && wasAdventure)
    && !shouldExileAfterResolutionFromGraveyardAbility) {
    const moved = moveResolvedSpellBySelfMove(ctx, String(controller), card, selfMove);
    const movedCardId = String(card?.id || '').trim();
    if (movedCardId) {
      const away = ['hand', 'graveyard', 'library', 'exile'].filter((zone) => zone !== moved.destination);
      repairCardIdAwayFromZones(ctx, String(controller), movedCardId, away as any);
    }
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card: moved.card,
      destination: moved.destination,
      ...(moved.libraryPosition ? { libraryPosition: moved.libraryPosition } : {}),
    });
    return;
  }

  if ((card as any)?.ceaseOnResolution === true) {
    debug(2, `[moveResolvedInstantOrSorceryAfterResolution] Copied spell ${effectiveCard?.name || 'unnamed'} ceased to exist after resolution`);
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card,
      destination: 'ceased',
      stackItemId: item?.id,
    });
    return;
  }

  if (layout === 'adventure' && wasAdventure) {
    playerZones.exile = playerZones.exile || [];
    const exiledAdventureCard = {
      ...card,
      zone: 'exile',
      onAdventure: true,
      // Legacy alias — some playability checks historically looked for adventureUsed.
      adventureUsed: true,
      adventureCaster: controller,
    };
    (playerZones.exile as any[]).push(exiledAdventureCard);
    playerZones.exileCount = (playerZones.exile as any[]).length;
    debug(2, `[moveResolvedInstantOrSorceryAfterResolution] Adventure spell ${effectiveCard?.name || 'unnamed'} resolved and exiled for ${controller}`);
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card: exiledAdventureCard,
      destination: 'exile',
    });
    return;
  }

  if (hasParadigm) {
    playerZones.exile = playerZones.exile || [];
    if (firstParadigmResolution) {
      controllerParadigmNames[normalizedParadigmName] = true;
    }
    (playerZones.exile as any[]).push({
      ...card,
      zone: 'exile',
      paradigmActive: firstParadigmResolution,
      paradigmController: controller,
      paradigmNameKey: normalizedParadigmName,
    });
    playerZones.exileCount = (playerZones.exile as any[]).length;
    debug(
      2,
      `[moveResolvedInstantOrSorceryAfterResolution] Paradigm spell ${effectiveCard?.name || 'unnamed'} exiled for ${controller}${firstParadigmResolution ? ' and activated for future precombat main phases' : ''}`,
    );
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card: {
        ...card,
        zone: 'exile',
        paradigmActive: firstParadigmResolution,
        paradigmController: controller,
        paradigmNameKey: normalizedParadigmName,
      },
      destination: 'exile',
    });
    return;
  }

  // Time Stop / Discontinuity: ending the turn exiles the resolving spell too
  // (CR 720; reminder "including this spell/card").
  const endedTheTurn = Boolean((stateAny as any)?.turnEndingEffect)
    || /\bend the turn\b/i.test(oracleText);
  if (endedTheTurn) {
    ownerZones.exile = ownerZones.exile || [];
    const alreadyExiled = (ownerZones.exile as any[]).some(
      (entry: any) => String(entry?.id || '').trim() === String(card?.id || '').trim(),
    );
    const exiledSpell = { ...card, zone: 'exile' };
    if (!alreadyExiled) (ownerZones.exile as any[]).push(exiledSpell);
    ownerZones.exileCount = (ownerZones.exile as any[]).length;
    const resolvedCardId = String(card?.id || '').trim();
    if (resolvedCardId) {
      repairCardIdAwayFromZones(ctx, String(zoneOwner), resolvedCardId, [
        'hand',
        'graveyard',
        'library',
      ]);
    }
    debug(2, `[moveResolvedInstantOrSorceryAfterResolution] End-the-turn spell ${effectiveCard?.name || 'unnamed'} exiled for ${zoneOwner}`);
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card: exiledSpell,
      destination: 'exile',
      zoneOwner,
    });
    return;
  }

  if (shouldExileAfterResolutionFromGraveyardAbility) {
    ownerZones.exile = ownerZones.exile || [];
    (ownerZones.exile as any[]).push({
      ...card,
      zone: 'exile',
    });
    ownerZones.exileCount = (ownerZones.exile as any[]).length;
    const resolvedCardId = String(card?.id || '').trim();
    if (resolvedCardId) {
      repairCardIdAwayFromZones(ctx, String(zoneOwner), resolvedCardId, [
        'hand',
        'graveyard',
        'library',
      ]);
    }
    debug(2, `[moveResolvedInstantOrSorceryAfterResolution] ${castWithAbility || 'graveyard-cast'} spell ${effectiveCard?.name || 'unnamed'} exiled for ${zoneOwner} after resolution`);
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card: { ...card, zone: 'exile' },
      destination: 'exile',
      zoneOwner,
    });
    return;
  }

  if ((item?.buybackPaid === true || card?.buybackPaid === true) && /\bbuyback\b/i.test(oracleText)) {
    playerZones.hand = playerZones.hand || [];
    (playerZones.hand as any[]).push({ ...card, zone: 'hand' });
    playerZones.handCount = (playerZones.hand as any[]).length;
    persistMoveResolvedInstantOrSorceryEvent(ctx, { controller, card: { ...card, zone: 'hand' }, destination: 'hand' });
    return;
  }

  if (/\bepic\b/i.test(oracleText)) {
    playerZones.exile = playerZones.exile || [];
    const epicCard = { ...card, zone: 'exile', epicActive: true, epicController: controller };
    (playerZones.exile as any[]).push(epicCard);
    playerZones.exileCount = (playerZones.exile as any[]).length;
    stateAny.epicSpells = Array.isArray(stateAny.epicSpells) ? stateAny.epicSpells : [];
    stateAny.epicSpells.push({ controller, name: card?.name, card: epicCard });
    persistMoveResolvedInstantOrSorceryEvent(ctx, { controller, card: epicCard, destination: 'exile' });
    return;
  }

  if (hasRebound && wasCastFromHand && !wasCastFromRebound) {
    playerZones.exile = playerZones.exile || [];
    (playerZones.exile as any[]).push({
      ...card,
      zone: 'exile',
      reboundPending: true,
      reboundController: controller,
      reboundTurn: stateAny.turnNumber || 1,
    });
    playerZones.exileCount = (playerZones.exile as any[]).length;
    debug(2, `[moveResolvedInstantOrSorceryAfterResolution] Rebound spell ${effectiveCard?.name || 'unnamed'} exiled for ${controller} - will trigger at beginning of next upkeep`);
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card: {
        ...card,
        zone: 'exile',
        reboundPending: true,
        reboundController: controller,
        reboundTurn: stateAny.turnNumber || 1,
      },
      destination: 'exile',
    });
    return;
  }

  const exileBefore = ownerZones.exile?.length ?? 0;
  ownerZones.graveyard = ownerZones.graveyard || [];
  if (pushCardToPlayerGraveyardWithReplacements(ctx, zoneOwner, card, ownerZones.graveyard)) {
    ownerZones.graveyardCount = (ownerZones.graveyard as any[]).length;
    const resolvedCardId = String(card?.id || '').trim();
    if (resolvedCardId) {
      // Cast can leave a same-id ghost in hand/library (zones.library especially).
      repairCardIdAwayFromZones(ctx, String(zoneOwner), resolvedCardId, [
        'hand',
        'exile',
        'library',
      ]);
    }
    debug(2, `[moveResolvedInstantOrSorceryAfterResolution] Spell ${card?.name || 'unnamed'} resolved and moved to graveyard for ${zoneOwner}`);
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card: { ...card, zone: 'graveyard' },
      destination: 'graveyard',
      zoneOwner,
    });
  } else if (state.zones?.[zoneOwner]?.exile?.slice(exileBefore).some((entry: any) => entry?.id === card.id)) {
    // Exile replacements replace the owner's zones object, so read the new one.
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller, zoneOwner, card: { ...card, zone: 'exile' }, destination: 'exile',
    });
  } else {
    debug(2, `[moveResolvedInstantOrSorceryAfterResolution] ${card?.name} self-shuffled into library instead of graveyard for ${controller}`);
    persistMoveResolvedInstantOrSorceryEvent(ctx, {
      controller,
      card: { ...card, zone: 'library' },
      destination: 'library',
    });
  }
}
