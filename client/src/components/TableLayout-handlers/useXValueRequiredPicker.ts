/**
 * If the server answers X_VALUE_REQUIRED after an activation emitted without xValue,
 * reopen the existing X picker so the player can choose X and retry.
 *
 * Public entry symbols: useXValueRequiredPicker.
 */

import { useEffect, type MutableRefObject } from 'react';
import type { BattlefieldPermanent, KnownCardRef } from '../../../../shared/src';
import { socket } from '../../socket';
import { parseActivatedAbilities } from '../../utils/activatedAbilityParser';
import { removeXCountersPickerProps } from '../../utils/activatedAbilityParser-handlers/removeXCountersCost';
import type { LastEmitWithoutX, PendingXActivation } from './pendingXActivation';

function findBattlefieldPermanent(
  permanents: readonly BattlefieldPermanent[],
  permanentId: string,
): BattlefieldPermanent | undefined {
  return permanents.find((entry) => entry.id === permanentId)
    || permanents.find((entry) => {
      const ids = (entry as { groupedTokenIds?: unknown }).groupedTokenIds;
      return Array.isArray(ids) && ids.some((id: unknown) => String(id) === permanentId);
    });
}

export function useXValueRequiredPicker(args: {
  gameId?: string | null;
  allBattlefieldPerms: readonly BattlefieldPermanent[];
  battlefieldCardNames: Map<string, string>;
  setPendingXActivation: (value: PendingXActivation | null) => void;
  lastEmitWithoutXRef: MutableRefObject<LastEmitWithoutX | null>;
}): void {
  const {
    gameId,
    allBattlefieldPerms,
    battlefieldCardNames,
    setPendingXActivation,
    lastEmitWithoutXRef,
  } = args;

  useEffect(() => {
    const onError = (payload: { code?: unknown } | null | undefined) => {
      if (!gameId) return;
      if (String(payload?.code || '') !== 'X_VALUE_REQUIRED') return;
      const last = lastEmitWithoutXRef.current;
      if (!last) return;

      const perm = findBattlefieldPermanent(allBattlefieldPerms, last.permanentId);
      const card = perm?.card as KnownCardRef | undefined;
      const ability = card
        ? parseActivatedAbilities(card, (perm as { grantedAbilities?: readonly string[] } | undefined)?.grantedAbilities, {
          permanent: { ...(perm as BattlefieldPermanent), id: last.permanentId },
          battlefield: allBattlefieldPerms,
        }).find((entry) => entry.id === last.abilityId)
        : undefined;
      const counters = (perm as { counters?: Record<string, number> } | undefined)?.counters;
      const removeX = ability ? removeXCountersPickerProps(ability.cost, counters) : null;

      setPendingXActivation({
        permanentId: last.permanentId,
        abilityId: last.abilityId,
        cardName: battlefieldCardNames.get(last.permanentId)
          || card?.name
          || ability?.label
          || 'Activated Ability',
        abilityText: ability?.effect || ability?.description,
        xCount: Math.max(1, Number(ability?.xCount || 1)),
        affordableXHint: undefined,
        maxValue: removeX ? removeX.maxValue : 20,
        titleText: removeX?.titleText,
      });
    };

    socket.on('error', onError);
    return () => {
      socket.off('error', onError);
    };
  }, [allBattlefieldPerms, battlefieldCardNames, gameId, lastEmitWithoutXRef, setPendingXActivation]);
}
