import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readPermanentPower, readPermanentToughness } from './oracleIRExecutorCreatureStepUtils';
import { readCurrentPower, readCurrentToughness } from './oracleIRExecutorCurrentPowerToughness';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';
import { readLastKnownCountersFromLedger } from './oracleIRExecutorActedThisWayCounts';
import { findObjectByIdAcrossZones } from './oracleIRExecutorZoneObjectLookup';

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
      const live = refId
        ? (findObjectById(refId) ?? battlefield.find((p: any) => p.id === refId) as any)
        : null;
      const target = live || getSourceRef();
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

  const manaValueOfRecordedCard = (): number | null => {
    const recorded = ctx as {
      lastRevealedCards?: readonly unknown[];
      lastMovedCards?: readonly unknown[];
      lastExiledCards?: readonly unknown[];
      lastDiscardedCards?: readonly unknown[];
    } | undefined;
    const pools = [
      recorded?.lastRevealedCards,
      recorded?.lastMovedCards,
      recorded?.lastExiledCards,
      recorded?.lastDiscardedCards,
    ];
    for (const cards of pools) {
      if (!Array.isArray(cards) || cards.length === 0) continue;
      const chosen = cards[cards.length - 1];
      const mv = getCardManaValue((chosen as { card?: unknown })?.card || chosen);
      if (Number.isFinite(mv as number)) return mv as number;
    }
    return null;
  };
  const manaValueOfThatCard = (): number | null => {
    const recorded = manaValueOfRecordedCard();
    if (recorded !== null) return recorded;
    const ref = getSourceRef();
    if (!ref) return null;
    const sourceMv = getCardManaValue((ref as { card?: unknown })?.card || ref);
    return Number.isFinite(sourceMv as number) ? (sourceMv as number) : null;
  };

  {
    const m = raw.match(/^x is the sacrificed (?:creature|artifact|permanent|land|enchantment|planeswalker)'s mana value$/i);
    if (m) {
      const snapshot = resolveLastSacrificedSnapshot('card');
      const manaValue = snapshot?.manaValue;
      if (typeof manaValue !== 'number' || !Number.isFinite(manaValue)) return null;
      return manaValue;
    }
  }

  {
    const m = raw.match(/^x is that card'?s mana value$/i);
    if (m) return manaValueOfThatCard();
  }

  {
    const m = raw.match(/^x is (?:the )?(?:mana value of the exiled card|exiled card'?s mana value|revealed card'?s mana value|discarded card'?s mana value)$/i);
    if (m) return manaValueOfThatCard();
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
    const m = raw.match(/^x is (that|this|its) (creature|permanent|artifact|enchantment|planeswalker|card)['\u2019]?s (power|toughness|mana value|intensity)$/i);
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

      const movedOfType = (): any => (Array.isArray(ctx?.lastMovedCards) ? ctx.lastMovedCards : []).find((card: any) => {
        if (objectWord === 'card' || objectWord === 'permanent') return true;
        return String(typeLineLower(card) || '').toLowerCase().includes(objectWord);
      });
      if (!refId) {
        if (statWord === 'mana value') {
          const movedMv = getCardManaValue((movedOfType() as any)?.card || movedOfType());
          if (movedMv !== null) return movedMv;
        }
        if (!snapshot || statWord === 'intensity') return null;
        if (statWord === 'mana value') return snapshot.manaValue;
        return statWord === 'power' ? snapshot.power : snapshot.toughness;
      }
      const target = (battlefield.find((p: any) => String(p?.id || '').trim() === refId)
        ?? findObjectById(refId)
        ?? (state ? findObjectByIdAcrossZones(state, refId) : null)
        ?? (refWord !== 'that' ? getSourceLastKnownPermanent(state, ctx) : null)) as any;
      if (!target) {
        if (statWord === 'mana value') {
          const movedMv = getCardManaValue((movedOfType() as any)?.card || movedOfType());
          if (movedMv !== null) return movedMv;
        }
        if (statWord === 'power' || statWord === 'toughness') {
          const moved = movedOfType();
          const movedStat = moved
            ? Number(statWord === 'power'
              ? (moved.power ?? moved.card?.power)
              : (moved.toughness ?? moved.card?.toughness))
            : NaN;
          if (Number.isFinite(movedStat)) return movedStat;
        }
        if (!snapshot || statWord === 'intensity') return null;
        if (statWord === 'mana value') return snapshot.manaValue;
        return statWord === 'power' ? snapshot.power : snapshot.toughness;
      }

      if (statWord === 'mana value') {
        const targetType = String(typeLineLower(target) || '').toLowerCase();
        const wantsSpecificType = objectWord !== 'card' && objectWord !== 'permanent';
        const targetMatches = !wantsSpecificType || targetType.includes(objectWord);
        const targetMv = getCardManaValue(target?.card || target);
        if (targetMatches && targetMv !== null) return targetMv;
        const moved = (Array.isArray(ctx?.lastMovedCards) ? ctx.lastMovedCards : []).find((card: any) => {
          if (!wantsSpecificType) return true;
          return String(typeLineLower(card) || '').toLowerCase().includes(objectWord);
        });
        const movedMv = moved ? getCardManaValue((moved as any)?.card || moved) : null;
        if (movedMv !== null) return movedMv;
        const source = getSourceRef();
        const sourceMv = source ? getCardManaValue((source as any)?.card || source) : null;
        if (sourceMv !== null) return sourceMv;
        return targetMv;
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
      const target = (battlefield.find((p: any) => String(p?.id || '').trim() === targetId) as any)
        || (sourceId && targetId === sourceId ? (getSourceLastKnownPermanent(state, ctx) as any) : null);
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
      const sourceLastKnown = !target && !isThat ? (getSourceLastKnownPermanent(state, ctx) as any) : null;
      const lastKnown = !target && isThat
        ? readLastKnownCountersFromLedger(ctx, targetId)
        : (sourceLastKnown?.counters && typeof sourceLastKnown.counters === 'object' ? sourceLastKnown.counters : null);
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
