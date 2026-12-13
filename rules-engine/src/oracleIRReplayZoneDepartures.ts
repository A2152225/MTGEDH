/**
 * Replay mutations for cards a step moved between a player's library, hand, graveyard, exile and the battlefield
 *   when the step result named none.
 * Origin parent: oracleIRExecutorMainLoop.ts (applyHandledStepResult) via oracleIRReplayBattlefieldDepartures.ts.
 * Cluster: "Look at the top N cards, put one into your hand and the rest into your graveyard / on the bottom",
 *   "Exile the top card of your library", "Return a creature card from among them to your hand", "Investigate",
 *   "Put a creature card from your library onto the battlefield" and similar steps. They move cards between those
 *   zones (and reorder the library) or put new tokens / cards onto the battlefield without a replay mutation, so a
 *   reload undid them.
 * Public entry symbols: snapshotZonesBeforeStep, collectZoneDepartureReplayMutations.
 *
 * Step handlers rewrite player zones in place, so a "before" GameState cannot be compared after the fact. The main
 * loop copies each zone (and the battlefield ids) before the step (snapshotZonesBeforeStep) and this module diffs the
 * copy against the state after it.
 * - A card that left its zone and now sits in another player zone is saved as effectProgramZoneMove with the zone it
 *   landed in (committed destination: replacement effects and exile triggers are not re-run on replay).
 * - A card that left a zone and now has a permanent that was not on the battlefield before is saved as a zone move
 *   to the battlefield with that permanent id.
 * - A token permanent that was not on the battlefield before is saved as createToken.
 * - If the cards that stayed in a library changed order (rest on the bottom), the final order is saved too.
 * - A card that left its graveyard, hand or exile and now sits in a library ("shuffle target cards from your graveyard
 *   into your library") is saved as a move to that library, followed by the library's final order.
 * Cards that entered the stack are left to their own savers.
 */
import type { GameState, PlayerID } from '../../shared/src';
import { buildCreateTokenReplayMutations, type OracleIRReplayMutation } from './oracleIRReplayMutations';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { arrivalPermanentState } from './oracleIRReplayArrivalState';

const SOURCE_ZONES = ['library', 'graveyard', 'exile', 'hand'] as const;
const LANDING_ZONES = ['hand', 'graveyard', 'exile', 'library'] as const;
const BATTLEFIELD_KEY = 'battlefield';

export type ZonesBeforeStep = ReadonlyMap<string, readonly any[]>;

/**
 * A player's own array wins even when it is empty. readPlayerZoneCards treats an emptied graveyard as "absent" and returns a
 * stale copy from state.zones, which hid every card a step had just taken out of it.
 */
function readZone(state: GameState, playerId: PlayerID, player: any, zone: (typeof SOURCE_ZONES)[number]): any[] {
  if (zone !== 'library' && Array.isArray(player?.[zone])) return [...player[zone]];
  return readPlayerZoneCards(state, playerId, player, zone);
}

function idOf(card: any): string {
  return String(card?.id || '').trim();
}

export function snapshotZonesBeforeStep(state: GameState): ZonesBeforeStep {
  const out = new Map<string, readonly any[]>();
  for (const player of (state.players || []) as any[]) {
    const playerId = String(player?.id || '').trim();
    if (!playerId) continue;
    for (const zone of SOURCE_ZONES) out.set(`${playerId}:${zone}`, readZone(state, playerId as PlayerID, player, zone));
  }
  out.set(BATTLEFIELD_KEY, (state.battlefield || []).map((perm: any) => ({ id: perm?.id })));
  return out;
}

function collectBattlefieldArrivals(zonesBefore: ZonesBeforeStep, after: GameState): OracleIRReplayMutation[] {
  const known = new Set((zonesBefore.get(BATTLEFIELD_KEY) || []).map(idOf));
  const arrived = (after.battlefield || []).filter((perm: any) => perm && idOf(perm) && !known.has(idOf(perm))) as any[];
  if (arrived.length === 0) return [];
  const mutations: OracleIRReplayMutation[] = buildCreateTokenReplayMutations(
    after,
    arrived.filter(perm => perm.isToken === true).map(idOf),
  );
  for (const perm of arrived) {
    if (perm.isToken === true) continue;
    const cardId = idOf(perm.card);
    if (!cardId) continue;
    for (const [key, cards] of zonesBefore) {
      if (key === BATTLEFIELD_KEY) continue;
      const card = cards.find(entry => idOf(entry) === cardId);
      if (!card) continue;
      const [ownerId, fromZone] = key.split(':') as [string, (typeof SOURCE_ZONES)[number]];
      mutations.push({
        kind: 'effectProgramZoneMove',
        playerId: String(perm.controller || ownerId) as PlayerID,
        fromPlayerId: ownerId as PlayerID,
        cardId,
        fromZone,
        toZone: 'battlefield',
        card: { ...card, zone: 'battlefield' },
        permanentId: idOf(perm),
        committedRemoval: 'move',
        ...arrivalPermanentState(perm),
      });
      break;
    }
  }
  return mutations;
}

export function collectZoneDepartureReplayMutations(zonesBefore: ZonesBeforeStep, after: GameState): OracleIRReplayMutation[] {
  const mutations: OracleIRReplayMutation[] = [];
  const enteredLibraries = new Set<PlayerID>();
  const players = (after.players || []) as any[];
  const landedIn = (cardId: string) => {
    for (const landing of players) {
      const landingId = String(landing?.id || '').trim() as PlayerID;
      const toZone = LANDING_ZONES.find(zone =>
        readZone(after, landingId, landing, zone).some(entry => idOf(entry) === cardId));
      if (toZone) return { landingId, toZone };
    }
    return null;
  };

  for (const [key, cardsBefore] of zonesBefore) {
    if (key === BATTLEFIELD_KEY || cardsBefore.length === 0) continue;
    const [ownerKey, fromZone] = key.split(':') as [string, (typeof SOURCE_ZONES)[number]];
    const ownerId = ownerKey as PlayerID;
    const afterOwner = players.find(entry => String(entry?.id || '') === ownerKey);
    const idsBefore = cardsBefore.map(idOf).filter(Boolean);
    const idsAfter = readZone(after, ownerId, afterOwner, fromZone).map(idOf).filter(Boolean);
    const afterSet = new Set(idsAfter);
    const beforeSet = new Set(idsBefore);
    if (fromZone === 'library' && idsAfter.some(id => !beforeSet.has(id))) continue;

    for (const card of cardsBefore) {
      const cardId = idOf(card);
      if (!cardId || afterSet.has(cardId)) continue;
      const landed = landedIn(cardId);
      if (!landed || (landed.toZone === fromZone && landed.landingId === ownerKey)) continue;
      // A library-to-library move (other than a reorder) is left to the step that did it.
      if (landed.toZone === 'library' && fromZone === 'library') continue;
      if (landed.toZone === 'library') enteredLibraries.add(landed.landingId);
      mutations.push({
        kind: 'effectProgramZoneMove',
        playerId: landed.landingId,
        fromPlayerId: ownerId,
        cardId,
        fromZone,
        toZone: landed.toZone,
        card: { ...card, zone: landed.toZone },
        ...(landed.toZone === 'library' ? { libraryPlacement: 'bottom' as const } : {}),
        committedRemoval: 'move',
      });
    }

    if (fromZone === 'library') {
      const staying = idsBefore.filter(id => afterSet.has(id));
      if (staying.length > 1 && staying.join('|') !== idsAfter.join('|')) {
        mutations.push({ kind: 'shuffleLibrary', playerId: ownerId, shuffledLibraryIds: idsAfter });
      }
    }
  }
  // Cards that entered a library went in at the bottom; save the order they ended up in (shuffle effects).
  for (const playerId of enteredLibraries) {
    const player = players.find(entry => String(entry?.id || '') === String(playerId));
    const shuffledLibraryIds = readPlayerZoneCards(after, playerId, player, 'library').map(idOf).filter(Boolean);
    mutations.push({ kind: 'shuffleLibrary', playerId, shuffledLibraryIds });
  }
  return [...mutations, ...collectBattlefieldArrivals(zonesBefore, after)];
}
