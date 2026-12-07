import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readPermanentPower, readPermanentToughness } from './oracleIRExecutorCreatureStepUtils';
import { readCurrentPower, readCurrentToughness } from './oracleIRExecutorCurrentPowerToughness';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';
import { readLastKnownCountersFromLedger } from './oracleIRExecutorActedThisWayCounts';

type PlayerLike = {
  readonly life?: number;
};

type SacrificedSnapshot = {
  readonly power: number;
  readonly toughness: number;
  readonly manaValue: number;
  readonly colors: readonly string[];
};

type FindPlayerById = (id: string) => PlayerLike | null;
type FindObjectById = (id: string) => unknown | null;
type FindObjectByName = (name: string) => unknown | null;
type GetSourceRef = () => unknown;
type ResolveLastSacrificedSnapshot = (kind: 'artifact' | 'card' | 'creature' | 'permanent') => SacrificedSnapshot | null;
type GetCardManaValue = (obj: unknown) => number | null;
type TypeLineLower = (obj: unknown) => string;
type GetColorsFromObject = (obj: unknown) => readonly string[];
type GetColorsOfManaSpent = (obj: unknown) => number;
type GetAmountOfManaSpent = (obj: unknown) => number;
type GetAmountOfSpecificManaSymbolSpent = (obj: unknown, symbol: string) => number;
type NormalizeOracleText = (value: string) => string;
type HasExecutorClass = (obj: unknown, klass: string) => boolean;
type GetExcludedId = () => string;

export function tryEvaluateModifyPtWhereReferenceStats(args: {
  /** Game state, so "its power" / "that creature's power" read the shared current P/T (pumps, set-base effects). */
  state?: GameState;
  raw: string;
  battlefield: readonly BattlefieldPermanent[];
  controllerId: string;
  targetCreatureId?: string;
  ctx?: OracleIRExecutionContext;
  findPlayerById: FindPlayerById;
  findObjectById: FindObjectById;
  findObjectByName: FindObjectByName;
  getSourceRef: GetSourceRef;
  resolveLastSacrificedSnapshot: ResolveLastSacrificedSnapshot;
  getCardManaValue: GetCardManaValue;
  typeLineLower: TypeLineLower;
  getColorsFromObject: GetColorsFromObject;
  getColorsOfManaSpent: GetColorsOfManaSpent;
  getAmountOfManaSpent: GetAmountOfManaSpent;
  getAmountOfSpecificManaSymbolSpent: GetAmountOfSpecificManaSymbolSpent;
  normalizeOracleText: NormalizeOracleText;
  hasExecutorClass: HasExecutorClass;
  getExcludedId: GetExcludedId;
}): number | null {
  const {
    state,
    raw,
    battlefield,
    controllerId,
    targetCreatureId,
    ctx,
    findPlayerById,
    findObjectById,
    findObjectByName,
    getSourceRef,
    resolveLastSacrificedSnapshot,
    getCardManaValue,
    typeLineLower,
    getColorsFromObject,
    getColorsOfManaSpent,
    getAmountOfManaSpent,
    getAmountOfSpecificManaSymbolSpent,
    normalizeOracleText,
    hasExecutorClass,
    getExcludedId,
  } = args;

  {
    const m = raw.match(/^x is half your life total(?:, rounded (up|down))?$/i);
    if (m) {
      const controller = findPlayerById(controllerId);
      if (!controller) return null;
      const life = Number(controller.life);
      if (!Number.isFinite(life)) return null;
      const mode = String(m[1] || '').toLowerCase();
      if (mode === 'down') return Math.floor(life / 2);
      return Math.ceil(life / 2);
    }
  }

  {
    const m = raw.match(/^x is its (power|toughness)$/i);
    if (m) {
      const which = String(m[1] || '').toLowerCase();
      const refId = String(
        targetCreatureId ||
          ctx?.targetCreatureId ||
          ctx?.selectorContext?.targetCreatureId ||
          ctx?.targetPermanentId ||
          ctx?.selectorContext?.targetPermanentId ||
          ctx?.sourceId ||
          ''
      ).trim();
      if (!refId) return null;
      const target = findObjectById(refId) ?? battlefield.find((p: any) => p.id === refId) as any;
      if (!target) return null;
      if (which === 'power') {
        const power = (state ? readCurrentPower(state, target, ctx) : null) ?? readPermanentPower(target);
        return power === null ? null : power;
      }
      const toughness = (state ? readCurrentToughness(state, target, ctx) : null) ?? readPermanentToughness(target);
      return toughness === null ? null : toughness;
    }
  }

  {
    const m = raw.match(/^x is (that|this|its) creature'?s (power|toughness)$/i);
    if (m) {
      const refWord = String(m[1] || '').toLowerCase();
      const which = String(m[2] || '').toLowerCase();
      const targetId = refWord === 'this' || refWord === 'its'
        ? String(ctx?.sourceId || '').trim()
        : String(
            targetCreatureId ||
              ctx?.targetCreatureId ||
              ctx?.selectorContext?.targetCreatureId ||
              ctx?.targetPermanentId ||
              ctx?.selectorContext?.targetPermanentId ||
              ''
          ).trim();

      const readFromSacrificedSnapshot = (): number | null => {
        if (refWord !== 'that') return null;
        const snapshot = resolveLastSacrificedSnapshot('creature');
        if (!snapshot) return null;
        const value = which === 'power' ? snapshot.power : snapshot.toughness;
        return value === null || !Number.isFinite(value) ? null : value;
      };

      if (!targetId) {
        return readFromSacrificedSnapshot();
      }
      // CR 608.2h: "this creature's power" after the source died (Flesh Carver) uses last-known info.
      const sourceLastKnown = refWord !== 'that' && !battlefield.some((p: any) => String(p?.id || '').trim() === targetId)
        ? getSourceLastKnownPermanent(state, ctx)
        : null;
      const target = sourceLastKnown ?? findObjectById(targetId) ?? battlefield.find((p: any) => p.id === targetId) as any;
      if (sourceLastKnown) {
        const lastKnownStat = Number(which === 'power' ? sourceLastKnown.power : sourceLastKnown.toughness);
        if (Number.isFinite(lastKnownStat)) return lastKnownStat;
      }
      if (!target) {
        return readFromSacrificedSnapshot();
      }
      if (which === 'power') {
        const power = (state ? readCurrentPower(state, target, ctx) : null) ?? readPermanentPower(target);
        return power === null ? null : power;
      }
      const toughness = (state ? readCurrentToughness(state, target, ctx) : null) ?? readPermanentToughness(target);
      return toughness === null ? null : toughness;
    }
  }

  {
    const m = raw.match(/^x is its mana value$/i);
    if (m) {
      const sourceId = String(ctx?.sourceId || '').trim();
      const targetId = String(targetCreatureId || '').trim();
      // "Target creature gets +0/+X, where X is its mana value": "its" is the affected creature
      // when that creature has known mana data; otherwise fall back to the source (equipment/aura pumps).
      const hasManaData = (obj: any): boolean => {
        if (!obj) return false;
        const keys = ['manaValue', 'mana_value', 'cmc', 'manaCost', 'mana_cost'];
        return keys.some((k) => obj?.[k] !== undefined && obj?.[k] !== null)
          || keys.some((k) => obj?.card?.[k] !== undefined && obj?.card?.[k] !== null);
      };
      const targetRef = targetId ? findObjectById(targetId) : null;
      const sourceRef = sourceId ? findObjectById(sourceId) : null;
      const ref = (hasManaData(targetRef) ? targetRef : null) || sourceRef || targetRef;
      if (!ref) return null;
      const mv = getCardManaValue(ref);
      return Number.isFinite(mv as number) ? (mv as number) : null;
    }
  }

  {
    const m = raw.match(/^x is that spell'?s mana value$/i);
    if (m) {
      const referenceMv = Number(ctx?.referenceSpellManaValue);
      if (Number.isFinite(referenceMv)) return Math.max(0, referenceMv);

      const spellId = String(
        ctx?.targetSpellId || ctx?.selectorContext?.targetSpellId || ''
      ).trim();
      if (spellId) {
        const spellRef = findObjectById(spellId);
        if (spellRef) {
          const mv = getCardManaValue((spellRef as any)?.spell || (spellRef as any)?.card || spellRef);
          if (mv !== null) return mv;
        }
      }

      const ref = getSourceRef();
      if (!ref) return null;
      const mv = getCardManaValue((ref as any)?.spell || (ref as any)?.card || ref);
      return Number.isFinite(mv as number) ? (mv as number) : null;
    }
  }

  {
    const m = raw.match(/^x is the number of colors that spell is$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      return getColorsFromObject((ref as any)?.spell || (ref as any)?.card || ref).length;
    }
  }

  {
    const m = raw.match(/^x is the number of colors that (creature|card|permanent) was$/i);
    if (m) {
      const subject = String(m[1] || '').toLowerCase();
      const snapshot = resolveLastSacrificedSnapshot(
        subject === 'card' ? 'card' : (subject as 'creature' | 'permanent')
      );
      if (snapshot) {
        return snapshot.colors.length;
      }

      const ref = getSourceRef();
      if (!ref) return null;

      const refCard = (ref as any)?.card || ref;
      typeLineLower(refCard);
      if (subject === 'creature' && !hasExecutorClass(ref, 'creature')) return null;
      if (subject === 'permanent') {
        const isPermanent = hasExecutorClass(ref, 'permanent');
        if (!isPermanent) return null;
      }

      return getColorsFromObject(refCard).length;
    }
  }

  {
    const m = raw.match(/^x is this spell'?s intensity$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      const n = Number((ref as any)?.intensity ?? (ref as any)?.intensityValue ?? (ref as any)?.card?.intensity ?? (ref as any)?.card?.intensityValue);
      return Number.isFinite(n) ? Math.max(0, n) : null;
    }
  }

  {
    const m = raw.match(/^x is the number of colors of mana spent to cast (?:this|that) spell$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      return getColorsOfManaSpent(ref);
    }
  }

  {
    const m = raw.match(/^x is the amount of mana spent to cast (?:this|that) spell$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      return getAmountOfManaSpent(ref);
    }
  }

  {
    const m = raw.match(/^x is the amount of \{([wubrgcs])\} spent to cast (?:this|that) spell$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      return getAmountOfSpecificManaSymbolSpent(ref, String(m[1] || ''));
    }
  }

  {
    const m = raw.match(
      /^x is the (?:(?:total )?amount of mana paid this way|(?:total )?amount of mana that player paid this way)$/i
    );
    if (m) {
      const fromCtx = Number(ctx?.xValue ?? ctx?.referenceAmount);
      if (Number.isFinite(fromCtx)) return Math.max(0, Math.floor(fromCtx));
      const ref = getSourceRef();
      if (!ref) return null;
      return getAmountOfManaSpent(ref);
    }
  }

  {
    const m = raw.match(/^x is the amount of \{([wubrgcse])\} paid this way$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      return getAmountOfSpecificManaSymbolSpent(ref, String(m[1] || ''));
    }
  }

  {
    const m = raw.match(/^x is the amount of generic mana in (?:that|this) spell['\u2019]?s mana cost$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      const manaCostStr = String(
        (ref as any)?.manaCost ||
        (ref as any)?.mana_cost ||
        (ref as any)?.card?.manaCost ||
        (ref as any)?.card?.mana_cost ||
        (ref as any)?.spell?.manaCost ||
        (ref as any)?.spell?.mana_cost ||
        ''
      );
      if (!manaCostStr) return 0;
      let generic = 0;
      for (const mt of manaCostStr.matchAll(/\{(\d+)\}/g)) {
        generic += Number(mt[1]);
      }
      return generic;
    }
  }

  {
    const m = raw.match(/^x is that card'?s mana value$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      const mv = getCardManaValue((ref as any)?.card || ref);
      return Number.isFinite(mv as number) ? (mv as number) : null;
    }
  }

  {
    const m = raw.match(/^x is (?:the )?(?:mana value of the exiled card|exiled card'?s mana value|revealed card'?s mana value|discarded card'?s mana value)$/i);
    if (m) {
      const ref = getSourceRef();
      if (!ref) return null;
      const mv = getCardManaValue((ref as any)?.card || ref);
      return Number.isFinite(mv as number) ? (mv as number) : null;
    }
  }

  {
    const m = raw.match(/^x is ([a-z0-9 ,.'-]+)'s (power|toughness|mana value|intensity)$/i);
    if (m) {
      const ownerName = String(m[1] || '').trim();
      const which = String(m[2] || '').toLowerCase();
      if (!ownerName) return null;
      const normalizedOwner = normalizeOracleText(ownerName);
      if (
        normalizedOwner === 'this' ||
        normalizedOwner === 'that' ||
        normalizedOwner === 'its' ||
        normalizedOwner === 'it' ||
        /^(?:this|that|its)\s+\w+/.test(normalizedOwner)
      ) {
        // Let dedicated pronoun/antecedent matchers handle these forms.
      } else {
        const ref = findObjectByName(ownerName);
        if (!ref) return null;
        const refCard = (ref as any)?.card || ref;

        if (which === 'intensity') {
          const intensity = Number((ref as any)?.intensity ?? (ref as any)?.intensityValue ?? (refCard as any)?.intensity ?? (refCard as any)?.intensityValue);
          return Number.isFinite(intensity) ? intensity : null;
        }

        if (which === 'mana value') {
          const mv = getCardManaValue(refCard);
          return Number.isFinite(mv as number) ? (mv as number) : null;
        }

        const rawValue = which === 'power'
          ? ((ref as any)?.power ?? (refCard as any)?.power)
          : ((ref as any)?.toughness ?? (refCard as any)?.toughness);
        const n = Number(rawValue);
        return Number.isFinite(n) ? n : null;
      }
    }
  }

  {
    const m = raw.match(/^x is (that|this|its) (creature|permanent|artifact|enchantment|planeswalker|card)'?s (power|toughness|mana value|intensity)$/i);
    if (m) {
      const refWord = String(m[1] || '').toLowerCase();
      const objectWord = String(m[2] || '').toLowerCase();
      const statWord = String(m[3] || '').toLowerCase();
      const snapshot = resolveLastSacrificedSnapshot(
        objectWord === 'card' ? 'card' : (objectWord as 'creature' | 'artifact' | 'permanent')
      );

      let refId = '';
      if (refWord === 'that' && objectWord === 'creature' && targetCreatureId) {
        refId = String(targetCreatureId);
      } else if ((refWord === 'this' || refWord === 'its') && String(ctx?.sourceId || '').trim()) {
        refId = String(ctx?.sourceId || '').trim();
      } else if (targetCreatureId) {
        refId = String(targetCreatureId);
      }

      if (!refId) {
        if (!snapshot || statWord === 'intensity') return null;
        if (statWord === 'mana value') return snapshot.manaValue;
        return statWord === 'power' ? snapshot.power : snapshot.toughness;
      }
      const target = (battlefield.find((p: any) => String(p?.id || '').trim() === refId)
        ?? (refWord !== 'that' ? getSourceLastKnownPermanent(state, ctx) : null)) as any;
      if (!target) {
        if (!snapshot || statWord === 'intensity') return null;
        if (statWord === 'mana value') return snapshot.manaValue;
        return statWord === 'power' ? snapshot.power : snapshot.toughness;
      }

      if (statWord === 'mana value') {
        return getCardManaValue(target?.card || target);
      }

      if (statWord === 'intensity') {
        const intensity = Number(target?.intensity ?? target?.intensityValue ?? target?.card?.intensity ?? target?.card?.intensityValue);
        return Number.isFinite(intensity) ? intensity : null;
      }

      const rawValue = statWord === 'power'
        ? ((state ? readCurrentPower(state, target, ctx) : null) ?? readPermanentPower(target))
        : (state ? readCurrentToughness(state, target, ctx) : null) ?? Number(target.toughness ?? target.baseToughness ?? target.card?.toughness);
      const val = statWord === 'power' ? rawValue : Number(rawValue);
      return val === null || !Number.isFinite(val) ? null : val;
    }
  }

  {
    const m = raw.match(/^x is its (power|toughness)$/i);
    if (m) {
      if (!targetCreatureId) return null;
      const target = battlefield.find((p: any) => p.id === targetCreatureId) as any;
      if (!target) return null;
      const which = String(m[1] || '').toLowerCase();
      const rawValue = which === 'power'
        ? (target.power ?? target.card?.power)
        : (target.toughness ?? target.card?.toughness);
      const val = Number(rawValue);
      return Number.isFinite(val) ? val : null;
    }
  }

  {
    const m = raw.match(/^x is the number of ([+\-\d/]+|[a-z][a-z0-9+\-/ ]*) counters on (?:this|that|it)(?: (creature|artifact|enchantment|planeswalker|permanent|card))?$/i);
    if (m) {
      const counterType = String(m[1] || '').toLowerCase().trim();
      const objectWord = String(m[2] || '').toLowerCase().trim();
      const sourceId = String(ctx?.sourceId || '').trim();
      let targetId: string | undefined;
      if (objectWord === 'creature') {
        targetId = targetCreatureId || sourceId || undefined;
      } else if (objectWord) {
        targetId = sourceId || targetCreatureId || undefined;
      } else {
        targetId = targetCreatureId || sourceId || undefined;
      }
      if (!targetId || !counterType) return null;
      const target = battlefield.find((p: any) => String(p?.id || '').trim() === targetId) as any;
      if (!target) return null;
      const counters = (target as any)?.counters;
      if (!counters || typeof counters !== 'object') return 0;
      const value = Number((counters as any)[counterType]);
      return Number.isFinite(value) ? Math.max(0, value) : 0;
    }
  }

  {
    const m = raw.match(/^x is the number of counters on (this|that) creature$/i);
    if (m) {
      // "that creature" after it left the battlefield ("Destroy target creature. ... where X is the number
      // of counters on that creature"): the target, read from last-known information.
      const isThat = String(m[1] || '').toLowerCase() === 'that';
      const boundTargetId = targetCreatureId || ctx?.targetCreatureId || ctx?.selectorContext?.targetCreatureId || ctx?.targetPermanentId;
      const targetId = (isThat ? boundTargetId || getExcludedId() : getExcludedId()) || undefined;
      if (!targetId) return null;
      const target = battlefield.find((p: any) => p.id === targetId) as any;
      const lastKnown = !target && isThat ? readLastKnownCountersFromLedger(ctx, targetId) : null;
      if (!target && !lastKnown) return null;
      const counters = target ? (target as any).counters : lastKnown;
      if (!counters || typeof counters !== 'object') return 0;
      return (Object.values(counters) as any[]).reduce((sum: number, v: any) => {
        const n = Number(v);
        return sum + (Number.isFinite(n) ? Math.max(0, n) : 0);
      }, 0);
    }
  }

  return null;
}
