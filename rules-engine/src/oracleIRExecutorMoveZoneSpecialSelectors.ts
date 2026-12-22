/**
 * Generic special move_zone selector handlers extracted from
 * oracleIRExecutorMoveZoneGuardsUnsupportedSelectorEarlyOut.ts:
 * - "You may put one of those cards onto the battlefield if it has the same name as a permanent" (Mitotic Manipulation)
 * - "For each of those tokens, you may put an Aura card from your hand and/or graveyard onto the battlefield attached to it" (Liberated Livestock)
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';

function readZone(state: any, playerId: string, zone: string): any[] {
  const player = (state.players || []).find((p: any) => String(p?.id || '') === playerId);
  if (Array.isArray(player?.[zone])) return [...player[zone]];
  if (Array.isArray(state.zones?.[playerId]?.[zone])) return [...state.zones[playerId][zone]];
  return [];
}

function writeZone(state: any, playerId: string, zone: string, cards: any[]): any {
  const nextPlayers = (state.players || []).map((p: any) =>
    String(p?.id || '') === playerId ? { ...p, [zone]: cards } : p,
  );
  const prevZones = state.zones || {};
  const prevPz = prevZones[playerId] || {};
  const countKey = zone + 'Count';
  return {
    ...state,
    players: nextPlayers,
    zones: {
      ...prevZones,
      [playerId]: { ...prevPz, [zone]: cards, [countKey]: cards.length },
    },
  };
}

export function tryApplyMoveZoneSpecialSelector(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, runtime } = args;
  const stateAny: any = (args as any).nextState ?? (args as any).state;
  if (!stateAny) return undefined;
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  const norm = raw.toLowerCase();
  const controllerId = String(ctx.controllerId || '').trim() as PlayerID;

  // 1. "You may put one of those cards onto the battlefield if it has the same name as a permanent" (Mitotic Manipulation)
  if (step.to === 'battlefield' && /one of those cards/.test(norm) && /same name as a permanent/.test(norm)) {
    const bfNames = new Set(
      ((stateAny.battlefield || []) as any[])
        .map((p: any) => String(p?.card?.name || p?.name || '').trim().toLowerCase())
        .filter(Boolean),
    );
    const looked: any[] = [
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime!.lastMovedCards : []),
      ...(Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : []),
    ];
    const lib = readZone(stateAny, controllerId, 'library');
    const pool = looked.length > 0 ? looked : lib.slice(0, 7);
    const match = pool.find((c: any) => bfNames.has(String(c?.name || c?.card?.name || "").trim().toLowerCase()));
    if (!match) {
      return { applied: true, state: stateAny as GameState, log: ["No looked-at card shares a name with a permanent"] };
    }
    const matchId = String(match?.id || '').trim();
    const nextLib = lib.filter((c: any) => String(c?.id || '') !== matchId);
    const withLib = writeZone(stateAny, controllerId, 'library', nextLib);
    const perm = {
      id: 'perm-' + (matchId || Math.random().toString(36).slice(2, 8)),
      controller: controllerId,
      owner: controllerId,
      tapped: false,
      summoningSickness: /\bcreature\b/i.test(String(match?.type_line || "")),
      counters: {},
      card: { ...match, zone: "battlefield" },
    };
    const nextState: any = { ...withLib, battlefield: [...(withLib.battlefield || []), perm] };
    return {
      applied: true,
      state: nextState as GameState,
      log: [controllerId + " put " + String(match?.name || "a card") + " onto the battlefield"],
      lastMovedCards: [match],
    };
  }

  // 2. "For each of those tokens, you may put an Aura card from your hand and/or graveyard onto the battlefield attached to it" (Liberated Livestock)
  if (step.to === 'battlefield' && /for each of those tokens/.test(norm) && /aura card/.test(norm) && /attached to it/.test(norm)) {
    const tokenIds: string[] = [
      ...(Array.isArray((runtime as any)?.lastCreatedTokenIds) ? (runtime as any).lastCreatedTokenIds : []),
      ...(Array.isArray((ctx as any).lastCreatedTokenIds) ? (ctx as any).lastCreatedTokenIds : []),
    ].map((id: unknown) => String(id || "").trim()).filter(Boolean);
    const bf: any[] = Array.isArray(stateAny.battlefield) ? [...stateAny.battlefield] : [];
    const tokens = tokenIds.length > 0
      ? bf.filter((p: any) => tokenIds.includes(String(p?.id || "").trim()))
      : bf.filter((p: any) => p?.isToken === true && String(p?.controller || "") === controllerId);
    if (tokens.length === 0) {
      return { applied: true, state: stateAny as GameState, log: ["No tokens available to attach Auras to"] };
    }
    let hand = readZone(stateAny, controllerId, 'hand');
    let gy = readZone(stateAny, controllerId, 'graveyard');
    const newPerms: any[] = [];
    const moved: any[] = [];
    const log: string[] = [];
    const isAura = (c: any) => /\baura\b/i.test(String(c?.type_line || c?.card?.type_line || ""));
    for (const tok of tokens) {
      let idx = hand.findIndex(isAura);
      let picked: any = null;
      if (idx >= 0) {
        picked = hand.splice(idx, 1)[0];
      } else {
        idx = gy.findIndex(isAura);
        if (idx >= 0) picked = gy.splice(idx, 1)[0];
      }
      if (!picked) break;
      const tokId = String(tok.id || "").trim();
      const auraPerm = {
        id: 'perm-' + String(picked.id || Math.random().toString(36).slice(2, 8)),
        controller: controllerId,
        owner: controllerId,
        tapped: false,
        attachedTo: tokId,
        counters: {},
        card: { ...picked, zone: "battlefield" },
      };
      newPerms.push(auraPerm);
      moved.push(picked);
      log.push(controllerId + " put " + String(picked.name || "an Aura") + " onto the battlefield attached to " + String(tok?.card?.name || tokId));
    }
    if (newPerms.length === 0) {
      return { applied: true, state: stateAny as GameState, log: ["No Aura cards in hand or graveyard to attach"] };
    }
    let nextState = writeZone(stateAny, controllerId, 'hand', hand);
    nextState = writeZone(nextState, controllerId, 'graveyard', gy);
    nextState = { ...nextState, battlefield: [...(nextState.battlefield || []), ...newPerms] };
    return { applied: true, state: nextState as GameState, log, lastMovedCards: moved };
  }

  return undefined;
}
