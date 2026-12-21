// server/src/socket/restoreActionGate.ts
// Socket middleware: hold game-scoped packets while that game is restoring.
//
// performUndo and restart restores replay the event log with replayAsync, which
// yields to the event loop. A client packet (priority pass, auto-pass, cast...)
// handled in that window mutated the half-rebuilt game, while db appendEvent
// refuses every write during a restore, so the mutation was never persisted.
// That unlogged live change (e.g. a step advance after an undo) made every later
// replay/undo drift from live play. Packets for a restoring game now wait until
// the restore settles and then run in arrival order against the rebuilt state,
// so they persist normally.
import { isGameRestoring, whenGameRestoreSettled } from "../gameRestoreState.js";
import { debug } from "../utils/debug.js";

/** Safety valve so a wedged restore can never hold a packet forever. */
export const RESTORE_GATE_TIMEOUT_MS = 120_000;

function packetGameId(packet: unknown[]): string {
  try {
    const payload = Array.isArray(packet) ? packet[1] : undefined;
    const gameId = payload && typeof payload === "object" ? (payload as any).gameId : undefined;
    return typeof gameId === "string" ? gameId.trim() : "";
  } catch {
    return "";
  }
}

export function deferGamePacketWhileRestoring(
  packet: unknown[],
  next: (err?: Error) => void,
): void {
  const gameId = packetGameId(packet);
  if (!gameId || !isGameRestoring(gameId)) {
    next();
    return;
  }
  debug(2, "[restoreGate] holding " + String(packet?.[0] || "") + " for " + gameId + " until restore settles");
  let released = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    if (released) return;
    released = true;
    if (timer) clearTimeout(timer);
    next();
  };
  timer = setTimeout(release, RESTORE_GATE_TIMEOUT_MS);
  void whenGameRestoreSettled(gameId).then(release, release);
}
