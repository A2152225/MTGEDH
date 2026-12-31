import { extractCreatureTypes as extractCreatureTypesFromTypeLine, normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';
import { isStationPermanentCreatureNow } from '../../../rules-engine/src/stationPermanentUtils.js';
import { permanentLosesCreatureTypeNow } from './modules/batch100CombatAndKeywords.js';
import { parseIntrinsicAlsoCreatureTypes } from './modules/intrinsicAlsoCreatureTypes.js';
import { splitSacrificeSubtypeAlternatives } from './sacrificeSubtypeAlternatives.js';
import { batch107EffectiveTypeLineOverride, batch107PermanentIsLandNotCreature } from './modules/batch107Apply.js';

function normalizeCreatureType(type: string): string {
  return String(type || '')
    .trim()
    .toLowerCase();
}

// R24: card types / supertypes that can ride along in continuousTypeAdditions but are not creature subtypes.
const NON_SUBTYPE_TYPE_WORDS = new Set(['creature', 'artifact', 'enchantment', 'land', 'planeswalker', 'legendary', 'snow', 'battle']);

function normalizeCreatureTypeList(types: unknown): string[] {
  if (!Array.isArray(types)) return [];
  return types
    .map(t => normalizeCreatureType(String(t)))
    .filter(t => t.length > 0);
}

function hasIntrinsicChangeling(permanent: any): boolean {
  const keywords: string[] = Array.isArray(permanent?.keywords)
    ? permanent.keywords
    : Array.isArray(permanent?.card?.keywords)
      ? permanent.card.keywords
      : [];

  if (keywords.some(k => String(k).toLowerCase() === 'changeling')) return true;

  // Fallback: card text based detection (changeling is a CDA, safe to treat as intrinsic)
  const oracle = String(permanent?.oracle_text || permanent?.card?.oracle_text || '').toLowerCase();
  return /\bchangeling\b/.test(oracle);
}

function hasIntrinsicEveryCreatureType(permanent: any): boolean {
  // Note: DO NOT treat "all creature types" as intrinsic; it is often conditional (e.g., "until end of turn").
  // We only treat explicit CDA-style wordings as intrinsic.
  const oracle = String(permanent?.oracle_text || permanent?.card?.oracle_text || '').toLowerCase();
  return /\bis every creature type\b/.test(oracle) || /\bis\s+every\s+creature\s+type\b/.test(oracle);
}

function getEffectiveTypeLine(permanent: any): string {
  const overridden = batch107EffectiveTypeLineOverride(permanent);
  if (overridden) return overridden;
  const base = String(permanent?.card?.type_line || permanent?.type_line || '');

  // Honor type-replacement / type-change modifiers with an explicit newTypeLine.
  const mods: any[] = Array.isArray(permanent?.modifiers) ? permanent.modifiers : [];
  for (let i = mods.length - 1; i >= 0; i--) {
    const mod = mods[i];
    if (!mod || mod.active === false) continue;
    if (typeof mod.newTypeLine === 'string' && mod.newTypeLine.trim().length > 0) {
      return mod.newTypeLine;
    }
  }

  return base;
}

function permanentAddsChosenCreatureTypeToSelf(permanent: any): boolean {
  const chosen = normalizeCreatureType(String(permanent?.chosenCreatureType || ''));
  if (!chosen) return false;

  const oracle = String(permanent?.oracle_text || permanent?.card?.oracle_text || '').toLowerCase();

  // Covers templates like:
  // - "As ~ enters, choose a creature type. ~ is the chosen type in addition to its other types."
  // - "As ~ enters, choose a creature type. ~ is the chosen type."
  return /\bis the chosen type\b/.test(oracle) || /\bbecomes the chosen type\b/.test(oracle);
}

export function isCreatureNow(permanent: any): boolean {
  if (!permanent) return false;
  if (batch107PermanentIsLandNotCreature(permanent)) return false;

  const oracleText = String(permanent?.oracle_text || permanent?.card?.oracle_text || '').toLowerCase();
  const effectiveTypeLine = getEffectiveTypeLine(permanent).toLowerCase();

  if (
    permanent?.attachedTo &&
    /\b(bestow|reconfigure)\b/.test(oracleText) &&
    (/\benchantment\b/.test(effectiveTypeLine) || /\bequipment\b/.test(effectiveTypeLine))
  ) {
    return false;
  }

  // Highest-priority explicit flags used by animation effects.
  if (permanent.livingMetalCreature === true) return true;
  if (permanent.isCreature === true) return true;
  if (permanent.animated === true) return true;
  if (permanentLosesCreatureTypeNow(permanent)) return false;

  // Some systems record a replaced type-set.
  if (permanent.typesReplaced === true) {
    if (Array.isArray(permanent.effectiveTypes)) {
      return permanent.effectiveTypes.includes('Creature');
    }
    return false;
  }

  // Honor active modifiers that add/remove/replace creature type.
  const mods: any[] = Array.isArray(permanent?.modifiers) ? permanent.modifiers : [];
  for (let i = mods.length - 1; i >= 0; i--) {
    const mod = mods[i];
    if (!mod || mod.active === false) continue;

    // Common animation-style modifiers.
    if (
      mod.type === 'animation' || mod.type === 'ANIMATION' ||
      mod.type === 'becomesCreature' || mod.type === 'BECOMES_CREATURE' ||
      mod.type === 'manland' || mod.type === 'karnAnimation' ||
      mod.type === 'nissaAnimation' || mod.type === 'tezzeret' ||
      mod.type === 'ensoulArtifact' || mod.type === 'marchOfTheMachines'
    ) {
      return true;
    }

    if (Array.isArray(mod.removesTypes) && mod.removesTypes.includes('Creature')) {
      return false;
    }
    if (typeof mod.newTypeLine === 'string' && mod.newTypeLine.trim().length > 0) {
      return mod.newTypeLine.toLowerCase().includes('creature');
    }
    if (Array.isArray(mod.addsTypes) && mod.addsTypes.includes('Creature')) {
      return true;
    }
  }

  // Layer 4 type-setting stamp (Opalescence), see modules/layer4TypeSetting.ts.
  if (Array.isArray(permanent?.layer4AddedTypes) && permanent.layer4AddedTypes.includes('Creature')) return true;

  // Loose type-grant tracking used by some effects.
  if (Array.isArray(permanent?.typeAdditions)) {
    if (permanent.typeAdditions.some((t: unknown) => String(t).toLowerCase() === 'creature')) {
      return true;
    }
  }
  if (Array.isArray(permanent?.grantedTypes)) {
    if (permanent.grantedTypes.includes('Creature')) return true;
  }
  // R24: declarative static type additions (War Balloon: "it's an artifact creature").
  if (Array.isArray(permanent?.continuousTypeAdditions)
    && permanent.continuousTypeAdditions.some((t: unknown) => String(t).toLowerCase() === 'creature')) return true;

  // Station spacecrafts become creatures at their charge threshold even when type_line stays Spacecraft.
  if (isStationPermanentCreatureNow(permanent, String(permanent?.card?.oracle_text || permanent?.oracle_text || ''))) {
    return true;
  }

  return effectiveTypeLine.includes('creature');
}

export function getCreatureTypesNow(permanent: any): Set<string> {
  const out = new Set<string>();

  // Dynamic flags used by animation effects (e.g., Mutavault).
  if (permanent?.hasAllCreatureTypes === true) {
    out.add('*');
    return out;
  }

  // "is a <type>" layer-4 replacement (Goddric): printed subtypes and changeling are lost.
  // typeSetOverride: a layer 4 type-setting Aura (Imprisoned in the Moon) replaced every subtype.
  const replaced = permanent?.continuousCreatureTypesReplaced === true || !!permanent?.typeSetOverride;
  if (!replaced && (hasIntrinsicChangeling(permanent) || hasIntrinsicEveryCreatureType(permanent))) {
    out.add('*');
    return out;
  }

  if (!replaced) {
    // Parse subtypes from type line only (ignore oracle text here; it can be conditional).
    const fromTypeLine = extractCreatureTypesFromTypeLine(getEffectiveTypeLine(permanent), undefined);
    for (const t of fromTypeLine) out.add(normalizeCreatureType(t));
  }

  // Some effects track creature types separately.
  for (const t of normalizeCreatureTypeList(permanent?.typeAdditions)) out.add(t);
  for (const t of normalizeCreatureTypeList(permanent?.continuousTypeAdditions)) if (!NON_SUBTYPE_TYPE_WORDS.has(t)) out.add(t);
  for (const t of normalizeCreatureTypeList(permanent?.grantedCreatureTypes)) out.add(t);
  for (const t of normalizeCreatureTypeList(permanent?.batch107GrantedCreatureTypes)) out.add(t);

  // Legacy tracking (stack.addCreatureType)
  for (const t of normalizeCreatureTypeList(permanent?.addedTypes)) out.add(t);

  // Chosen-type permanents that themselves become the chosen type (Roaming Throne, Adaptive Automaton-style).
  if (permanentAddsChosenCreatureTypeToSelf(permanent)) {
    const chosen = normalizeCreatureType(String(permanent?.chosenCreatureType || ''));
    if (chosen) out.add(chosen);
  }

  return out;
}

/**
 * Subtype half of a sacrifice-cost check. Creature types use the live type set.
 * Food, Clue, Treasure, and "token" are not creature types; those match the type line or the token flag.
 */
export function permanentMatchesSacrificeSubtype(permanent: any, sacrificeType: string, subtype: string | undefined | null): boolean {
  if (!subtype) return true;
  const sub = String(subtype).toLowerCase();
  const alternatives = splitSacrificeSubtypeAlternatives(sub);
  if (alternatives) return alternatives.some((alt) => permanentMatchesSacrificeSubtype(permanent, sacrificeType, alt));
  const typeLine = String(permanent?.card?.type_line || permanent?.type_line || '').toLowerCase();
  if (String(sacrificeType || '') === 'creature') {
    if (permanentHasCreatureTypeNow(permanent, sub)) return true;
    if (sub === 'token') return permanent?.isToken === true || permanent?.card?.isToken === true || typeLine.includes('token');
    if (!normalizeCreatureTypeWord(sub)) return typeLine.includes(sub);
    return false;
  }
  return typeLine.includes(sub);
}

export function permanentHasCreatureTypeNow(permanent: any, creatureType: string): boolean {
  const wanted = normalizeCreatureType(creatureType);
  if (!wanted) return false;

  const types = getCreatureTypesNow(permanent);
  if (types.has('*')) return true;
  return types.has(wanted);
}

export function cardHasCreatureType(card: any, creatureType: string): boolean {
  const wanted = normalizeCreatureType(creatureType);
  if (!wanted || !card) return false;

  const keywords = Array.isArray(card.keywords) ? card.keywords : [];
  const oracleText = String(card.oracle_text || card.oracleText || '');
  if (
    keywords.some((keyword: unknown) => String(keyword || '').toLowerCase() === 'changeling')
    || /\bchangeling\b/i.test(oracleText)
  ) {
    return true;
  }

  // CDA "<name> is also a Cleric, Rogue..." works in every zone (CR 604.3).
  if (parseIntrinsicAlsoCreatureTypes(oracleText, card.name).some((t) => normalizeCreatureType(t) === wanted)) return true;
  const typeLine = String(card.type_line || card.typeLine || '');
  const subTypes = (typeLine.split(/\s*[—–-]\s*/)[1] || '').toLowerCase();
  return subTypes.split(/\s+/).some((part) => normalizeCreatureType(part) === wanted);
}
