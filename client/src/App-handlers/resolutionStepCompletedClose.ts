// Server resolutionTimeChoiceDefaultAnswer.ts answers a timed-out or stalled resolution-time choice
// and emits resolutionStepCompleted { gameId, stepId, success: true, reason: 'timeout' | 'stall' }.
// Normal completions emit the same event without a reason (the answering client already closed its modal).
// Public: useResolutionStepCompletedClose.
import { useEffect, useRef } from "react";
import { socket } from "../socket";
import { toast } from "../components/ToastHost";

type Setter = (updater: (prev: any) => any) => void;

export function useResolutionStepCompletedClose(p: {
  gameId: string | undefined;
  closers: Array<{ data: Setter; idKey: string; open: Setter }>;
  setMinimizedResolutionStep: Setter;
  setActiveResolutionPrompt: Setter;
}) {
  const latest = useRef(p);
  latest.current = p;
  useEffect(() => {
    const handler = (payload: { gameId?: string; stepId?: string; success?: boolean; reason?: string }) => {
      const cur = latest.current;
      if (!payload || payload.gameId !== cur.gameId) return;
      const stepId = String(payload.stepId || '');
      if (!stepId) return;
      const matches = (prev: any, key: string) => Boolean(prev) && String(prev[key] || '') === stepId;
      for (const c of cur.closers) {
        c.data((prev: any) => {
          if (!matches(prev, c.idKey)) return prev;
          c.open(() => false);
          return null;
        });
      }
      cur.setMinimizedResolutionStep((prev: any) => (matches(prev, 'stepId') ? null : prev));
      cur.setActiveResolutionPrompt((prev: any) => (matches(prev, 'stepId') ? null : prev));
      if (payload.reason === 'timeout' || payload.reason === 'stall') {
        toast.info('Timed out, default chosen');
      }
    };
    socket.on('resolutionStepCompleted', handler);
    return () => {
      socket.off('resolutionStepCompleted', handler);
    };
  }, []);
}
