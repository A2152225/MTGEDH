/**
 * Extended generic player_choice step handlers (delegated from oracleIRExecutorDeterministicChoiceStep.ts):
 * - Revealed hand MV-filtered exile (Appetite for Brains, Transgress the Mind)
 * - Revealed top-of-library N-to-graveyard (Bamboozle)
 * - Each player chooses a nonland permanent and puts a <counter> counter on it (Eye of Doom)
 * - Each player chooses a creature type [+ returns cards of that type from graveyard to hand] (Patriarch's Bidding, Harsh Mercy, Grave Sifter)
 * - Each opponent chooses a creature they control (Fell Beast's Shriek)
 * - Each player secretly chooses a creature they control and a creature they don't control (Call to the Void)
 * - For each different power among creatures on the battlefield, choose a creature with that power (Celestial Judgment)
 * - For each player, you choose a creature that player controls (Winnowing)
 * - Starting with you and proceeding in the chosen direction, each player chooses a creature controlled by the next player (Order of Succession)
 */
import { readFilterPower } from './oracleIRFilterPowerToughness';
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { DeterministicChoiceResult } from './oracleIRExecutorDeterministicChoiceStep';
import { getProcessedBattlefield, readPermanentPower } from './oracleIRExecutorCreatureStepUtils';

const WORD_NUMS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

function cardIdOf(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

function getZoneCards(state: GameState, playerId: string, zone: 'graveyard' | 'hand' | 'library' | 'exile'): any[] {
  const player = ((state.players || []) as any[]).find((p) => String(p?.id || '') === playerId);
  const fromPlayer = Array.isArray(player?.[zone]) ? player[zone] : null;
  const fromZones = Array.isArray((state as any).zones?.[playerId]?.[zone]) ? (state as any).zones[playerId][zone] : null;
  return fromPlayer ?? fromZones ?? [];
}

function syncZoneCards(
  state: GameState,
  playerId: string,
  zone: 'graveyard' | 'hand' | 'library' | 'exile',
  nextCards: any[],
): GameState {
  const nextPlayers = ((state.players || []) as any[]).map((p) =>
    String(p?.id || '') === playerId ? { ...p, [zone]: nextCards } : p,
  );
  const prevZones = ((state as any).zones || {}) as Record<string, any>;
  const prevPlayerZone = prevZones[playerId] || {};
  return {
    ...(state as any),
    players: nextPlayers,
    zones: {
      ...prevZones,
      [playerId]: {
        ...prevPlayerZone,
        [zone]: nextCards,
        [zone + 'Count']: nextCards.length,
      },
    },
  } as GameState;
}

function typeLineLower(obj: any): string {
  return String(obj?.type_line || obj?.card?.type_line || '').toLowerCase();
}

function isCreatureObj(obj: any): boolean {
  return /\bcreature\b/i.test(typeLineLower(obj));
}

function isNonlandObj(obj: any): boolean {
  return !/\bland\b/i.test(typeLineLower(obj));
}

function extractCreatureSubtypes(obj: any): string[] {
  const tl = String(obj?.type_line || obj?.card?.type_line || '');
  const parts = tl.split(/[\u2014\-]/);
  if (parts.length < 2) return [];
  return String(parts[1] || '')
    .trim()
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function cardManaValue(card: any): number {
  const raw = card?.cmc ?? card?.mana_value ?? card?.card?.cmc ?? card?.card?.mana_value;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const cost = String(card?.mana_cost || card?.card?.mana_cost || '');
  let total = 0;
  for (const m of cost.matchAll(/\{([^}]+)\}/g)) {
    const sym = String(m[1] || '').trim();
    if (/^\d+$/.test(sym)) total += Number(sym);
    else if (sym.toUpperCase() !== 'X') total += 1;
  }
  return total;
}

function pickMostCommonCreatureType(objs: readonly any[]): string | null {
  const counts = new Map<string, number>();
  for (const obj of objs) {
    if (!isCreatureObj(obj)) continue;
    for (const sub of extractCreatureSubtypes(obj)) {
      const key = sub.toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [k, v] of counts.entries()) {
    if (v > bestCount) {
      best = k;
      bestCount = v;
    }
  }
  return best;
}

export function tryApplyExtendedDeterministicPlayerChoiceStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'player_choice' }>,
  ctx: OracleIRExecutionContext,
  lastMovedCards: readonly any[],
): DeterministicChoiceResult | null {
  void lastMovedCards;
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  const norm = raw.toLowerCase().replace(/\.$/, '').trim();
  const controllerId = String(ctx.controllerId || '').trim() as PlayerID;
  const activePlayers = ((state.players || []) as any[])
    .filter((p) => p && !p.eliminated)
    .map((p) => String(p.id).trim())
    .filter(Boolean);
  const boundChosen = Array.isArray(ctx.selectorContext?.chosenObjectIds)
    ? ctx.selectorContext!.chosenObjectIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];

  // A. Revealed hand MV-filtered exile (Appetite for Brains, Transgress the Mind, etc.)
  const handExileMv = norm.match(
    /^you choose a card from it with mana value (\d+) or (greater|less) and exile that card$/,
  );
  if (handExileMv) {
    const threshold = Number(handExileMv[1]);
    const dir = handExileMv[2];
    const targetPlayerId = String(
      ctx.targetPlayerId || ctx.selectorContext?.targetPlayerId || activePlayers.find((id) => id !== controllerId) || '',
    ).trim();
    if (!targetPlayerId) {
      return { applied: true, state, ctx, log: ['No target player for revealed-hand exile'] };
    }
    const hand = getZoneCards(state, targetPlayerId, 'hand');
    const matching = hand.filter((card) => {
      const mv = cardManaValue(card);
      return dir === 'greater' ? mv >= threshold : mv <= threshold;
    });
    if (matching.length === 0) {
      return { applied: true, state, ctx, log: ['No matching card in ' + targetPlayerId + "'s hand to exile"] };
    }
    const picked = matching.find((c) => boundChosen.includes(cardIdOf(c))) || matching[0]!;
    const pickedId = cardIdOf(picked);
    const nextHand = hand.filter((c) => cardIdOf(c) !== pickedId);
    const nextExile = [...getZoneCards(state, targetPlayerId, 'exile'), { ...picked, zone: 'exile' }];
    let nextState = syncZoneCards(state, targetPlayerId, 'hand', nextHand);
    nextState = syncZoneCards(nextState, targetPlayerId, 'exile', nextExile);
    return {
      applied: true,
      state: nextState,
      ctx: {
        ...ctx,
        lastExiledCards: [picked],
      } as OracleIRExecutionContext,
      lastMovedCards: [picked],
      log: ['Exiled ' + String(picked?.name || pickedId) + ' from ' + targetPlayerId + "'s hand"],
    };
  }

  // B. Revealed top-of-library N cards to graveyard (Bamboozle and similar)
  const revealedToGy = norm.match(
    /^you choose (a|an|one|two|three|four|five|\d+) of those cards and put (?:it|them) into (?:that player's|their|your) graveyard$/,
  );
  if (revealedToGy) {
    const count = WORD_NUMS[revealedToGy[1]!] ?? Number(revealedToGy[1]);
    const revealed = Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : [];
    const targetPlayerId = String(
      (revealed[0] as any)?.ownerId || (revealed[0] as any)?.owner || ctx.targetPlayerId || ctx.selectorContext?.targetPlayerId || controllerId,
    ).trim();
    const lib = getZoneCards(state, targetPlayerId, 'library');
    const inLib = revealed.filter((c: any) => lib.some((l) => cardIdOf(l) === cardIdOf(c)));
    if (inLib.length === 0 || !Number.isFinite(count) || count <= 0) {
      return { applied: true, state, ctx, log: ['No revealed cards to put into graveyard'] };
    }
    const ordered = [
      ...inLib.filter((c: any) => boundChosen.includes(cardIdOf(c))),
      ...inLib.filter((c: any) => !boundChosen.includes(cardIdOf(c))),
    ];
    const toGy = ordered.slice(0, count);
    const toGyIds = new Set(toGy.map(cardIdOf));
    const nextLib = lib.filter((c) => !toGyIds.has(cardIdOf(c)));
    const nextGy = [...getZoneCards(state, targetPlayerId, 'graveyard'), ...toGy.map((c: any) => ({ ...c, zone: 'graveyard' }))];
    let nextState = syncZoneCards(state, targetPlayerId, 'library', nextLib);
    nextState = syncZoneCards(nextState, targetPlayerId, 'graveyard', nextGy);
    const restRevealed = inLib.filter((c: any) => !toGyIds.has(cardIdOf(c)));
    return {
      applied: true,
      state: nextState,
      ctx: {
        ...ctx,
        lastRevealedCards: restRevealed,
      } as OracleIRExecutionContext,
      lastMovedCards: toGy,
      log: ['Put ' + toGy.length + " revealed card(s) into " + targetPlayerId + "'s graveyard"],
    };
  }

  // C. Eye of Doom: "each player chooses a nonland permanent and puts a <counter> counter on it"
  const eachChooseCounter = norm.match(
    /^each player chooses a (nonland permanent|creature|permanent) and puts (?:a|an) ([a-z0-9+/ -]+?) counter on it$/,
  );
  if (eachChooseCounter) {
    const filter = eachChooseCounter[1]!;
    const counterName = eachChooseCounter[2]!.trim();
    const battlefield = [...((state.battlefield || []) as any[])];
    const eligible = battlefield.filter((perm) =>
      filter === 'creature' ? isCreatureObj(perm) : filter === 'nonland permanent' ? isNonlandObj(perm) : true,
    );
    if (eligible.length === 0) {
      return { applied: true, state, ctx, log: ['No eligible permanents for ' + counterName + ' counter'] };
    }
    let placed = 0;
    for (let i = 0; i < activePlayers.length; i += 1) {
      const pid = activePlayers[i]!;
      const preferred = eligible.find((p) => boundChosen.includes(String(p.id)))
        || eligible.find((p) => String(p.controller || '') !== pid)
        || eligible[i % eligible.length]!;
      const idx = battlefield.findIndex((p) => String(p.id) === String(preferred.id));
      if (idx < 0) continue;
      const counters = { ...((battlefield[idx].counters || {}) as Record<string, number>) };
      counters[counterName] = (Number(counters[counterName] ?? 0) || 0) + 1;
      battlefield[idx] = { ...battlefield[idx], counters };
      placed += 1;
    }
    return {
      applied: true,
      state: { ...(state as any), battlefield } as GameState,
      ctx,
      log: ['Placed ' + placed + ' ' + counterName + ' counter(s) on chosen permanents'],
    };
  }

  // D. Grave Sifter: "each player chooses a creature type and returns any number of cards of that type from their graveyard to their hand"
  if (/^each player chooses a creature type and returns any number of cards of that type from their graveyard to their hand$/.test(norm)) {
    let working = state;
    const chosenTypes: string[] = [];
    const movedAll: any[] = [];
    for (const pid of activePlayers) {
      const gy = getZoneCards(working, pid, 'graveyard');
      const pickedType = pickMostCommonCreatureType(gy);
      if (!pickedType) continue;
      chosenTypes.push(pickedType);
      const matching = gy.filter((c) => isCreatureObj(c) && extractCreatureSubtypes(c).some((s) => s.toLowerCase() === pickedType));
      if (matching.length === 0) continue;
      const matchIds = new Set(matching.map(cardIdOf));
      const nextGy = gy.filter((c) => !matchIds.has(cardIdOf(c)));
      const nextHand = [...getZoneCards(working, pid, 'hand'), ...matching.map((c) => ({ ...c, zone: 'hand' }))];
      working = syncZoneCards(working, pid, 'graveyard', nextGy);
      working = syncZoneCards(working, pid, 'hand', nextHand);
      movedAll.push(...matching);
    }
    return {
      applied: true,
      state: working,
      ctx: {
        ...ctx,
        chosenCreatureTypes: chosenTypes,
        chosenCreatureType: chosenTypes[0],
      } as OracleIRExecutionContext,
      lastMovedCards: movedAll,
      log: ['Each player chose a creature type and returned ' + movedAll.length + ' card(s) to hand'],
    };
  }

  // E. Patriarch's Bidding / Harsh Mercy: "Each player chooses a creature type"
  if (/^each player chooses a creature type$/.test(norm)) {
    const existing = Array.isArray((ctx as any).chosenCreatureTypes)
      ? ((ctx as any).chosenCreatureTypes as string[]).filter(Boolean)
      : [];
    const chosenTypes = [...existing];
    if (chosenTypes.length === 0) {
      const battlefield = (state.battlefield || []) as any[];
      for (const pid of activePlayers) {
        const gy = getZoneCards(state, pid, 'graveyard');
        const ownBf = battlefield.filter((p) => String(p?.controller || '') === pid);
        const picked = pickMostCommonCreatureType(ownBf) || pickMostCommonCreatureType(gy) || 'human';
        chosenTypes.push(picked);
      }
    }
    return {
      applied: true,
      state,
      ctx: {
        ...ctx,
        chosenCreatureTypes: chosenTypes,
        chosenCreatureType: chosenTypes[0],
      } as OracleIRExecutionContext,
      log: ['Each player chose a creature type: ' + chosenTypes.join(', ')],
    };
  }

  // F. Fell Beast's Shriek: "Each opponent chooses a creature they control"
  if (/^each opponent chooses a creature they control$/.test(norm)) {
    const battlefield = (state.battlefield || []) as any[];
    const chosenIds: string[] = [];
    for (const pid of activePlayers) {
      if (pid === controllerId) continue;
      const own = battlefield.filter((p) => String(p?.controller || '') === pid && isCreatureObj(p));
      if (own.length === 0) continue;
      const pick = own.find((p) => boundChosen.includes(String(p.id))) || own[0]!;
      chosenIds.push(String(pick.id));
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
      log: ['Opponents chose ' + chosenIds.length + ' creature(s)'],
    };
  }

  // G. Call to the Void: "Each player secretly chooses a creature they control and a creature they don't control"
  if (/^each player secretly chooses a creature they control and a creature they don't control$/.test(norm)) {
    const battlefield = (state.battlefield || []) as any[];
    const chosenSet = new Set<string>();
    for (const pid of activePlayers) {
      const own = battlefield.filter((p) => String(p?.controller || '') === pid && isCreatureObj(p));
      const other = battlefield.filter((p) => String(p?.controller || '') !== pid && isCreatureObj(p));
      if (own.length > 0) chosenSet.add(String((own.find((p) => boundChosen.includes(String(p.id))) || own[0]!).id));
      if (other.length > 0) chosenSet.add(String((other.find((p) => boundChosen.includes(String(p.id))) || other[0]!).id));
    }
    const chosenIds = Array.from(chosenSet);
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
      log: ['Players secretly chose ' + chosenIds.length + ' creature(s)'],
    };
  }

  // H. Celestial Judgment: "For each different power among creatures on the battlefield, choose a creature with that power"
  if (/^for each different power among creatures on the battlefield, choose a creature with that power$/.test(norm)) {
    const processed = getProcessedBattlefield(state as any);
    const creatures = processed.filter((p: any) => isCreatureObj(p));
    const chosenByPower = new Map<number, string>();
    for (const c of creatures) {
      const pwr = readFilterPower(c, state) ?? readPermanentPower(c);
      if (typeof pwr !== 'number' || !Number.isFinite(pwr)) continue;
      if (!chosenByPower.has(pwr) || boundChosen.includes(String(c.id))) {
        chosenByPower.set(pwr, String(c.id));
      }
    }
    const chosenIds = Array.from(chosenByPower.values());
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
      log: ['Chose ' + chosenIds.length + ' creature(s) across distinct powers'],
    };
  }

  // I. Winnowing: "For each player, you choose a creature that player controls"
  if (/^for each player, you choose a creature that player controls$/.test(norm)) {
    const battlefield = (state.battlefield || []) as any[];
    const chosenIds: string[] = [];
    for (const pid of activePlayers) {
      const own = battlefield.filter((p) => String(p?.controller || '') === pid && isCreatureObj(p));
      if (own.length === 0) continue;
      const pick = own.find((p) => boundChosen.includes(String(p.id))) || own[0]!;
      chosenIds.push(String(pick.id));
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
      log: ['Chose ' + chosenIds.length + ' creature(s) (one per player)'],
    };
  }

  // J. Order of Succession: "Starting with you and proceeding in the chosen direction, each player chooses a creature controlled by the next player in that direction"
  if (/^starting with you and proceeding in the chosen direction, each player chooses a creature controlled by the next player in that direction$/.test(norm)) {
    const battlefield = (state.battlefield || []) as any[];
    const chosenByPlayer: Record<string, string> = {};
    const chosenIds: string[] = [];
    const n = activePlayers.length;
    if (n >= 2) {
      for (let i = 0; i < n; i += 1) {
        const chooser = activePlayers[i]!;
        const nextPlayer = activePlayers[(i + 1) % n]!;
        const candidates = battlefield.filter((p) => String(p?.controller || '') === nextPlayer && isCreatureObj(p));
        if (candidates.length === 0) continue;
        const pick = candidates.find((p) => boundChosen.includes(String(p.id))) || candidates[0]!;
        chosenByPlayer[chooser] = String(pick.id);
        chosenIds.push(String(pick.id));
      }
    }
    return {
      applied: true,
      state,
      ctx: {
        ...ctx,
        chosenObjectIdByPlayer: chosenByPlayer,
        selectorContext: {
          ...(ctx.selectorContext || {}),
          chosenObjectIds: chosenIds,
        },
      } as OracleIRExecutionContext,
      log: ['Each player chose a creature controlled by the next player (' + chosenIds.length + ' total)'],
    };
  }

  // K. Stronghold Gambit: 'Each player chooses a card in their hand'
  if (/^each player chooses a card in their hand$/.test(norm)) {
    const picks: Array<{ pid: string; card: any }> = [];
    for (const pid of activePlayers) {
      const hand = getZoneCards(state, pid, 'hand');
      if (hand.length === 0) continue;
      const creatureCards = hand.filter(isCreatureObj);
      const pick = hand.find((c) => boundChosen.includes(cardIdOf(c))) || creatureCards[0] || hand[0]!;
      picks.push({ pid, card: pick });
    }
    const creaturePicks = picks.filter((p) => isCreatureObj(p.card));
    let working = state;
    const putCards: any[] = [];
    if (creaturePicks.length > 0) {
      const minMv = Math.min(...creaturePicks.map((p) => cardManaValue(p.card)));
      const winners = creaturePicks.filter((p) => cardManaValue(p.card) === minMv);
      const battlefield = [...((working.battlefield || []) as any[])];
      for (const w of winners) {
        const cid = cardIdOf(w.card);
        const nextHand = getZoneCards(working, w.pid, 'hand').filter((c) => cardIdOf(c) !== cid);
        working = syncZoneCards(working, w.pid, 'hand', nextHand);
        battlefield.push({
          id: 'perm-' + cid,
          controller: w.pid,
          owner: w.pid,
          name: String(w.card?.name || cid),
          tapped: false,
          summoningSickness: true,
          enteredThisTurn: true,
          counters: {},
          card: { ...w.card, zone: 'battlefield' },
        });
        putCards.push(w.card);
      }
      working = { ...(working as any), battlefield } as GameState;
    }
    return {
      applied: true,
      state: working,
      ctx,
      lastMovedCards: putCards,
      log: ['Each player chose a card in hand; put ' + putCards.length + ' lowest-MV creature(s) onto the battlefield'],
    };
  }

  // L. Sakashima's Will mode 1: 'Target opponent chooses a creature they control'
  if (/^target opponent chooses a creature they control$/.test(norm)) {
    const oppId = String(ctx.targetPlayerId || ctx.selectorContext?.targetPlayerId || activePlayers.find((id) => id !== controllerId) || '').trim();
    const battlefield = (state.battlefield || []) as any[];
    const own = battlefield.filter((p) => String(p?.controller || '') === oppId && isCreatureObj(p));
    const pick = own.find((p) => boundChosen.includes(String(p.id))) || own[0];
    const pickId = pick ? String(pick.id).trim() : '';
    return {
      applied: true,
      state,
      ctx: {
        ...ctx,
        ...(pickId ? { targetCreatureId: pickId, targetPermanentId: pickId } : {}),
        selectorContext: {
          ...(ctx.selectorContext || {}),
          ...(pickId ? { targetCreatureId: pickId, targetPermanentId: pickId, chosenObjectIds: [pickId] } : {}),
        },
      } as OracleIRExecutionContext,
      log: [pickId ? 'Target opponent chose creature ' + pickId : 'Target opponent controls no creatures'],
    };
  }

  // M. Livio and similar: 'Choose another target creature' when target is already bound
  if (/^choose another target creature$/.test(norm)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const battlefield = (state.battlefield || []) as any[];
    const boundTarget = String(ctx.targetCreatureId || ctx.targetPermanentId || boundChosen[0] || '').trim();
    const resolvedId = boundTarget || String(battlefield.find((p) => String(p?.id || '').trim() !== sourceId && isCreatureObj(p))?.id || '').trim();
    if (resolvedId) {
      return {
        applied: true,
        state,
        ctx: {
          ...ctx,
          targetCreatureId: resolvedId,
          targetPermanentId: resolvedId,
          selectorContext: { ...(ctx.selectorContext || {}), targetCreatureId: resolvedId, targetPermanentId: resolvedId, chosenObjectIds: [resolvedId] },
        } as OracleIRExecutionContext,
        log: ['Chose target creature ' + resolvedId],
      };
    }
  }

  // N. Deliver Unto Evil and similar: 'Otherwise, an opponent chooses <N> of them'
  if (/^(?:otherwise,\s+)?an opponent chooses (one|two|three|four|\d+) of them$/.test(norm)) {
    if (
      ctx.interactivePlayerChoices === true
      && (ctx.selectorContext as any)?.opponentSubsetChoiceAnswered !== true
    ) {
      return null;
    }
    return {
      applied: true,
      state,
      ctx,
      log: ['Opponent chose cards from among the targeted cards'],
    };
  }

  // O. Disciple of Caelus Nin and similar: 'starting with you, each player chooses up to <N> permanents they control'
  const eachUpToPerms = norm.match(/^(?:starting with you,\s+)?each player chooses up to (one|two|three|four|five|six|seven|eight|nine|ten|\d+) permanents? they control$/);
  if (eachUpToPerms) {
    const wMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const maxPerPlayer = wMap[eachUpToPerms[1]] ?? (Number.parseInt(eachUpToPerms[1], 10) || 1);
    const battlefield = (state.battlefield || []) as any[];
    const players = (state.players || []) as any[];
    const ordered = [
      ...players.filter((p) => String(p?.id || '').trim() === controllerId),
      ...players.filter((p) => String(p?.id || '').trim() !== controllerId),
    ];
    const chosenIds: string[] = [];
    for (const p of ordered) {
      const pid = String(p?.id || '').trim();
      if (!pid) continue;
      const own = battlefield.filter((perm) => String(perm?.controller || '').trim() === pid);
      const preferred = own.filter((perm) => boundChosen.includes(String(perm?.id || '').trim()));
      const rest = own.filter((perm) => !boundChosen.includes(String(perm?.id || '').trim()));
      for (const perm of [...preferred, ...rest].slice(0, maxPerPlayer)) {
        const id = String(perm?.id || '').trim();
        if (id && !chosenIds.includes(id)) chosenIds.push(id);
      }
    }
    return {
      applied: true,
      state,
      ctx: {
        ...ctx,
        selectorContext: { ...(ctx.selectorContext || {}), chosenObjectIds: chosenIds },
      } as OracleIRExecutionContext,
      log: ['Each player chose up to ' + maxPerPlayer + ' permanent(s) they control (' + chosenIds.length + ' total)'],
    };
  }

  // P. Druid of Purification and similar: 'starting with you, each player may choose an artifact or enchantment you don't control'
  if (/^(?:starting with you,\s+)?each player (?:may )?chooses? an? artifact or enchantment you don't control$/.test(norm)) {
    const battlefield = (state.battlefield || []) as any[];
    const players = (state.players || []) as any[];
    const ordered = [
      ...players.filter((p) => String(p?.id || '').trim() === controllerId),
      ...players.filter((p) => String(p?.id || '').trim() !== controllerId),
    ];
    const eligible = battlefield.filter((perm) => {
      if (String(perm?.controller || '').trim() === controllerId) return false;
      const tl = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
      return tl.includes('artifact') || tl.includes('enchantment');
    });
    const chosenIds: string[] = [];
    for (const _p of ordered) {
      const pick =
        eligible.find((perm) => boundChosen.includes(String(perm?.id || '').trim()) && !chosenIds.includes(String(perm?.id || '').trim())) ||
        eligible.find((perm) => !chosenIds.includes(String(perm?.id || '').trim())) ||
        eligible[0];
      const id = String(pick?.id || '').trim();
      if (id && !chosenIds.includes(id)) chosenIds.push(id);
    }
    return {
      applied: true,
      state,
      ctx: {
        ...ctx,
        selectorContext: { ...(ctx.selectorContext || {}), chosenObjectIds: chosenIds },
      } as OracleIRExecutionContext,
      log: ['Each player chose artifact/enchantment not controlled by ' + controllerId + ' (' + chosenIds.length + ' total)'],
    };
  }

  return null;
}
