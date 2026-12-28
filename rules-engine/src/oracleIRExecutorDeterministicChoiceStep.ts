/**
 * Deterministic / non-interactive player_choice step handlers:
 * - Turn-long continuous vote-control grants ("You choose how each player votes this turn")
 * - Tie-breaker reminder clauses ("If two or more creatures a player controls are tied for greatest, that player chooses one")
 * - Random card selection from a zone ("An opponent chooses a card at random in your graveyard")
 * - Random card from revealed/searched cards ("choose one of them at random and put that card into your hand")
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { tryApplyExtendedDeterministicPlayerChoiceStep } from './oracleIRExecutorDeterministicChoiceExtensions';

export interface DeterministicChoiceResult {
  readonly applied: true;
  readonly state: GameState;
  readonly ctx: OracleIRExecutionContext;
  readonly lastMovedCards?: any[];
  readonly log: readonly string[];
}

function getZoneCards(state: GameState, playerId: string, zone: 'graveyard' | 'hand' | 'library'): any[] {
  const player = ((state.players || []) as any[]).find((p) => String(p?.id || '') === playerId);
  const fromPlayer = Array.isArray(player?.[zone]) ? player[zone] : null;
  const fromZones = Array.isArray((state as any).zones?.[playerId]?.[zone]) ? (state as any).zones[playerId][zone] : null;
  return fromPlayer ?? fromZones ?? [];
}

function syncZoneCards(state: GameState, playerId: string, zone: 'graveyard' | 'hand' | 'library', nextCards: any[]): GameState {
  const nextPlayers = ((state.players || []) as any[]).map((p) =>
    String(p?.id || '') === playerId ? { ...p, [zone]: nextCards } : p,
  );
  const prevZones = ((state as any).zones || {}) as Record<string, any>;
  const prevPlayerZone = prevZones[playerId] || {};
  const countKey = zone + 'Count';
  return {
    ...(state as any),
    players: nextPlayers,
    zones: {
      ...prevZones,
      [playerId]: {
        ...prevPlayerZone,
        [zone]: nextCards,
        [countKey]: nextCards.length,
      },
    },
  } as GameState;
}

export function tryApplyDeterministicPlayerChoiceStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'player_choice' }>,
  ctx: OracleIRExecutionContext,
  lastMovedCards: readonly any[],
): DeterministicChoiceResult | null {
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  const norm = raw.toLowerCase();
  const controllerId = String(ctx.controllerId || '').trim() as PlayerID;

  // 1. Turn-long continuous vote-control rule (Illusion of Choice)
  if (/^you choose how each player votes this turn\.?$/.test(norm)) {
    const nextState: any = {
      ...(state as any),
      voteControllerThisTurn: controllerId,
    };
    return {
      applied: true,
      state: nextState as GameState,
      ctx,
      log: [controllerId + ' chooses how each player votes this turn'],
    };
  }

  // 2. Tie-breaker reminder clause (Tariff and similar greatest/least tie-breakers)
  if (/^if two or more (?:creatures|permanents|cards|players)\b.*\bare tied for (?:greatest|least|fewest|highest|lowest)\b.*\bchooses? one\.?$/.test(norm)) {
    return {
      applied: true,
      state,
      ctx,
      log: ['Applied tie-breaker rule: ' + raw],
    };
  }

  // 3. Random card selection from a zone (Search for Survivors and similar)
  const randomZoneMatch = norm.match(
    /^(?:an opponent|each opponent|you|target opponent|target player) chooses? (?:a|one) card at random (?:in|from) (your|their|that player's) (graveyard|hand|library)\.?$/,
  );
  if (randomZoneMatch) {
    const ownerPhrase = randomZoneMatch[1];
    const zone = randomZoneMatch[2] as 'graveyard' | 'hand' | 'library';
    const ownerId = ownerPhrase === 'your'
      ? controllerId
      : String(ctx.targetPlayerId || ctx.selectorContext?.targetPlayerId || controllerId).trim();
    const pool = getZoneCards(state, ownerId, zone);
    if (pool.length === 0) {
      return {
        applied: true,
        state,
        ctx,
        lastMovedCards: [],
        log: ['No cards in ' + ownerId + "'s " + zone + ' to choose at random'],
      };
    }
    const idx = Math.floor(Math.random() * pool.length);
    const picked = pool[idx];
    const pickedId = String(picked?.id || '').trim();
    return {
      applied: true,
      state,
      ctx: {
        ...ctx,
        lastMovedCards: [picked],
        selectorContext: {
          ...(ctx.selectorContext || {}),
          ...(pickedId ? { chosenObjectIds: [pickedId] } : {}),
        },
      } as OracleIRExecutionContext,
      lastMovedCards: [picked],
      log: ['Chose ' + String(picked?.name || pickedId || 'a card') + ' at random from ' + ownerId + "'s " + zone],
    };
  }

  // 4. Choose one of revealed/searched cards at random and put it into hand (Signal the Clans)
  if (/(?:^|,\s*)choose (?:one|a) of (?:them|those cards) at random and put (?:that card|it) into (?:your|their) hand\.?$/.test(norm)) {
    const pool = lastMovedCards.length > 0
      ? [...lastMovedCards]
      : (Array.isArray((ctx as any).lastMovedCards) ? [...(ctx as any).lastMovedCards] : []);
    if (pool.length === 0) {
      return {
        applied: true,
        state,
        ctx,
        lastMovedCards: [],
        log: ['No revealed cards available to choose at random'],
      };
    }
    const idx = Math.floor(Math.random() * pool.length);
    const kept = pool[idx];
    const keptId = String(kept?.id || '').trim();
    const rest = pool.filter((_, i) => i !== idx);
    let nextState = state;
    const hand = getZoneCards(nextState, controllerId, 'hand');
    if (keptId && !hand.some((c: any) => String(c?.id || '') === keptId)) {
      const lib = getZoneCards(nextState, controllerId, 'library');
      const filteredLib = lib.filter((c: any) => String(c?.id || '') !== keptId);
      if (filteredLib.length !== lib.length) {
        nextState = syncZoneCards(nextState, controllerId, 'library', filteredLib);
      }
      nextState = syncZoneCards(nextState, controllerId, 'hand', [...hand, kept]);
    }
    // Keep 'kept' in hand and expose 'rest' as lastMovedCards (with chosenObjectIds=[keptId])
    // so a following 'Shuffle the rest into your library' moves only the unchosen cards.
    const restIds = new Set(rest.map((c: any) => String(c?.id || '')).filter(Boolean));
    if (restIds.size > 0) {
      const curHand = getZoneCards(nextState, controllerId, 'hand');
      const toReturn = curHand.filter((c: any) => restIds.has(String(c?.id || '')));
      if (toReturn.length > 0) {
        nextState = syncZoneCards(nextState, controllerId, 'hand', curHand.filter((c: any) => !restIds.has(String(c?.id || ''))));
        const curLib = getZoneCards(nextState, controllerId, 'library');
        nextState = syncZoneCards(nextState, controllerId, 'library', [...curLib, ...toReturn]);
      }
    }
    return {
      applied: true,
      state: keptId ? ({ ...(nextState as any), oracleIrKeptCardIds: [keptId] } as GameState) : nextState,
      ctx: {
        ...ctx,
        lastMovedCards: rest,
        selectorContext: {
          ...(ctx.selectorContext || {}),
          chosenObjectIds: keptId ? [keptId] : [],
          keptCardIds: keptId ? [keptId] : [],
        },
      } as OracleIRExecutionContext,
      lastMovedCards: rest,
      log: ['Chose ' + String(kept?.name || keptId || 'a card') + ' at random into hand'],
    };
  }

  // 5. Multi-option opponent choice with no dedicated server prompt (e.g. 'Each opponent chooses fame or fortune' - Seize the Spotlight)
  if (/^each opponent chooses fame or fortune\.?$/.test(norm)) {
    const opponents = ((state.players || []) as any[]).filter((p: any) => String(p?.id || '') !== controllerId);
    const choices: Record<string, string> = {};
    for (const opp of opponents) choices[String(opp.id)] = 'fortune';
    return {
      applied: true,
      state: { ...(state as any), oracleIrOpponentOptionChoices: choices } as GameState,
      ctx: { ...ctx, selectorContext: { ...(ctx.selectorContext || {}), chosenOption: 'fortune' } } as OracleIRExecutionContext,
      log: ['Each opponent chose fortune'],
    };
  }

  // 6. 'Starting with you, each player chooses an artifact, a creature, and a land from among the permanents controlled by the player to their left' (Grenzo's Rebuttal)
  if (/each player chooses an artifact, a creature, and a land from among the permanents controlled by the player to their left/.test(norm)) {
    const players = (state.players || []) as any[];
    const bf = (state.battlefield || []) as any[];
    const chosenIds: string[] = [];
    const pickedSet = new Set<string>();
    const startIdx = Math.max(0, players.findIndex((p: any) => String(p?.id || '') === controllerId));
    for (let offset = 0; offset < players.length; offset += 1) {
      const leftIdx = (startIdx + offset + 1) % players.length;
      const leftId = String(players[leftIdx]?.id || '').trim();
      if (!leftId) continue;
      const leftPerms = bf.filter((perm: any) => String(perm?.controller || '') === leftId);
      for (const typeWord of ['artifact', 'creature', 'land']) {
        const rx = new RegExp('\\b' + typeWord + '\\b', 'i');
        const found = leftPerms.find((perm: any) => {
          const pid = String(perm?.id || '').trim();
          return pid && !pickedSet.has(pid) && rx.test(String(perm?.card?.type_line || perm?.type_line || ''));
        });
        if (found?.id) {
          const fid = String(found.id).trim();
          pickedSet.add(fid);
          chosenIds.push(fid);
        }
      }
    }
    return {
      applied: true,
      state,
      ctx: {
        ...ctx,
        selectorContext: {
          ...(ctx.selectorContext || {}),
          chosenObjectIds: chosenIds,
        },
      } as OracleIRExecutionContext,
      log: ['Players chose ' + chosenIds.length + ' permanent(s) from the player to their left'],
    };
  }

  return tryApplyExtendedDeterministicPlayerChoiceStep(state, step, ctx, lastMovedCards);
}
