import { debug } from '../../utils/debug.js';
import { getOverloadedText } from '../../../../rules-engine/src/keywordAbilities/overload.js';
import { hydrateCardOracleInPlace } from './cardOracleHydration.js';

function wasCastWithOverload(stackItem: any, card: any): boolean {
  const values = [
    stackItem?.alternateCostId,
    stackItem?.alternativeCost,
    card?.alternateCostId,
    card?.alternativeCost,
  ];
  return values.some((value) => String(value || '').trim().toLowerCase() === 'overload');
}

/** CR 702.96a: an overloaded spell's text replaces every "target" with "each". */
function applyOverloadTextChange(card: any, stackItem: any): any {
  if (!card || !wasCastWithOverload(stackItem, card)) return card;
  const oracleText = String(card.oracle_text || card.oracleText || '');
  if (!/\btarget\b/i.test(oracleText)) return card;
  return {
    ...card,
    oracle_text: getOverloadedText(oracleText),
  };
}

export function resolveStackItemEffectiveCard(
  stackItem: any,
  card: any,
): { effectiveCard: any; effectiveTypeLine?: string } {
  // Issue #122: thin stack stubs (oracle present, type_line missing) were treated as
  // non-permanents and resolved to the graveyard. Hydrate before the permanent check.
  if (card && typeof card === 'object') {
    try {
      hydrateCardOracleInPlace(card);
    } catch {
      /* best-effort lookup */
    }
  }
  if (stackItem?.card && stackItem.card !== card && typeof stackItem.card === 'object') {
    try {
      hydrateCardOracleInPlace(stackItem.card);
    } catch {
      /* best-effort lookup */
    }
  }

  const castAsAdventure = stackItem?.castAsAdventure;
  let effectiveTypeLine = card?.type_line || stackItem?.card?.type_line;
  let effectiveCard = card;

  if (card && (card as any).layout === 'modal_dfc' && Array.isArray((card as any).card_faces)) {
    const faces = (card as any).card_faces;
    const chosenFace = Number(
      (stackItem as any)?.faceIndex
      ?? (card as any).faceIndex
      ?? (card as any).selectedMDFCFace
      ?? 0,
    );
    const faceIndex = chosenFace === 1 && faces[1] ? 1 : 0;
    const face = faces[faceIndex];
    if (face) {
      effectiveTypeLine = face.type_line || effectiveTypeLine;
      effectiveCard = {
        ...card,
        type_line: face.type_line || card.type_line,
        oracle_text: face.oracle_text || card.oracle_text,
        mana_cost: face.mana_cost || card.mana_cost,
        power: face.power,
        toughness: face.toughness,
        loyalty: face.loyalty,
        name: face.name || card.name,
        faceIndex,
        selectedMDFCFace: faceIndex,
      };
    }
  }

  if (card && (card as any).layout === 'adventure' && Array.isArray((card as any).card_faces)) {
    const faces = (card as any).card_faces;
    let faceIndex = 0;

    if (castAsAdventure === true && faces[1]) {
      faceIndex = 1;
    } else if (castAsAdventure === false && faces[0]) {
      faceIndex = 0;
    }

    const face = faces[faceIndex];
    if (face) {
      effectiveTypeLine = face.type_line;
      effectiveCard = {
        ...card,
        type_line: face.type_line,
        oracle_text: face.oracle_text,
        mana_cost: face.mana_cost,
        power: face.power,
        toughness: face.toughness,
        loyalty: face.loyalty,
        name: face.name || card.name,
      };
    }
  }

  if (card && (card as any).layout === 'prepare' && Array.isArray((card as any).card_faces)) {
    const faces = (card as any).card_faces;
    const frontFace = faces[0];
    if (frontFace) {
      effectiveTypeLine = frontFace.type_line || effectiveTypeLine;
      effectiveCard = {
        ...card,
        type_line: frontFace.type_line || card.type_line,
        oracle_text: frontFace.oracle_text || card.oracle_text,
        mana_cost: frontFace.mana_cost || card.mana_cost,
        power: frontFace.power || card.power,
        toughness: frontFace.toughness || card.toughness,
        loyalty: frontFace.loyalty || card.loyalty,
        name: frontFace.name || card.name,
        image_uris: frontFace.image_uris || card.image_uris,
      };
    }
  }

  if (
    card &&
    ((card as any).layout === 'transform' || (card as any).layout === 'double_faced_token') &&
    Array.isArray((card as any).card_faces)
  ) {
    const faces = (card as any).card_faces;
    const alreadyBack = (card as any).transformed === true
      || (card as any).currentFace === 'back'
      || Number((card as any).faceIndex) === 1
      || (card as any).castAsTransformed === true
      || (stackItem as any)?.transformed === true
      || (stackItem as any)?.castAsTransformed === true
      || String((stackItem as any)?.castWithAbility || '').toLowerCase() === 'disturb'
      || String((stackItem as any)?.castWithAbility || '').toLowerCase() === 'siege-defeat'
      || String((card as any)?.castWithAbility || '').toLowerCase() === 'siege-defeat';
    const face = alreadyBack && faces[1] ? faces[1] : faces[0];
    if (face) {
      effectiveTypeLine = face.type_line || effectiveTypeLine;
      effectiveCard = {
        ...card,
        type_line: face.type_line || card.type_line,
        oracle_text: face.oracle_text || card.oracle_text,
        mana_cost: face.mana_cost || card.mana_cost,
        power: face.power || card.power,
        toughness: face.toughness || card.toughness,
        loyalty: face.loyalty || card.loyalty,
        name: face.name || card.name,
        ...(alreadyBack ? { transformed: true, faceIndex: 1, currentFace: 'back' } : {}),
      };
      debug(
        2,
        `[resolveStackItemEffectiveCard] Transform DFC ${effectiveCard.name}: using ${alreadyBack ? 'back' : 'front'} face P/T ${face.power}/${face.toughness}`,
      );
    }
  }

  return {
    effectiveCard: applyOverloadTextChange(effectiveCard, stackItem),
    effectiveTypeLine,
  };
}
