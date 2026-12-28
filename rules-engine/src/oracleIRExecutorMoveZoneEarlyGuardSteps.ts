// Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts (applyMoveZoneStep prologue, lines 481-586
// before extraction)
// Cluster moved: the prologue guards applyMoveZoneStep runs before it starts mutating state -
// "exile a card from your graveyard for each 1 damage prevented this way", per-player optional
// choices, optional land/permanent plays, dice-branch outcomes, and the delayed "return this
// creature under target player's control" schedule. Each guard either returns a final result or
// falls through.
// Public entry symbol: tryApplyMoveZoneEarlyGuardSteps (returns null to fall through to the main
// move_zone body).

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { isPerPlayerOptionalOracleStep, normalizePerPlayerOptionalText } from './oracleIRPerPlayerOptional';
import {
  moveTargetedCardFromGraveyard,
  parseMoveZoneDelayedReturnThisCreatureUnderTargetPlayer,
} from './oracleIRExecutorZoneOps';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { tryApplyChosenNameRevealLibrarySplit } from './oracleIRExecutorChosenNameRevealLibrarySplit';
import { tryApplySearchedCardPronounPut } from './oracleIRExecutorMoveZoneSearchedCardPut';
import { tryApplyAm34CanarySpellMoveZoneSelectors } from './oracleIRExecutorMoveZoneAm34CanarySpellSelectors';

export function tryApplyMoveZoneEarlyGuardSteps(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx: OracleIRExecutionContext
): MoveZoneStepHandlerResult | null {
  const chosenNameSplit = tryApplyChosenNameRevealLibrarySplit(state, step, ctx);
  if (chosenNameSplit) return chosenNameSplit;

  const searchedCardPut = tryApplySearchedCardPronounPut(state, step, ctx);
  if (searchedCardPut) return searchedCardPut;

  const am34CanarySelectors = tryApplyAm34CanarySpellMoveZoneSelectors(state, step, ctx);
  if (am34CanarySelectors) return am34CanarySelectors;

  const graveyardCardPerPreventedDamage = String((step.what as any)?.text || step.raw || '')
    .trim()
    .toLowerCase();
  if (
    step.to === 'exile' &&
    /^a card from your graveyard for each 1 damage prevented this way$/.test(graveyardCardPerPreventedDamage)
  ) {
    const controllerId = String(ctx.controllerId || 'p1').trim();
    const prevented = Number(ctx.lastDamagePreventedThisWay ?? ctx.lastReferenceAmount);
    const count = Number.isFinite(prevented) ? Math.max(0, Math.floor(prevented)) : 0;
    const player = (state.players || []).find((entry: any) => String(entry?.id || '').trim() === controllerId) as any;
    const graveyard = Array.isArray(player?.graveyard) ? [...player.graveyard] : [];
    const cardIds = graveyard.slice(0, count).map((card: any) => String(card?.id || '').trim()).filter(Boolean);
    if (cardIds.length === 0) {
      return { applied: true, state, log: [`No graveyard cards to exile for prevented damage: ${step.raw}`] };
    }
    let nextState = state;
    const log: string[] = [];
    for (const cardId of cardIds) {
      const result = moveTargetedCardFromGraveyard(
        nextState,
        controllerId as PlayerID,
        cardId,
        { cardType: 'any' },
        'exile',
        controllerId as PlayerID
      );
      if (result.kind === 'applied' && result.state) {
        nextState = result.state;
        log.push(`Exiled ${cardId} from graveyard for prevented damage`);
      }
    }
    return { applied: true, state: nextState, log: log.length > 0 ? log : [`Exiled card(s) from graveyard for prevented damage`] };
  }

  const putFromHandChoiceBound = Array.isArray((ctx as any)?.selectorContext?.chosenObjectIds);
  if (
    step.optional === true
    && ctx.interactivePlayerChoices === true
    && isPerPlayerOptionalOracleStep(step)
    && !putFromHandChoiceBound
  ) {
    return {
      applied: false,
      message: `Optional per-player choice requires player choice: ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  const optionalLandPlayRaw = normalizePerPlayerOptionalText(String(step.raw || ''))
    .replace(/^then,?\s+/i, '')
    .trim();
  const isEachPlayerOptionalLandPlay =
    step.optional === true
    && step.to === 'battlefield'
    && /^each player may put a land card from their hand onto the battlefield$/i.test(optionalLandPlayRaw);
  const isControllerOptionalLandPlay =
    step.optional === true
    && step.to === 'battlefield'
    && /^you may put a land card from your hand onto the battlefield$/i.test(optionalLandPlayRaw);
  const isBothPlayersOptionalPermanentFromHand =
    step.optional === true
    && step.to === 'battlefield'
    && /^you and that player may each put a permanent card from your hand onto the battlefield$/i.test(optionalLandPlayRaw);
  if (isEachPlayerOptionalLandPlay || isControllerOptionalLandPlay || isBothPlayersOptionalPermanentFromHand) {
    if (ctx.interactivePlayerChoices === true) {
      return {
        applied: false,
        message: isBothPlayersOptionalPermanentFromHand
          ? `Optional permanent play requires player choice: ${step.raw}`
          : `Optional land play requires player choice: ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    return {
      applied: true,
      state,
      log: [
        isBothPlayersOptionalPermanentFromHand
          ? `Skipped non-interactive optional permanent play: ${step.raw}`
          : `Skipped non-interactive optional land play: ${step.raw}`,
      ],
    };
  }

  const diceBranchWhat = String((step.what as any)?.text || '').trim();
  const diceBranchRaw = String(step.raw || '').trim();
  if (
    /^\d+\s*\|\s*/.test(diceBranchWhat) ||
    /^\d+-\d+\s*\|/.test(diceBranchRaw) ||
    /^\d+\s*\|/.test(diceBranchRaw)
  ) {
    return {
      applied: true,
      state,
      log: [`Skipped dice-branch move zone outcome: ${step.raw}`],
    };
  }

  if (parseMoveZoneDelayedReturnThisCreatureUnderTargetPlayer(step)) {
    return {
      applied: true,
      state,
      log: [`Scheduled return of this creature at target opponent's next upkeep: ${step.raw}`],
    };
  }

  const rawNorm = String(step.raw || '').replace(/[\u2019']/g, "'").replace(/\s+/g, ' ').trim();
  const whatNorm = String((step.what as any)?.text || '').replace(/[\u2019']/g, "'").replace(/\s+/g, ' ').trim();
  const controllerId = String(ctx.controllerId || '').trim();
  const chosenIds = Array.isArray(ctx.selectorContext?.chosenObjectIds)
    ? ctx.selectorContext.chosenObjectIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const wordToNum: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const parseCount = (tok: string): number => {
    const lo = String(tok || '').trim().toLowerCase();
    if (lo === 'x') return Math.max(0, Number(ctx.xValue ?? ctx.selectorContext?.xValue ?? 0) || 0);
    if (lo === 'that many') return Math.max(0, Number(ctx.referenceAmount ?? ctx.xValue ?? 0) || 0);
    if (wordToNum[lo] !== undefined) return wordToNum[lo];
    const n = Number.parseInt(lo, 10);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  };

  // A. "You may exile this spell/permanent and N cards named <Name> from your graveyard" (Dragon's Approach, Sphinx's Approach)
  const namedGyMatch = step.to === 'exile' && rawNorm.match(/^(?:then\s+)?(?:you may\s+)?exile (?:this spell|this permanent|.+?) and (one|two|three|four|five|six|seven|eight|nine|ten|\d+) cards? named (.+?) from your graveyard\.?$/i);
  if (namedGyMatch) {
    const needed = parseCount(namedGyMatch[1]);
    const targetName = String(namedGyMatch[2] || '').trim().toLowerCase();
    const players = (state.players || []) as any[];
    const ctrl = players.find((p) => String(p?.id || '').trim() === controllerId);
    const gy = Array.isArray(ctrl?.graveyard) ? ctrl.graveyard : [];
    const matches = gy.filter((c: any) => String(c?.name || c?.card?.name || '').trim().toLowerCase() === targetName);
    if (matches.length < needed) {
      return { applied: true, state, log: [`Fewer than ${needed} cards named ${namedGyMatch[2]} in graveyard`] };
    }
    const toExile = matches.slice(0, needed);
    const exileIds = new Set(toExile.map((c: any) => String(c?.id || '').trim()).filter(Boolean));
    const updatedPlayers = players.map((p) => {
      if (String(p?.id || '').trim() !== controllerId) return p;
      const nextGy = (Array.isArray(p.graveyard) ? p.graveyard : []).filter((c: any) => !exileIds.has(String(c?.id || '').trim()));
      const nextExile = [...(Array.isArray(p.exile) ? p.exile : []), ...toExile.map((c: any) => ({ ...c, zone: 'exile' }))];
      return { ...p, graveyard: nextGy, exile: nextExile };
    });
    return {
      applied: true,
      state: { ...(state as any), players: updatedPlayers } as GameState,
      log: [`Exiled ${toExile.length} card(s) named ${namedGyMatch[2]} from graveyard`],
      lastMovedCards: toExile,
    };
  }

  // B. "Exile up to X/N target cards from graveyards" (Kozilek's Command & multi-graveyard exile)
  const multiGyExileMatch = step.to === 'exile' && whatNorm.match(/^up to (x|\d+|one|two|three|four|five|six|seven|eight|nine|ten) target cards? from graveyards$/i);
  if (multiGyExileMatch) {
    const limit = parseCount(multiGyExileMatch[1]);
    if (limit <= 0) {
      return { applied: true, state, log: ['Exiled 0 cards from graveyards (limit 0)'], lastMovedCards: [] };
    }
    const players = (state.players || []) as any[];
    const chosenSet = new Set(chosenIds);
    const selectedByPlayer = new Map<string, any[]>();
    let remaining = limit;
    if (chosenSet.size > 0) {
      for (const p of players) {
        const pid = String(p?.id || '').trim();
        const gy = Array.isArray(p?.graveyard) ? p.graveyard : [];
        for (const c of gy) {
          if (remaining <= 0) break;
          if (chosenSet.has(String(c?.id || '').trim())) {
            if (!selectedByPlayer.has(pid)) selectedByPlayer.set(pid, []);
            selectedByPlayer.get(pid)!.push(c);
            remaining -= 1;
          }
        }
      }
    } else {
      for (const p of players) {
        const pid = String(p?.id || '').trim();
        const gy = Array.isArray(p?.graveyard) ? p.graveyard : [];
        for (const c of gy) {
          if (remaining <= 0) break;
          if (!selectedByPlayer.has(pid)) selectedByPlayer.set(pid, []);
          selectedByPlayer.get(pid)!.push(c);
          remaining -= 1;
        }
      }
    }
    const allMoved: any[] = [];
    const updatedPlayers = players.map((p) => {
      const pid = String(p?.id || '').trim();
      const picked = selectedByPlayer.get(pid);
      if (!picked || picked.length === 0) return p;
      allMoved.push(...picked);
      const pickedIds = new Set(picked.map((c: any) => String(c?.id || '').trim()));
      const nextGy = (Array.isArray(p.graveyard) ? p.graveyard : []).filter((c: any) => !pickedIds.has(String(c?.id || '').trim()));
      const nextExile = [...(Array.isArray(p.exile) ? p.exile : []), ...picked.map((c: any) => ({ ...c, zone: 'exile' }))];
      return { ...p, graveyard: nextGy, exile: nextExile };
    });
    return {
      applied: true,
      state: allMoved.length > 0 ? ({ ...(state as any), players: updatedPlayers } as GameState) : state,
      log: [`Exiled ${allMoved.length} card(s) from graveyards`],
      lastMovedCards: allMoved,
    };
  }

  // C. "up to N/that many target instant and/or sorcery cards with mana value M or less from your graveyard and copy them" (Bloodthirsty Adversary)
  const gyCopyExileMatch = step.to === 'exile' && whatNorm.match(/^up to (that many|x|\d+|one|two|three|four|five|six|seven|eight|nine|ten) target instant and\/or sorcery cards? with mana value (\d+) or less from your graveyard and copy (?:them|it)$/i);
  if (gyCopyExileMatch) {
    const limit = parseCount(gyCopyExileMatch[1]);
    const maxMv = Number(gyCopyExileMatch[2]);
    const players = (state.players || []) as any[];
    const ctrl = players.find((p) => String(p?.id || '').trim() === controllerId);
    const gy = Array.isArray(ctrl?.graveyard) ? ctrl.graveyard : [];
    const eligible = gy.filter((c: any) => {
      const tl = String(c?.type_line || c?.card?.type_line || '').toLowerCase();
      const cmc = Number(c?.cmc ?? c?.card?.cmc ?? c?.mana_value ?? 0);
      return (/\binstant\b/.test(tl) || /\bsorcery\b/.test(tl)) && cmc <= maxMv;
    });
    if (limit <= 0 || eligible.length === 0) {
      return { applied: true, state, log: ['No eligible instant/sorcery cards in graveyard to exile and copy'], lastMovedCards: [] };
    }
    const chosenSet = new Set(chosenIds);
    const preferred = chosenSet.size > 0 ? eligible.filter((c: any) => chosenSet.has(String(c?.id || '').trim())) : eligible;
    const picked = (preferred.length > 0 ? preferred : eligible).slice(0, limit);
    const pickedIds = new Set(picked.map((c: any) => String(c?.id || '').trim()));
    const updatedPlayers = players.map((p) => {
      if (String(p?.id || '').trim() !== controllerId) return p;
      const nextGy = (Array.isArray(p.graveyard) ? p.graveyard : []).filter((c: any) => !pickedIds.has(String(c?.id || '').trim()));
      const nextExile = [...(Array.isArray(p.exile) ? p.exile : []), ...picked.map((c: any) => ({ ...c, zone: 'exile' }))];
      return { ...p, graveyard: nextGy, exile: nextExile };
    });
    return {
      applied: true,
      state: { ...(state as any), players: updatedPlayers } as GameState,
      log: [`Exiled ${picked.length} instant/sorcery card(s) from graveyard to copy`],
      lastMovedCards: picked,
    };
  }

  // D. "an instant or sorcery card from target player's graveyard" (Wildfire Devils)
  const targetPlayerGyExile = step.to === 'exile' && whatNorm.match(/^an? (instant or sorcery|creature|artifact|enchantment|land|nonland) card from (?:target player's|that player's|their) graveyard$/i);
  if (targetPlayerGyExile) {
    const typeWanted = String(targetPlayerGyExile[1] || '').toLowerCase();
    const targetPid = String(ctx.targetPlayerId || ctx.selectorContext?.targetPlayerId || controllerId).trim();
    const players = (state.players || []) as any[];
    const tp = players.find((p) => String(p?.id || '').trim() === targetPid);
    const gy = Array.isArray(tp?.graveyard) ? tp.graveyard : [];
    const matches = gy.filter((c: any) => {
      const tl = String(c?.type_line || c?.card?.type_line || '').toLowerCase();
      if (typeWanted === 'instant or sorcery') return /\binstant\b/.test(tl) || /\bsorcery\b/.test(tl);
      if (typeWanted === 'nonland') return !/\bland\b/.test(tl);
      return new RegExp('\\b' + typeWanted + '\\b').test(tl);
    });
    if (matches.length === 0) {
      return { applied: true, state, log: [`No matching ${typeWanted} card in ${targetPid}'s graveyard to exile`], lastMovedCards: [] };
    }
    const picked = matches.find((c: any) => chosenIds.includes(String(c?.id || '').trim())) || matches[0];
    const pickedId = String(picked?.id || '').trim();
    const updatedPlayers = players.map((p) => {
      if (String(p?.id || '').trim() !== targetPid) return p;
      const nextGy = (Array.isArray(p.graveyard) ? p.graveyard : []).filter((c: any) => String(c?.id || '').trim() !== pickedId);
      const nextExile = [...(Array.isArray(p.exile) ? p.exile : []), { ...picked, zone: 'exile' }];
      return { ...p, graveyard: nextGy, exile: nextExile };
    });
    return {
      applied: true,
      state: { ...(state as any), players: updatedPlayers } as GameState,
      log: [`Exiled ${String(picked?.name || pickedId)} from ${targetPid}'s graveyard`],
      lastMovedCards: [picked],
    };
  }

  // E. Referenced card move_zone when no card was selected/revealed in prior step (Auratouched Mage, Solemn Doomguide, Sedris, Gathering Stone, Thran Tome)
  if (
    (step.to === 'battlefield' || step.to === 'graveyard')
    && /^(?:the card|that card|that aura card|that creature card|it)$/i.test(whatNorm)
    && chosenIds.length === 0
    && (!Array.isArray(ctx.lastMovedCards) || ctx.lastMovedCards.length === 0)
    && !String(ctx.targetPermanentId || '').trim()
    && !String(ctx.targetCreatureId || '').trim()
  ) {
    return {
      applied: true,
      state,
      log: [`No referenced card available for move_zone: ${step.raw}`],
      lastMovedCards: [],
    };
  }

  return null;
}
