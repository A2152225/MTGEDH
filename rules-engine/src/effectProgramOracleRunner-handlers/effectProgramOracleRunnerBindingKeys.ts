// Origin parent: rules-engine/src/effectProgramOracleRunner.ts
// Cluster moved: DerivedOracleIRContextBindings and LAST_* binding key constants.
// Public entry symbols: DerivedOracleIRContextBindings, LAST_GRANTED_GRAVEYARD_CARDS_BINDING,
// LAST_GRANTED_GRAVEYARD_PERMISSION_IDS_BINDING, LAST_ACTION_OUTCOME_BINDING,
// LAST_MOVED_CARDS_BINDING, LAST_REVEALED_CARD_COUNT_BINDING.
// Leaf must not import effectProgramOracleRunner.ts or effectProgramOracleRunner-handlers/index.ts.

export interface DerivedOracleIRContextBindings {
  targetCreatureId?: string;
  targetPermanentId?: string;
  targetSpellId?: string;
  xValue?: number;
  capXToReferenceAmount?: boolean;
  lastClashWon?: boolean;
  selectorContext?: Record<string, unknown>;
}

export const LAST_GRANTED_GRAVEYARD_CARDS_BINDING = '__oracleLastGrantedGraveyardCards';
export const LAST_GRANTED_GRAVEYARD_PERMISSION_IDS_BINDING = '__oracleLastGrantedGraveyardPermissionIds';
export const LAST_ACTION_OUTCOME_BINDING = '__oracleLastActionOutcome';
export const LAST_MOVED_CARDS_BINDING = '__oracleLastMovedCards';
export const LAST_REVEALED_CARD_COUNT_BINDING = '__oracleLastRevealedCardCount';
/** Last-known snapshots of permanents sacrificed by an earlier command step ("the sacrificed creature's power"). */
export const LAST_SACRIFICED_PERMANENTS_BINDING = '__oracleLastSacrificedPermanents';
/** Cards exiled by an earlier command step ("for each card exiled from their hand this way"). */
export const LAST_EXILED_CARDS_BINDING = '__oracleLastExiledCards';
/** Anaphoric "that many" after an earlier command step applied one-at-a-time (discard, then draw). */
export const LAST_REFERENCE_AMOUNT_BINDING = '__oracleLastReferenceAmount';
