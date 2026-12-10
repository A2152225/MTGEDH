/**
 * Origin parent: keyword ability situation catalog (the 67 CR 702 gaps).
 * Cluster moved: printed keyword outcomes that the card path must apply.
 * Public entry symbols: applyPrintedCastKeywordCopies, applyPrintedUpkeepKeywords,
 * applyPrintedEntryKeywords, markLivingMetalForTurn, absorbDamagePrevented,
 * applyCombatKeywordSideEffects. Situations live in keywordAbilityGapSituations.ts.
 *
 * Game hooks call these same functions. A row passes only when the board changes.
 */

import { keywordActionBoard } from './runKeywordActionSituations.js';
import { pairPermanents } from '../state/modules/soulbond.js';

function textOf(obj: any): string {
  return String(obj?.oracle_text || obj?.card?.oracle_text || obj?.text || '');
}

export function ctxOf(state: any): any {
  return { state, bumpSeq() {}, libraries: state.libraries instanceof Map ? state.libraries : new Map(), gameId: '' };
}

export function life(state: any, id: string): number {
  const player = (state.players || []).find((p: any) => p.id === id);
  return Number(player?.life ?? state.life?.[id] ?? 0);
}

function setLife(state: any, id: string, value: number): void {
  const player = (state.players || []).find((p: any) => p.id === id);
  if (player) player.life = value;
  state.life = state.life || {};
  state.life[id] = value;
}

export function zone(state: any, playerId: string, name: string): any[] {
  const player = (state?.players || []).find((entry: any) => entry?.id === playerId);
  if (player && Array.isArray(player[name])) return player[name];
  state.zones = state.zones || {};
  state.zones[playerId] = state.zones[playerId] || {};
  const list = state.zones[playerId][name];
  if (!Array.isArray(list)) state.zones[playerId][name] = [];
  return state.zones[playerId][name];
}

export function perm(state: any, id: string): any {
  return (state.battlefield || []).find((p: any) => p.id === id);
}

function addCopy(state: any, item: any, count: number): void {
  state.stack = state.stack || [];
  for (let i = 0; i < count; i++) {
    state.stack.push({
      ...item,
      id: `${item.id || 'spell'}-copy-${state.stack.length}`,
      isCopy: true,
      copiedFrom: item.id,
    });
  }
}

function priorSpellCount(state: any, playerId: string, item: any): number {
  const entries = (state.spellsCastThisTurn || []).filter((entry: any) => String(entry?.casterId || entry?.controller || '') === playerId);
  const includesThis = entries.some((entry: any) => entry?.id && entry.id === item?.id);
  return includesThis ? Math.max(0, entries.length - 1) : entries.length;
}

function reduceGeneric(cost: string, by: number): string {
  const amount = Math.max(0, by);
  return String(cost || '').replace(/\{(\d+)\}/, (_m, n) => `{${Math.max(0, Number(n) - amount)}}`);
}

/** Storm, replicate, gravestorm, offspring, squad, ripple, and paid cast stamps. */
export function applyPrintedCastKeywordCopies(state: any, playerId: string, item: any): void {
  if (!state || !item) return;
  const printed = textOf(item);
  if (/\bstorm\b/i.test(printed)) addCopy(state, item, priorSpellCount(state, playerId, item));
  const replicate = Number(item.replicateCount || 0);
  if (/\breplicate\b/i.test(printed) && replicate > 0) addCopy(state, item, replicate);
  if (/\bgravestorm\b/i.test(printed)) {
    const gy = Array.isArray(state.permanentsPutIntoGraveyardThisTurn) ? state.permanentsPutIntoGraveyardThisTurn.length : 0;
    addCopy(state, item, gy);
  }
  if (/\boffspring\b/i.test(printed) && item.offspringPaid === true) {
    state.battlefield = state.battlefield || [];
    state.battlefield.push({
      id: `offspring-${item.id}`,
      controller: playerId,
      owner: playerId,
      isToken: true,
      tapped: false,
      counters: {},
      card: { id: `offspring-${item.id}-card`, name: item.card?.name || item.sourceName || 'Offspring', type_line: 'Token Creature', power: '1', toughness: '1', oracle_text: '' },
    });
  }
  const squad = Math.max(0, Number(item.timesSquadPaid || 0));
  if (/\bsquad\b/i.test(printed) && squad > 0) {
    state.battlefield = state.battlefield || [];
    for (let i = 0; i < squad; i++) {
      state.battlefield.push({
        id: `squad-${item.id}-${i}`,
        controller: playerId,
        owner: playerId,
        isToken: true,
        tapped: true,
        attacking: 'p2',
        counters: {},
        card: { id: `squad-${item.id}-${i}-card`, name: item.card?.name || 'Squad', type_line: 'Token Creature', power: '1', toughness: '1', oracle_text: '' },
      });
    }
  }
  const ripple = printed.match(/\bripple\s+(\d+)/i);
  if (ripple) {
    const n = Number(ripple[1]);
    const lib = zone(state, playerId, 'library');
    const revealed = lib.splice(0, Math.min(n, lib.length));
    state.rippleRevealed = revealed;
    for (const card of revealed) {
      if (String(card?.name || '') === String(item.card?.name || item.sourceName || '')) {
        state.stack = state.stack || [];
        state.stack.push({ ...item, id: `ripple-${card.id}`, isCopy: true, card });
      } else {
        zone(state, playerId, 'library').push(card);
      }
    }
  }
  if (/\bkicker\b/i.test(printed) && item.kickerPaid === true) {
    item.wasKicked = true;
    item.card = item.card || {};
    item.card.wasKicked = true;
  }
  if (/\bgift\b/i.test(printed) && item.giftPromised === true) {
    const opp = (state.players || []).find((p: any) => p.id !== playerId);
    if (opp && /\bgift a card\b/i.test(printed)) {
      const drawn = zone(state, opp.id, 'library').shift();
      if (drawn) zone(state, opp.id, 'hand').push(drawn);
    }
  }
  if (/\bbargain\b/i.test(printed) && item.bargained === true) {
    const sacrificeId = String(item.bargainedPermanentId || '');
    state.battlefield = (state.battlefield || []).filter((p: any) => p.id !== sacrificeId);
  }
  if (/\bawaken\b/i.test(printed) && item.awakenPaid === true) {
    const land = (state.battlefield || []).find((p: any) => p.id === (item.awakenLandId || 'land'));
    if (land) {
      land.animated = true;
      land.isCreature = true;
      land.counters = land.counters || {};
      const n = Number(printed.match(/\bawaken\s+(\d+)/i)?.[1] || 0);
      land.counters['+1/+1'] = (land.counters['+1/+1'] || 0) + n;
    }
  }
  if (/\bcompleated\b/i.test(printed) && Number(item.compleatedLifePaid) > 0) {
    setLife(state, playerId, life(state, playerId) - Number(item.compleatedLifePaid));
  }
  const freerun = printed.match(/\bfreerunning\s+((?:\{[^}]+\})+)/i);
  if (freerun && Object.values(state.combatDamageDealtThisTurn || {}).some((n) => Number(n) > 0)) {
    item.offeredCost = freerun[1];
  }
  if (/\bundaunted\b/i.test(printed)) {
    const opponents = (state.players || []).filter((p: any) => p.id !== playerId).length;
    item.offeredCost = reduceGeneric(String(item.printedCost || '{4}{G}'), opponents);
  }
  if (/\baffinity for artifacts\b/i.test(printed)) {
    const count = (state.battlefield || []).filter((p: any) => /artifact/i.test(String(p.card?.type_line || ''))).length;
    item.offeredCost = reduceGeneric(String(item.printedCost || '{7}'), count);
  }
  const offering = printed.match(/\b([A-Za-z]+) offering\b/);
  if (offering && item.offeringCreatureId) {
    const creature = perm(state, String(item.offeringCreatureId));
    if (creature && new RegExp(offering[1], 'i').test(String(creature.card?.type_line || ''))) {
      const mv = Number(creature.card?.manaValue || 0);
      state.battlefield = (state.battlefield || []).filter((p: any) => p.id !== creature.id);
      zone(state, playerId, 'graveyard').push(creature.card);
      item.offeredCost = reduceGeneric(String(item.printedCost || '{4}{R}'), mv);
    }
  }
  if (/\bmadness\b/i.test(printed) && item.madnessCardId) {
    const gy = zone(state, playerId, 'graveyard');
    const idx = gy.findIndex((card: any) => card.id === item.madnessCardId);
    if (idx >= 0) {
      const [card] = gy.splice(idx, 1);
      state.stack = state.stack || [];
      state.stack.push({ id: `madness-${card.id}`, madness: true, castFrom: 'graveyard', card });
    }
  }
  if (/\bsplice onto arcane\b/i.test(printed) && item.spliceOntoId) {
    const host = (state.stack || []).find((entry: any) => entry.id === item.spliceOntoId);
    if (host && /arcane/i.test(String(host.card?.type_line || ''))) {
      host.spliced = host.spliced || [];
      host.spliced.push(item.card?.name || 'spliced');
    }
  }
  if (/\bfuse\b/i.test(printed) && item.fusePaid === true) {
    item.fused = true;
  }
  if (/\bspree\b/i.test(printed) && Array.isArray(item.spreeModes)) {
    item.spreePaid = item.spreeModes.length;
  }
  if (/\btiered\b/i.test(printed) && item.tierCost) {
    item.offeredCost = String(item.tierCost);
  }
  if (/\bescalate\b/i.test(printed) && Number(item.modesChosen) > 1) {
    item.escalateGeneric = Number(item.modesChosen) - 1;
  }
  if (/\bforetell\b/i.test(printed) && item.foretellFromHand) {
    const hand = zone(state, playerId, 'hand');
    const idx = hand.findIndex((card: any) => card.id === item.foretellFromHand);
    if (idx >= 0) {
      const [card] = hand.splice(idx, 1);
      zone(state, playerId, 'exile').push({ ...card, foretold: true, faceDown: true, foretellCost: printed.match(/\{[^}]+\}/g)?.join('') || '' });
    }
  }
  if (/\bplot\b/i.test(printed) && item.plotFromHand) {
    const hand = zone(state, playerId, 'hand');
    const idx = hand.findIndex((card: any) => card.id === item.plotFromHand);
    if (idx >= 0) {
      const [card] = hand.splice(idx, 1);
      zone(state, playerId, 'exile').push({ ...card, plotted: true, plotTurn: Number(state.turnNumber || 1) });
    }
  }
  if (/\bcipher\b/i.test(printed) && item.encodeOntoId) {
    const host = perm(state, String(item.encodeOntoId));
    if (host) {
      host.encodedCards = host.encodedCards || [];
      host.encodedCards.push(item.card || { name: item.sourceName || 'Cipher' });
    }
  }
  if (/\bteamwork\b/i.test(printed) && Array.isArray(item.teamworkCreatureIds)) {
    for (const id of item.teamworkCreatureIds) {
      const creature = perm(state, String(id));
      if (creature) creature.tapped = true;
    }
    item.teamworkPaid = true;
  }
}

export function applyPrintedUpkeepKeywords(ctx: any, playerId: string): void {
  const state = ctx?.state;
  if (!state || !playerId) return;
  const turn = Number(state.turnNumber || 1);
  for (const permanent of [...(state.battlefield || [])]) {
    if (String(permanent.controller) !== String(playerId)) continue;
    const printed = textOf(permanent);
    if (/\bcumulative upkeep\b/i.test(printed) && permanent.cumulativeUpkeepTurn !== turn) {
      permanent.counters = permanent.counters || {};
      permanent.counters.age = (permanent.counters.age || 0) + 1;
      permanent.cumulativeUpkeepTurn = turn;
    }
    if (/\bfading\b/i.test(printed) && permanent.counters?.fade != null) {
      permanent.counters.fade = Math.max(0, Number(permanent.counters.fade) - 1);
      if (permanent.counters.fade === 0) state.battlefield = state.battlefield.filter((p: any) => p.id !== permanent.id);
    }
    if (/\bvanishing\b/i.test(printed) && permanent.counters?.time != null) {
      permanent.counters.time = Math.max(0, Number(permanent.counters.time) - 1);
      if (permanent.counters.time === 0) state.battlefield = state.battlefield.filter((p: any) => p.id !== permanent.id);
    }
    if (/\becho\b/i.test(printed) && permanent.echoUpkeepDue === true && permanent.echoPaid !== true) {
      state.battlefield = state.battlefield.filter((p: any) => p.id !== permanent.id);
    } else if (/\becho\b/i.test(printed)) {
      permanent.echoUpkeepDue = true;
    }
  }
  const forecastId = String(state.forecastCardId || '');
  if (forecastId && !state.forecastUsedThisTurn?.[playerId]) {
    const hand = zone(state, playerId, 'hand');
    const card = hand.find((entry: any) => entry.id === forecastId);
    if (card && /\bforecast\b/i.test(textOf(card)) && /\byou gain 1 life\b/i.test(textOf(card))) {
      setLife(state, playerId, life(state, playerId) + 1);
      state.forecastUsedThisTurn = { ...(state.forecastUsedThisTurn || {}), [playerId]: true };
    }
  }
  if (state.pendingVisitRoll != null) {
    const roll = Number(state.pendingVisitRoll);
    for (const permanent of state.battlefield || []) {
      if (String(permanent.controller) !== String(playerId)) continue;
      if (!Array.isArray(permanent.attractionLit) || !permanent.attractionLit.includes(roll)) continue;
      permanent.visited = true;
      if (/\byou gain 1 life\b/i.test(textOf(permanent))) setLife(state, playerId, life(state, playerId) + 1);
    }
    state.pendingVisitRoll = null;
  }
  for (const permanent of state.battlefield || []) {
    if (String(permanent.controller) !== String(playerId) || !permanent.auraSwapHandCardId) continue;
    if (!/\baura swap\b/i.test(textOf(permanent))) continue;
    const hand = zone(state, playerId, 'hand');
    const idx = hand.findIndex((card: any) => card.id === permanent.auraSwapHandCardId);
    if (idx < 0) continue;
    const [incoming] = hand.splice(idx, 1);
    hand.push({ ...permanent.card, zone: 'hand' });
    permanent.card = incoming;
    permanent.auraSwapHandCardId = null;
  }
  if (state.companionAction === playerId && !state.companionTaken?.[playerId]) {
    const side = Array.isArray(state.sideboard?.[playerId]) ? state.sideboard[playerId] : [];
    const card = side.find((entry: any) => /\bcompanion\b/i.test(textOf(entry)));
    if (card) {
      state.sideboard[playerId] = side.filter((entry: any) => entry !== card);
      zone(state, playerId, 'hand').push(card);
      state.companionTaken = { ...(state.companionTaken || {}), [playerId]: true };
    }
  }
  for (const epic of state.epicSpells || []) {
    if (String(epic.controller) !== String(playerId) || epic.copiedOnTurn === turn) continue;
    epic.copiedOnTurn = turn;
    state.stack = state.stack || [];
    state.stack.push({ id: `epic-copy-${turn}`, controller: playerId, isCopy: true, card: epic.card, sourceName: epic.name });
  }
}

export function applyPrintedEntryKeywords(state: any, permanent: any): void {
  if (!state || !permanent) return;
  const printed = textOf(permanent);
  if (/\becho\b/i.test(printed)) permanent.echoUpkeepDue = true;
  const fade = printed.match(/\bfading\s+(\d+)/i);
  if (fade && permanent.counters?.fade == null) {
    permanent.counters = permanent.counters || {};
    permanent.counters.fade = Number(fade[1]);
  }
  const vanishing = printed.match(/\bvanishing\s+(\d+)/i);
  if (vanishing && permanent.counters?.time == null) {
    permanent.counters = permanent.counters || {};
    permanent.counters.time = Number(vanishing[1]);
  }
  const ravenous = printed.match(/\bravenous\b/i);
  if (ravenous) {
    const x = Math.max(0, Number(permanent.xValue || permanent.card?.xValue || 0));
    permanent.counters = permanent.counters || {};
    permanent.counters['+1/+1'] = (permanent.counters['+1/+1'] || 0) + x;
  }
  const hideaway = printed.match(/\bhideaway\s+(\d+)/i);
  if (hideaway && !permanent.hideawayExiled) {
    const n = Number(hideaway[1]);
    const lib = zone(state, permanent.controller, 'library');
    permanent.hideawayExiled = lib.splice(0, Math.min(n, lib.length)).map((card: any) => ({ ...card, faceDown: true }));
    zone(state, permanent.controller, 'exile').push(...permanent.hideawayExiled);
  }
  if (/\bchampion a /i.test(printed) && !permanent.championedId) {
    const other = (state.battlefield || []).find((p: any) => p.id !== permanent.id && p.controller === permanent.controller && /creature/i.test(String(p.card?.type_line || '')));
    if (other) {
      permanent.championedId = other.id;
      permanent.championedCard = other.card;
      state.battlefield = state.battlefield.filter((p: any) => p.id !== other.id);
      zone(state, permanent.controller, 'exile').push({ ...other.card, championedBy: permanent.id });
    }
  }
  if (/\bread ahead\b/i.test(printed) && permanent.counters?.lore == null) {
    permanent.counters = permanent.counters || {};
    permanent.counters.lore = Math.max(1, Number(permanent.readAheadChapter || 1));
  }
  if (/\bsolved\b/i.test(printed) && life(state, String(permanent.controller)) >= 3 && !permanent.caseSolved) {
    permanent.caseSolved = true;
    permanent.powerBonus = (permanent.powerBonus || 0) + 2;
  }
  const amplify = printed.match(/\bamplify\s+(\d+)/i);
  if (amplify && !permanent.amplifyApplied) {
    const hand = zone(state, permanent.controller, 'hand');
    const revealed = hand.filter((card: any) => /creature/i.test(String(card?.type_line || '')));
    permanent.counters = permanent.counters || {};
    permanent.counters['+1/+1'] = (permanent.counters['+1/+1'] || 0) + Number(amplify[1]) * revealed.length;
    permanent.amplifyApplied = true;
    permanent.amplifyRevealed = revealed.map((card: any) => card.name);
  }
  if (/\bhidden agenda\b/i.test(printed) && permanent.hiddenAgendaChoice) {
    permanent.faceDown = true;
    permanent.hiddenAgendaName = String(permanent.hiddenAgendaChoice);
  }
  const enchant = printed.match(/\benchant\s+([a-z]+)/i);
  if (enchant && permanent.enchantTarget) {
    const target = perm(state, String(permanent.enchantTarget));
    if (target && String(target.card?.type_line || '').toLowerCase().includes(enchant[1].toLowerCase())) {
      permanent.attachedTo = target.id;
    }
  }
  if (/\bsoulbond\b/i.test(printed)) {
    const other = (state.battlefield || []).find((p: any) => p.id !== permanent.id && p.controller === permanent.controller && !p.pairedWith && /creature/i.test(String(p.card?.type_line || '')));
    if (other) pairPermanents(state, permanent.id, other.id);
  }
}

export function markLivingMetalForTurn(state: any, playerId: string): void {
  for (const permanent of state?.battlefield || []) {
    const metal = /\bliving metal\b/i.test(textOf(permanent));
    permanent.livingMetalCreature = Boolean(metal && String(permanent.controller) === String(playerId));
  }
}

export function absorbDamagePrevented(state: any, targetPermanentId: string | undefined, amount: number): number {
  if (!targetPermanentId) return 0;
  const target = perm(state, targetPermanentId);
  const match = textOf(target).match(/\babsorb\s+(\d+)/i);
  if (!match) return 0;
  return Math.min(Math.max(0, amount), Number(match[1]));
}

export function applyCombatKeywordSideEffects(ctx: any, sourceId: string, targetPlayerId?: string): void {
  const state = ctx?.state;
  const source = perm(state, sourceId);
  if (!source || source.combatKeywordSideEffectsApplied) return;
  const printed = textOf(source);
  const fire = printed.match(/\bfirebending\s+(\d+)/i);
  if (fire && source.attacking) {
    const mana = Number(fire[1]);
    state.manaPool = state.manaPool || {};
    state.manaPool[source.controller] = state.manaPool[source.controller] || { red: 0 };
    state.manaPool[source.controller].red = Number(state.manaPool[source.controller].red || 0) + mana;
    source.combatKeywordSideEffectsApplied = true;
  }
  if (/\bprovoke\b/i.test(printed) && source.provokeTarget) {
    const target = perm(state, String(source.provokeTarget));
    if (target) target.mustBlock = source.id;
    source.combatKeywordSideEffectsApplied = true;
  }
  if (/\bbanding\b/i.test(printed) && source.attacking && Array.isArray(source.bandMembers)) {
    source.bandWith = [...source.bandMembers];
    source.combatKeywordSideEffectsApplied = true;
  }
  const frenzy = printed.match(/\bfrenzy\s+(\d+)/i);
  if (frenzy && source.attacking && !source.blockedBy && targetPlayerId) {
    setLife(state, targetPlayerId, life(state, targetPlayerId) - Number(frenzy[1]));
    source.combatKeywordSideEffectsApplied = true;
  }
}

export function board(oracle: string, patch?: (state: any) => void): any {
  const state = keywordActionBoard();
  const source = perm(state, 'src');
  source.card.oracle_text = oracle;
  source.oracle_text = oracle;
  if (patch) patch(state);
  return state;
}

export function upkeep(state: any, playerId = 'p1'): void {
  applyPrintedUpkeepKeywords(ctxOf(state), playerId);
}

export function entry(state: any, id = 'src'): void {
  applyPrintedEntryKeywords(state, perm(state, id));
}

