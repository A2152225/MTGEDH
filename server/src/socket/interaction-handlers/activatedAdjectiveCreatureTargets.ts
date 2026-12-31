/**
 * Origin parent: interactionActivateGenericNonMana.ts
 * Cluster: activated abilities whose target is "target green creature",
 * "target 1/1 creature", "target attacking Human", or "target nontoken Rebel" —
 * phrases parseTargetRequirements does not mark as needing a target.
 * Public: parseAdjectiveCreatureTarget, adjectiveCreatureTargetReqs, permanentMatchesAdjectiveCreatureTarget.
 */

import { readFilterStat } from '../../../../rules-engine/src/oracleIRFilterPowerToughness.js';
import { isCreatureTypeWord } from '../../../../shared/src/creatureTypes.js';

const COLOR_CODE: Record<string, string> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

export interface AdjectiveCreatureTarget {
  description: string;
  controller?: 'you' | 'opponent';
  colors?: string[];
  power?: number;
  toughness?: number;
  typeWords?: string[];
  excludeLegendary?: boolean;
  excludeTypeWords?: string[];
  status?: 'attacking' | 'blocking' | 'tapped' | 'untapped' | 'blocked' | 'unblocked';
  nontokenOnly?: boolean;
  tokenOnly?: boolean;
  colorlessOnly?: boolean;
  faceDown?: boolean;
  attachedAura?: boolean;
  dividedAnyTargets?: boolean;
  minTargets?: number;
  maxTargets?: number;
}

function effectText(abilityText: string): string {
  const raw = String(abilityText || '').toLowerCase();
  const colon = raw.indexOf(':');
  return colon >= 0 ? raw.slice(colon + 1) : raw;
}

function parseQualifierWords(words: string, phrase: string, effect: string): AdjectiveCreatureTarget | null {
  const spec: AdjectiveCreatureTarget = { description: phrase.replace(/\s+/g, ' ').trim() };
  let rest = words.trim();
  const status = rest.match(/^(attacking|blocking|tapped|untapped)\s+/);
  if (status) {
    spec.status = status[1] as AdjectiveCreatureTarget['status'];
    rest = rest.slice(status[0].length).trim();
  }
  const supertype = rest.match(/^(legendary|snow)\s+/);
  if (supertype) {
    spec.typeWords = [supertype[1]];
    rest = rest.slice(supertype[0].length).trim();
  }
  const tokenQualifier = rest.match(/^(nontoken|token)(?:\s+([a-z][a-z'-]*))?$/);
  if (tokenQualifier) {
    if (tokenQualifier[1] === 'nontoken') spec.nontokenOnly = true;
    else spec.tokenOnly = true;
    const typeWord = String(tokenQualifier[2] || '').trim();
    if (typeWord && typeWord !== 'creature' && isCreatureTypeWord(typeWord)) {
      spec.typeWords = [...(spec.typeWords || []), typeWord];
    }
    rest = '';
  }
  const negated = rest.match(/^non-?([a-z][a-z'-]*)$/);
  if (negated) {
    if (negated[1] === 'legendary') spec.excludeLegendary = true;
    else spec.excludeTypeWords = [negated[1]];
    rest = '';
  }
  if (/^(?:tapped|untapped|attacking or blocking|attacking|blocking)$/.test(words.trim()) && !rest) {
    return null;
  }
  if (rest === 'colorless') {
    spec.colorlessOnly = true;
    rest = '';
  } else if (rest === 'face-down' || rest === 'facedown') {
    spec.faceDown = true;
    rest = '';
  } else if (rest === 'blocked' || rest === 'unblocked') {
    spec.status = rest;
    rest = '';
  }
  if (rest) {
    const pt = rest.match(/^(\d+)\/(\d+)$/);
    const colors = rest.match(/^(white|blue|black|red|green)(?:\s+(?:or|and\/or)\s+(white|blue|black|red|green))*$/);
    if (pt) {
      spec.power = Number(pt[1]);
      spec.toughness = Number(pt[2]);
    } else if (colors) {
      spec.colors = rest.split(/\s+(?:or|and\/or)\s+/).map((word) => COLOR_CODE[word]).filter(Boolean);
    } else if (/^[a-z][a-z'-]*$/.test(rest)) {
      spec.typeWords = [...(spec.typeWords || []), rest];
    } else if (spec.typeWords || spec.status) {
      return null;
    } else {
      return null;
    }
  }
  if (!spec.colors && spec.power == null && !spec.typeWords && !spec.status && !spec.excludeLegendary && !(spec.excludeTypeWords && spec.excludeTypeWords.length > 0) && !spec.nontokenOnly && !spec.tokenOnly && !spec.colorlessOnly && !spec.faceDown) return null;
  const after = effect.slice(effect.indexOf(phrase) + phrase.length);
  if (/^\s+you control\b/.test(after)) spec.controller = 'you';
  else if (/^\s+(?:an opponent controls|you don't control|you do not control)\b/.test(after)) spec.controller = 'opponent';
  else if (/^\s+blocking\b/.test(after)) spec.status = spec.status || 'blocking';
  return spec;
}

/** Null when the main target parser already owns the phrase, or the qualifier is not one we can check. */
export function parseAdjectiveCreatureTarget(abilityText: string): AdjectiveCreatureTarget | null {
  const effect = effectText(abilityText);
  const divided = effect.match(/\bdivided as you choose among (one or two|one, two, or three|up to (?:one|two|three)|any number of) targets?\b/);
  if (divided) {
    const phrase = String(divided[1] || '');
    const maxTargets = /three/.test(phrase) ? 3 : /two/.test(phrase) ? 2 : /any number/.test(phrase) ? 20 : 1;
    const minTargets = /up to|any number/.test(phrase) ? 0 : 1;
    return {
      description: `divided among ${phrase} targets`,
      dividedAnyTargets: true,
      minTargets,
      maxTargets,
    };
  }
  if (/\btarget aura attached to a creature\b/.test(effect)) {
    return { description: 'target aura attached to a creature', attachedAura: true };
  }
  if (/\btarget\b[^.]{0,80}\bcreature cards?\b/.test(effect)) return null;
  const qualified = effect.match(/\btarget\s+(?:(?:another|other)\s+)?([a-z0-9/'-][a-z0-9/' -]{0,60}?)\s+creatures?\b/);
  if (qualified) {
    return parseQualifierWords(qualified[1], qualified[0], effect);
  }
  const bareTokenType = effect.match(/\btarget\s+(nontoken|token)\s+([a-z][a-z'-]*)\b/);
  if (bareTokenType && (bareTokenType[2] === 'creature' || isCreatureTypeWord(bareTokenType[2]))) {
    const typeWord = bareTokenType[2];
    const spec: AdjectiveCreatureTarget = {
      description: bareTokenType[0].replace(/\s+/g, ' ').trim(),
      ...(bareTokenType[1] === 'nontoken' ? { nontokenOnly: true } : { tokenOnly: true }),
      ...(typeWord !== 'creature' && isCreatureTypeWord(typeWord) ? { typeWords: [typeWord] } : {}),
    };
    const after = effect.slice(effect.indexOf(bareTokenType[0]) + bareTokenType[0].length);
    if (/^\s+you control\b/.test(after)) spec.controller = 'you';
    else if (/^\s+(?:an opponent controls|you don't control|you do not control)\b/.test(after)) spec.controller = 'opponent';
    return spec;
  }
  const attackingType = effect.match(/\btarget\s+(attacking|blocking)\s+([a-z][a-z'-]*)\b/);
  if (!attackingType) return null;
  const phrase = attackingType[0];
  const spec: AdjectiveCreatureTarget = {
    description: phrase,
    status: attackingType[1] as AdjectiveCreatureTarget['status'],
    typeWords: [attackingType[2]],
  };
  const after = effect.slice(effect.indexOf(phrase) + phrase.length);
  if (/^\s+you control\b/.test(after)) spec.controller = 'you';
  else if (/^\s+(?:an opponent controls|you don't control|you do not control)\b/.test(after)) spec.controller = 'opponent';
  return spec;
}

export function adjectiveCreatureTargetReqs(spec: AdjectiveCreatureTarget): {
  needsTargets: boolean;
  targetTypes: string[];
  minTargets: number;
  maxTargets: number;
  targetDescription: string;
  targetControllerConstraint?: 'you' | 'opponent';
  targetRestriction?: { type: 'tapped' | 'untapped'; description: string };
  targetFilterRequiredTypeWords?: string[];
} {
  if (spec.attachedAura) {
    return {
      needsTargets: true,
      targetTypes: ['enchantment'],
      minTargets: 1,
      maxTargets: 1,
      targetDescription: spec.description,
      castTargetAuraOnCreature: true,
    } as any;
  }
  if (spec.dividedAnyTargets) {
    return {
      needsTargets: true,
      targetTypes: ['any'],
      minTargets: spec.minTargets ?? 1,
      maxTargets: spec.maxTargets ?? 1,
      targetDescription: spec.description,
    };
  }
  const status = spec.status === 'tapped' || spec.status === 'untapped' ? spec.status : undefined;
  return {
    needsTargets: true,
    targetTypes: ['creature'],
    minTargets: 1,
    maxTargets: 1,
    targetDescription: spec.description,
    ...(spec.controller ? { targetControllerConstraint: spec.controller } : {}),
    ...(status ? { targetRestriction: { type: status, description: `that is ${status}` } } : {}),
    ...(spec.typeWords && spec.typeWords.length > 0 ? { targetFilterRequiredTypeWords: spec.typeWords } : {}),
  };
}

function printedStat(perm: any, which: 'power' | 'toughness', state?: any): number | null {
  const live = state ? readFilterStat(perm, which, state) : null;
  if (live !== null) return live;
  const cardKey = which;
  const baseKey = which === 'power' ? 'basePower' : 'baseToughness';
  const values = [perm?.card?.[cardKey], perm?.[baseKey], perm?.[which]];
  for (const value of values) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function permanentColors(perm: any): string[] {
  const listed = perm?.colors || perm?.card?.colors;
  if (Array.isArray(listed) && listed.length > 0) return listed.map((color: unknown) => String(color).toUpperCase());
  const cost = String(perm?.card?.mana_cost || perm?.mana_cost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((symbol) => cost.includes(`{${symbol}}`));
}

function permanentIsToken(perm: any): boolean {
  return perm?.isToken === true || perm?.card?.isToken === true;
}

export function permanentMatchesAdjectiveCreatureTarget(perm: any, spec: AdjectiveCreatureTarget, battlefield?: readonly any[], state?: any): boolean {
  if (spec.dividedAnyTargets) return true;
  if (!perm) return false;
  const typeLine = String(perm?.type_line || perm?.card?.type_line || '').toLowerCase();
  if (spec.attachedAura) {
    if (!/\baura\b/.test(typeLine)) return false;
    const hostId = String(perm?.attachedTo || '').trim();
    if (!hostId) return false;
    if (!Array.isArray(battlefield) || battlefield.length === 0) return true;
    const host = battlefield.find((entry: any) => String(entry?.id || '').trim() === hostId);
    const hostLine = String(host?.type_line || host?.card?.type_line || '').toLowerCase();
    return /\bcreature\b/.test(hostLine);
  }
  if (!/\bcreature\b/.test(typeLine)) return false;
  if (spec.nontokenOnly && permanentIsToken(perm)) return false;
  if (spec.tokenOnly && !permanentIsToken(perm)) return false;
  if (spec.colors && spec.colors.length > 0) {
    const colors = permanentColors(perm);
    if (!spec.colors.some((color) => colors.includes(color))) return false;
  }
  if (spec.power != null && printedStat(perm, 'power', state) !== spec.power) return false;
  if (spec.toughness != null && printedStat(perm, 'toughness', state) !== spec.toughness) return false;
  if (spec.excludeLegendary && /\blegendary\b/i.test(typeLine)) return false;
  if (spec.excludeTypeWords) {
    for (const word of spec.excludeTypeWords) {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(typeLine)) return false;
    }
  }
  if (spec.typeWords) {
    for (const word of spec.typeWords) {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp(`\\b${escaped}\\b`, 'i').test(typeLine)) return false;
    }
  }
  if (spec.colorlessOnly && permanentColors(perm).length > 0) return false;
  if (spec.faceDown && perm?.faceDown !== true && perm?.isFaceDown !== true && perm?.card?.faceDown !== true) return false;
  if (spec.status === 'attacking' && !(perm?.attacking || perm?.attackedThisTurn)) return false;
  if (spec.status === 'blocking' && !(perm?.blocking || perm?.blockedThisTurn)) return false;
  if (spec.status === 'blocked' && !(perm?.blocked || perm?.blockedThisTurn || perm?.isBlocked)) return false;
  if (spec.status === 'unblocked' && (!(perm?.attacking || perm?.attackedThisTurn) || perm?.blocked || perm?.blockedThisTurn || perm?.isBlocked)) return false;
  if (spec.status === 'tapped' && perm?.tapped !== true) return false;
  if (spec.status === 'untapped' && perm?.tapped === true) return false;
  return true;
}
