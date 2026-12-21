// Origin parent: server/src/state/modules/staticEffectSpec.ts
// Cluster: live pillowfort attack-you tax / prohibition from declarative StaticEffectSpec
// (no card-name routing). Parse lives in staticEffectSpecOracleParsingAttackYouTax.ts.
// Public entry symbols: collectAttackYouTaxForDefender,
// collectAttackYouProhibitionForAttacker, collectAttackYouMaxAttackersForDefender,
// collectMaxAttackersEachCombat, collectMaxBlockersEachCombat, collectBlockTax,
// collectBlockLifeTax, blockerCantBlockCreaturesYouControl.

import { countCountersOnPermanent } from '../../../../shared/src/combatAttackerSelfTax.js';
import type { BattlefieldPermanent } from '../../../../shared/src/index.js';
import {
  bindKeywordResolver,
  collectStaticEffectSpecsFromState,
  type StaticEffectAttackYouTaxCountBasis,
  type StaticEffectSpec,
} from './staticEffectSpec.js';
import {
  specMatchesStaticCondition,
  type StaticConditionState,
} from './staticEffectSpecConditionEval.js';
import { collectThisTurnBlockTax } from './staticEffectSpecBlockTaxThisTurn.js';

const BASIC_LAND_TYPES = ['plains', 'island', 'swamp', 'mountain', 'forest'] as const;

export interface AttackYouTaxForDefender {
  cost: number;
  sources: string[];
}

function typeLineOf(permanent: BattlefieldPermanent): string {
  return String((permanent as any)?.card?.type_line || (permanent as any)?.type_line || '').toLowerCase();
}

function countEnchantmentsYouControl(
  battlefield: readonly BattlefieldPermanent[],
  controller: string,
): number {
  return battlefield.filter((perm) => {
    if (String(perm.controller || '') !== controller) return false;
    return typeLineOf(perm).includes('enchantment');
  }).length;
}

function countBasicLandTypesYouControl(
  battlefield: readonly BattlefieldPermanent[],
  controller: string,
): number {
  const types = new Set<string>();
  for (const perm of battlefield) {
    if (String(perm.controller || '') !== controller) continue;
    const typeLine = typeLineOf(perm);
    if (!typeLine.includes('land')) continue;
    for (const landType of BASIC_LAND_TYPES) {
      if (new RegExp(`\\b${landType}\\b`).test(typeLine)) types.add(landType);
    }
  }
  return types.size;
}

function resolveAttackYouTaxAmount(
  spec: StaticEffectSpec,
  battlefield: readonly BattlefieldPermanent[],
  defenderId: string,
  attacker?: BattlefieldPermanent,
): number {
  const base = Number(spec.grant.attackYouTaxGeneric || 0);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const basis: StaticEffectAttackYouTaxCountBasis | undefined = spec.grant.attackYouTaxCountBasis;
  if (basis === 'enchantments_you_control') {
    return base * countEnchantmentsYouControl(battlefield, defenderId);
  }
  if (basis === 'basic_land_types_you_control') {
    return base * countBasicLandTypesYouControl(battlefield, defenderId);
  }
  if (basis === 'counters_on_target') {
    if (!attacker) return 0;
    return base * countCountersOnPermanent(attacker);
  }
  return base;
}

function specAppliesToAttacker(
  spec: StaticEffectSpec,
  attacker: BattlefieldPermanent | undefined,
): boolean {
  if (spec.scope.kind === 'self') {
    if (!attacker) return false;
    return String(attacker.id || '') === String(spec.sourcePermanentId || '');
  }
  return true;
}

function staticConditionRequiresAttacker(spec: StaticEffectSpec): boolean {
  return String(spec.condition?.kind || '').startsWith('target_');
}

function conditionPermanentForSpec(
  spec: StaticEffectSpec,
  battlefield: readonly BattlefieldPermanent[],
  attacker: BattlefieldPermanent | undefined,
): BattlefieldPermanent {
  if (attacker) return attacker;
  const source = battlefield.find((perm) => String(perm.id || '') === String(spec.sourcePermanentId || ''));
  if (source) return source;
  return (battlefield[0] || { id: spec.sourcePermanentId }) as BattlefieldPermanent;
}

/**
 * Per-creature generic tax to attack `defenderId`, summed from oracle StaticEffectSpec.
 * Color-gated specs (Elephant Grass) evaluate `target_*` conditions on `attacker`.
 */
export function collectAttackYouTaxForDefender(
  state: StaticConditionState & { battlefield?: readonly BattlefieldPermanent[] },
  defenderId: string,
  attacker?: BattlefieldPermanent,
  options?: {
    readonly attackTargetPermanentId?: string;
  },
): AttackYouTaxForDefender {
  const controller = String(defenderId || '').trim();
  const battlefield = Array.isArray(state?.battlefield) ? state.battlefield : [];
  if (!controller) return { cost: 0, sources: [] };

  const attackTargetId = String(options?.attackTargetPermanentId || '').trim();
  const attackTarget = attackTargetId
    ? battlefield.find((perm) => String(perm.id || '') === attackTargetId)
    : undefined;
  const attackingPlaneswalker = Boolean(
    attackTarget
    && String(attackTarget.controller || '') === controller
    && /\bplaneswalker\b/i.test(typeLineOf(attackTarget)),
  );

  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);
  const sources: string[] = [];
  let cost = 0;
  for (const spec of specs) {
    if (String(spec.sourceController || '') !== controller) continue;
    if (!specAppliesToAttacker(spec, attacker)) continue;
    if (staticConditionRequiresAttacker(spec) && !attacker) continue;
    const conditionPermanent = conditionPermanentForSpec(spec, battlefield, attacker);
    if (!specMatchesStaticCondition(conditionPermanent, spec, state, keywordResolver)) {
      continue;
    }

    const pwTax = Number(spec.grant.attackPlaneswalkerYouControlTaxGeneric || 0);
    if (Number.isFinite(pwTax) && pwTax > 0 && attackingPlaneswalker) {
      cost += pwTax;
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
      continue;
    }

    if (typeof spec.grant.attackYouTaxGeneric !== 'number') continue;
    const amount = resolveAttackYouTaxAmount(spec, battlefield, controller, attacker);
    if (amount <= 0) continue;
    cost += amount;
    sources.push(String(spec.sourceName || spec.id || 'an effect'));
  }
  return { cost, sources };
}

const ATTACK_YOU_PROHIBITED_EXCEPT_KEYWORDS = 'attackYouProhibitedExceptKeywords';

function lastingEffectKeywords(effect: { keywords?: unknown }): string[] {
  if (!Array.isArray(effect.keywords)) return [];
  return effect.keywords
    .map((keyword) => String(keyword || '').trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Per-attacker hard lock against attacking `defenderId` (Blazing Archon /
 * Elephant Grass black creatures). Returns the source name, or null.
 */
export function collectAttackYouProhibitionForAttacker(
  state: StaticConditionState & {
    battlefield?: readonly BattlefieldPermanent[];
    lastingEffects?: readonly unknown[];
  },
  defenderId: string,
  attacker: BattlefieldPermanent | undefined,
): string | null {
  const controller = String(defenderId || '').trim();
  if (!controller || !attacker) return null;
  const battlefield = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);

  for (const spec of specs) {
    if (String(spec.sourceController || '') !== controller) continue;
    if (!spec.grant.attackYouProhibited) continue;
    if (!specAppliesToAttacker(spec, attacker)) continue;
    if (staticConditionRequiresAttacker(spec) && !attacker) continue;
    const conditionPermanent = conditionPermanentForSpec(spec, battlefield, attacker);
    if (!specMatchesStaticCondition(conditionPermanent, spec, state, keywordResolver)) continue;
    return String(spec.sourceName || spec.id || 'an effect');
  }

  const lastingEffects = Array.isArray(state.lastingEffects) ? state.lastingEffects : [];
  for (const entry of lastingEffects) {
    const effect = entry as {
      type?: string;
      targetPlayer?: string;
      keywords?: unknown;
      source?: string;
    };
    if (String(effect?.type || '') !== ATTACK_YOU_PROHIBITED_EXCEPT_KEYWORDS) continue;
    if (String(effect.targetPlayer || '') !== controller) continue;
    const keywords = lastingEffectKeywords(effect);
    if (keywords.length === 0) continue;
    const lacksAll = keywords.every((keyword) => !keywordResolver(attacker, keyword));
    if (!lacksAll) continue;
    return String(effect.source || 'an effect');
  }

  // Promise of Loyalty: vow counter remembers the spell's controller.
  const vowCount = Number((attacker as any)?.counters?.vow ?? 0);
  const vowPromisedTo = String((attacker as any)?.vowPromisedTo || '').trim();
  if (Number.isFinite(vowCount) && vowCount > 0 && vowPromisedTo && vowPromisedTo === controller) {
    return 'a vow counter';
  }
  return null;
}

export interface AttackYouMaxAttackersForDefender {
  max: number | null;
  sources: string[];
}

/**
 * Lowest "no more than N creatures can attack you" cap for this defender
 * (Crawlspace). Null max means no cap.
 */
export function collectAttackYouMaxAttackersForDefender(
  state: StaticConditionState & { battlefield?: readonly BattlefieldPermanent[] },
  defenderId: string,
): AttackYouMaxAttackersForDefender {
  const controller = String(defenderId || '').trim();
  if (!controller) return { max: null, sources: [] };

  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);
  const dummy = { id: '' } as BattlefieldPermanent;
  let max: number | null = null;
  const sources: string[] = [];
  for (const spec of specs) {
    if (String(spec.sourceController || '') !== controller) continue;
    const cap = Number(spec.grant.attackYouMaxAttackers);
    if (!Number.isFinite(cap) || cap <= 0) continue;
    if (!specMatchesStaticCondition(dummy, spec, state, keywordResolver)) continue;
    if (max === null || cap < max) {
      max = cap;
      sources.length = 0;
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
    } else if (cap === max) {
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
    }
  }
  return { max, sources };
}

/**
 * Lowest "no more than N creatures can attack ~" cap for a specific permanent
 * (Eternal Wanderer). Null max means no cap.
 */
export function collectMaxAttackersAgainstPermanent(
  state: StaticConditionState & { battlefield?: readonly BattlefieldPermanent[] },
  permanentId: string,
): AttackYouMaxAttackersForDefender {
  const targetId = String(permanentId || '').trim();
  if (!targetId) return { max: null, sources: [] };
  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);
  const dummy = { id: '' } as BattlefieldPermanent;
  let max: number | null = null;
  const sources: string[] = [];
  for (const spec of specs) {
    if (String(spec.sourcePermanentId || '').trim() !== targetId) continue;
    const cap = Number((spec.grant as any).maxAttackersAgainstSource);
    if (!Number.isFinite(cap) || cap <= 0) continue;
    if (!specMatchesStaticCondition(dummy, spec, state, keywordResolver)) continue;
    if (max === null || cap < max) {
      max = cap;
      sources.length = 0;
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
    } else if (cap === max) {
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
    }
  }
  max = applyGrantedPlaneswalkerAttackerCaps(state, targetId, max, sources);
  return { max, sources };
}

const GRANTED_PLANESWALKER_CAP_RES: readonly RegExp[] = [
  /planeswalkers you control have\s*["\u201c]\s*no more than ([a-z]+|\d+) creatures? can attack this planeswalker(?: each combat)?\.?\s*["\u201d]/i,
  /\bno more than ([a-z]+|\d+) creatures? can attack each planeswalker you control(?: each combat)?\b/i,
];
const CAP_NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

function readCapCount(raw: string): number | null {
  const s = String(raw || '').trim().toLowerCase();
  if (/^\d+$/.test(s)) return Number(s) || null;
  return CAP_NUMBER_WORDS[s] ?? null;
}

function capSourceOracleText(perm: any): string {
  const parts = [String(perm?.card?.oracle_text || perm?.oracle_text || '')];
  if (Array.isArray(perm?.grantedAbilities)) {
    parts.push(perm.grantedAbilities.map((a: unknown) => String(a || '')).join('\n'));
  }
  return parts.join('\n').replace(/\u2019/g, "'");
}

/**
 * Granted planeswalker caps: "Planeswalkers you control have \"No more than N creatures can
 * attack this planeswalker each combat.\"" (Tomik, Orzhov Lawmage) and "No more than N creatures
 * can attack each planeswalker you control each combat". Lowest cap wins.
 */
function applyGrantedPlaneswalkerAttackerCaps(
  state: { battlefield?: readonly BattlefieldPermanent[] },
  targetId: string,
  max: number | null,
  sources: string[],
): number | null {
  const battlefield: any[] = Array.isArray(state.battlefield) ? (state.battlefield as any[]) : [];
  const target = battlefield.find((p: any) => String(p?.id || '').trim() === targetId);
  if (!target || target.phasedOut === true) return max;
  if (!/\bplaneswalker\b/.test(typeLineOf(target))) return max;
  const controller = String(target.controller || '').trim();
  if (!controller) return max;
  for (const perm of battlefield) {
    if (!perm || perm.phasedOut === true || perm.faceDown === true) continue;
    if (String(perm.controller || '').trim() !== controller) continue;
    const text = capSourceOracleText(perm);
    for (const re of GRANTED_PLANESWALKER_CAP_RES) {
      const m = text.match(re);
      const cap = m ? readCapCount(m[1] || '') : null;
      if (!cap || cap <= 0) continue;
      const name = String(perm?.card?.name || perm?.name || 'an effect');
      if (max === null || cap < max) {
        max = cap;
        sources.length = 0;
        sources.push(name);
      } else if (cap === max && !sources.includes(name)) {
        sources.push(name);
      }
    }
  }
  return max;
}
/**
 * Lowest global "no more than N creatures can attack each combat" cap
 * (Silent Arbiter / Dueling Grounds). Null max means no cap.
 */
export function collectMaxAttackersEachCombat(
  state: StaticConditionState & { battlefield?: readonly BattlefieldPermanent[] },
): AttackYouMaxAttackersForDefender {
  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);
  const dummy = { id: '' } as BattlefieldPermanent;
  let max: number | null = null;
  const sources: string[] = [];
  for (const spec of specs) {
    const cap = Number(spec.grant.maxAttackersEachCombat);
    if (!Number.isFinite(cap) || cap <= 0) continue;
    if (!specMatchesStaticCondition(dummy, spec, state, keywordResolver)) continue;
    if (max === null || cap < max) {
      max = cap;
      sources.length = 0;
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
    } else if (cap === max) {
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
    }
  }
  return { max, sources };
}

/**
 * Lowest global "no more than N creatures can block each combat" cap
 * (Silent Arbiter / Dueling Grounds). Null max means no cap.
 */
export function collectMaxBlockersEachCombat(
  state: StaticConditionState & { battlefield?: readonly BattlefieldPermanent[] },
): AttackYouMaxAttackersForDefender {
  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);
  const dummy = { id: '' } as BattlefieldPermanent;
  let max: number | null = null;
  const sources: string[] = [];
  for (const spec of specs) {
    const cap = Number(spec.grant.maxBlockersEachCombat);
    if (!Number.isFinite(cap) || cap <= 0) continue;
    if (!specMatchesStaticCondition(dummy, spec, state, keywordResolver)) continue;
    if (max === null || cap < max) {
      max = cap;
      sources.length = 0;
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
    } else if (cap === max) {
      sources.push(String(spec.sourceName || spec.id || 'an effect'));
    }
  }
  return { max, sources };
}

/**
 * Per-blocker generic tax from oracle StaticEffectSpec (Archangel of Tithes
 * while attacking) plus this-turn lastingEffects.blockTaxGeneric (War Cadence).
 * Global — any attacking source taxes all blockers.
 */
export function collectBlockTax(
  state: StaticConditionState & {
    battlefield?: readonly BattlefieldPermanent[];
    lastingEffects?: readonly unknown[];
  },
): AttackYouTaxForDefender {
  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);
  const dummy = { id: '' } as BattlefieldPermanent;
  const sources: string[] = [];
  let cost = 0;
  for (const spec of specs) {
    const amount = Number(spec.grant.blockTaxGeneric);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (!specMatchesStaticCondition(dummy, spec, state, keywordResolver)) continue;
    cost += amount;
    sources.push(String(spec.sourceName || spec.id || 'an effect'));
  }
  const thisTurn = collectThisTurnBlockTax(state);
  cost += thisTurn.cost;
  sources.push(...thisTurn.sources);
  return { cost, sources };
}

function permanentHasManaColor(permanent: BattlefieldPermanent | undefined, color: string): boolean {
  if (!permanent) return false;
  const wanted = String(color || '').trim().toLowerCase();
  if (!wanted) return false;
  const fromArray = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((entry) => String(entry || '').trim().toLowerCase()).filter(Boolean) : [];
  const colors = [
    ...fromArray((permanent as any)?.colors),
    ...fromArray((permanent as any)?.card?.colors),
    ...fromArray((permanent as any)?.color_identity),
    ...fromArray((permanent as any)?.card?.color_identity),
  ];
  const colorCode: Record<string, string> = { white: 'w', blue: 'u', black: 'b', red: 'r', green: 'g' };
  const code = colorCode[wanted];
  return colors.includes(wanted) || (code ? colors.includes(code) : false);
}

/**
 * Per-blocker life tax to block creatures the spec source controller controls
 * (Heat Wave). Unique blockers pay once.
 */
export function collectBlockLifeTax(
  state: StaticConditionState & { battlefield?: readonly BattlefieldPermanent[] },
  args: {
    readonly uniqueBlockerIds: ReadonlySet<string>;
    readonly blockerIsTaxed: (blocker: BattlefieldPermanent, sourceController: string) => boolean;
  },
): AttackYouTaxForDefender {
  const battlefield = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);
  const sources: string[] = [];
  let cost = 0;
  const blockers = battlefield.filter((perm) => args.uniqueBlockerIds.has(String(perm.id || '')));
  for (const spec of specs) {
    const life = Number(spec.grant.blockTaxLife);
    if (!Number.isFinite(life) || life <= 0) continue;
    const dummy = { id: '' } as BattlefieldPermanent;
    if (!specMatchesStaticCondition(dummy, spec, state, keywordResolver)) continue;
    const exceptColor = spec.grant.blockTaxLifeExceptColor;
    const sourceController = String(spec.sourceController || '').trim();
    let taxed = 0;
    for (const blocker of blockers) {
      if (!args.blockerIsTaxed(blocker, sourceController)) continue;
      if (exceptColor && permanentHasManaColor(blocker, exceptColor)) continue;
      taxed += 1;
    }
    if (taxed <= 0) continue;
    cost += life * taxed;
    sources.push(String(spec.sourceName || spec.id || 'an effect'));
  }
  return { cost, sources };
}

/**
 * Heat Wave: blue creatures can't block creatures the spec source controller
 * controls. `blocker` is the would-be blocker; `attackerController` is the
 * controller of the creature being blocked.
 */
export function blockerCantBlockCreaturesYouControl(
  state: StaticConditionState & { battlefield?: readonly BattlefieldPermanent[] },
  blocker: BattlefieldPermanent,
  attackerController: string,
): boolean {
  const wantedController = String(attackerController || '').trim();
  if (!wantedController) return false;
  const specs = collectStaticEffectSpecsFromState(state);
  const keywordResolver = bindKeywordResolver(specs, state);
  for (const spec of specs) {
    if (!spec.grant.cantBlockCreaturesYouControl) continue;
    if (String(spec.sourceController || '').trim() !== wantedController) continue;
    if (!specMatchesStaticCondition(blocker, spec, state, keywordResolver)) continue;
    return true;
  }
  return false;
}
