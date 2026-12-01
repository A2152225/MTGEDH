// client/src/components/BecomeAuraEndEffectContext.tsx
// Provides the server-emitted Licid "end this effect" actions to battlefield
// overlays and the existing card context menu, without growing the seat modules.

import React, { createContext, useCallback, useContext, useMemo } from 'react';
import { socket } from '../socket';
import {
  becomeAuraEndEffectDisabledReason,
  emitEndBecomeAuraEffect,
  findBecomeAuraEndEffectAction,
  readBecomeAuraEndEffectActions,
  type BecomeAuraEndEffectAction,
} from '../utils/becomeAuraEndEffectUi';

type BecomeAuraEndEffectContextValue = {
  actions: BecomeAuraEndEffectAction[];
  onEndEffect: (permanentId: string) => boolean;
};

const BecomeAuraEndEffectContext = createContext<BecomeAuraEndEffectContextValue>({
  actions: [],
  onEndEffect: () => false,
});

export function BecomeAuraEndEffectProvider({
  view,
  gameId,
  children,
}: {
  view?: unknown;
  gameId?: string;
  children: React.ReactNode;
}) {
  const actions = useMemo(() => readBecomeAuraEndEffectActions(view), [view]);
  const onEndEffect = useCallback((permanentId: string) => {
    return emitEndBecomeAuraEffect(socket.emit.bind(socket), gameId, permanentId);
  }, [gameId]);
  const value = useMemo(() => ({ actions, onEndEffect }), [actions, onEndEffect]);
  return (
    <BecomeAuraEndEffectContext.Provider value={value}>
      {children}
    </BecomeAuraEndEffectContext.Provider>
  );
}

export function useBecomeAuraEndEffectAction(permanentId?: string): {
  action: BecomeAuraEndEffectAction | undefined;
  disabledReason: string | undefined;
  onEndEffect: (permanentId: string) => boolean;
} {
  const { actions, onEndEffect } = useContext(BecomeAuraEndEffectContext);
  const action = findBecomeAuraEndEffectAction(actions, permanentId);
  return {
    action,
    disabledReason: becomeAuraEndEffectDisabledReason(action),
    onEndEffect,
  };
}