import type { BattlefieldPermanent } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readFilterPower } from './oracleIRFilterPowerToughness';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds';
import { parseSimpleBattlefieldSelector } from './oracleIRExecutorBattlefieldParser';
import { permanentMatchesSelector, permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';

const WUBRG = ['W', 'U', 'B', 'R', 'G'] as const;

function getDistinctWubrgColorCount(perm: BattlefieldPermanent): number {
  const permColors = Array.isArray((perm as any)?.colors) ? (perm as any).colors : [];
  const cardColors = Array.isArray((perm as any)?.card?.colors) ? (perm as any).card.colors : [];
  const raw = permColors.length > 0 ? permColors : cardColors;
  const seen = new Set<string>();
  for (const c of raw) {
    const up = String(c || '').trim().toUpperCase();
    if (up === 'W' || up === 'WHITE') seen.add('W');
    else if (up === 'U' || up === 'BLUE') seen.add('U');
    else if (up === 'B' || up === 'BLACK') seen.add('B');
    else if (up === 'R' || up === 'RED') seen.add('R');
    else if (up === 'G' || up === 'GREEN') seen.add('G');
  }
  return seen.size;
}

function getEnchantedPermanentIds(battlefield: readonly BattlefieldPermanent[]): Set<string> {
  const enchanted = new Set<string>();
  const auraIds = new Set<string>();
  for (const perm of battlefield) {
    const tl = getExecutorTypeLineLower(perm);
    if (!/\baura\b/i.test(tl)) continue;
    const pid = String((perm as any)?.id || '').trim();
    if (pid) auraIds.add(pid);
    const attachedTo = String((perm as any)?.attachedTo || '').trim();
    if (attachedTo) enchanted.add(attachedTo);
  }
  for (const perm of battlefield) {
    const attachments = Array.isArray((perm as any)?.attachments) ? (perm as any).attachments : [];
    if (attachments.some((id: unknown) => auraIds.has(String(id || '').trim()))) {
      const pid = String((perm as any)?.id || '').trim();
      if (pid) enchanted.add(pid);
    }
  }
  return enchanted;
}

function matchBaseMassSelector(
  battlefield: readonly BattlefieldPermanent[],
  basePhrase: string,
  ctx: OracleIRExecutionContext
): BattlefieldPermanent[] | null {
  const cleaned = String(basePhrase || '').trim();
  if (!cleaned) return null;

  // Handle compound types like "all creatures and planeswalkers", "all artifacts and creatures"
  const compoundTypes = cleaned.match(
    /^(?:all|each)\s+(artifacts?|creatures?|enchantments?|lands?|planeswalkers?)\s+and\s+(artifacts?|creatures?|enchantments?|lands?|planeswalkers?)(?:\s+(you control|you don't control|your opponents control))?$/i
  );
  if (compoundTypes) {
    const t1 = compoundTypes[1]!.replace(/s$/i, '').toLowerCase();
    const t2 = compoundTypes[2]!.replace(/s$/i, '').toLowerCase();
    const ctrlClause = String(compoundTypes[3] || '').trim().toLowerCase();
    const controllerId = String(ctx.controllerId || '').trim();
    return battlefield.filter((perm) => {
      if (!permanentMatchesType(perm, t1 as any) && !permanentMatchesType(perm, t2 as any)) return false;
      const permCtrl = String((perm as any)?.controller || '').trim();
      if (ctrlClause === 'you control') return permCtrl === controllerId;
      if (ctrlClause === "you don't control" || ctrlClause === 'your opponents control') {
        return Boolean(permCtrl) && permCtrl !== controllerId;
      }
      return true;
    });
  }

  const selector = parseSimpleBattlefieldSelector({ kind: 'raw', text: cleaned } as any);
  if (!selector) return null;
  const matchesNonbasic = (perm: BattlefieldPermanent) =>
    !(selector as { nonbasicOnly?: boolean }).nonbasicOnly ||
    !/\bbasic\b/.test(getExecutorTypeLineLower(perm));
  return battlefield
    .filter((perm) => permanentMatchesSelector(perm, selector, ctx))
    .filter(matchesNonbasic);
}

function resolveNumericOrX(raw: string, ctx: OracleIRExecutionContext): number | null {
  const t = String(raw || '').trim().toLowerCase();
  if (t === 'x') {
    const xVal = ctx.xValue ?? ctx.selectorContext?.xValue ?? (ctx as any).castXValue;
    return typeof xVal === 'number' && Number.isFinite(xVal) ? xVal : null;
  }
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function getSourceCounterCount(
  battlefield: readonly BattlefieldPermanent[],
  counterName: string,
  ctx: OracleIRExecutionContext
): number {
  const needle = counterName.trim().toLowerCase();
  const readFromMap = (map: unknown): number | null => {
    if (!map || typeof map !== 'object') return null;
    for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
      if (String(k).trim().toLowerCase() === needle) {
        const n = Number(v);
        if (Number.isFinite(n)) return Math.max(0, n);
      }
    }
    return 0;
  };
  const sourceId = String(ctx.sourceId || '').trim();
  const sourcePerm = sourceId
    ? battlefield.find((p) => String((p as any)?.id || '').trim() === sourceId)
    : undefined;
  if (sourcePerm) {
    const found = readFromMap((sourcePerm as any)?.counters);
    if (found !== null) return found;
  }
  const deathCounters = readFromMap((ctx as any).sourceCountersAtDeath ?? (ctx as any).sourceCounters);
  return deathCounters ?? 0;
}

export function tryResolveFilteredMassDestroyTargets(
  battlefield: readonly BattlefieldPermanent[],
  targetText: string,
  ctx: OracleIRExecutionContext,
  resolveSubTarget: (subText: string) => BattlefieldPermanent[]
): BattlefieldPermanent[] | null {
  const text = String(targetText || '').replace(/\u2019/g, "'").trim();
  if (!/^(?:all|each)\b/i.test(text)) return null;

  // 1. Compound "all <A> and all <B>" / "each <A> and each <B>" (e.g. In Garruk's Wake)
  if (/\s+and\s+(?:all|each)\b/i.test(text)) {
    const parts = text.split(/\s+and\s+(?=(?:all|each)\b)/i).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const seen = new Set<string>();
      const out: BattlefieldPermanent[] = [];
      for (const part of parts) {
        for (const perm of resolveSubTarget(part)) {
          const id = String((perm as any)?.id || '').trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          out.push(perm);
        }
      }
      return out;
    }
  }

  // 2. "... except for commanders" / "... other than commanders" (e.g. Slash the Ranks)
  const exceptCommanders = text.match(/^((?:all|each)\s+.+?)\s+(?:except for|other than)\s+commanders$/i);
  if (exceptCommanders) {
    const base = matchBaseMassSelector(battlefield, exceptCommanders[1]!, ctx);
    if (base) return base.filter((perm) => !Boolean((perm as any)?.isCommander));
  }

  // 3. "... except for this permanent/creature/..." (e.g. Mageta the Lion)
  const exceptSelf = text.match(
    /^((?:all|each)\s+.+?)\s+(?:except for|other than)\s+this\s+(?:creature|permanent|artifact|enchantment|planeswalker|land)$/i
  );
  if (exceptSelf) {
    const base = matchBaseMassSelector(battlefield, exceptSelf[1]!, ctx);
    const sourceId = String(ctx.sourceId || '').trim();
    if (base) return base.filter((perm) => String((perm as any)?.id || '').trim() !== sourceId);
  }

  // 4. "... that isn't all colors" / "... that aren't all colors" (e.g. Iridian Maelstrom)
  const notAllColors = text.match(/^((?:all|each)\s+.+?)\s+that\s+(?:isn't|aren't)\s+all\s+colors$/i);
  if (notAllColors) {
    const base = matchBaseMassSelector(battlefield, notAllColors[1]!, ctx);
    if (base) return base.filter((perm) => getDistinctWubrgColorCount(perm) < WUBRG.length);
  }

  // 5. "... that aren't enchanted" / "... that isn't enchanted" (e.g. Winds of Rath)
  const notEnchanted = text.match(/^((?:all|each)\s+.+?)\s+that\s+(?:isn't|aren't)\s+enchanted$/i);
  if (notEnchanted) {
    const base = matchBaseMassSelector(battlefield, notEnchanted[1]!, ctx);
    if (base) {
      const enchantedIds = getEnchantedPermanentIds(battlefield);
      return base.filter((perm) => !enchantedIds.has(String((perm as any)?.id || '').trim()));
    }
  }

  // 6. "... with mana value X or less / greater" (e.g. Forced March, Meltdown, Vicious Rivalry)
  const mvBound = text.match(/^((?:all|each)\s+.+?)\s+with\s+mana\s+value\s+(x|\d+)\s+or\s+(less|greater)$/i);
  if (mvBound) {
    const base = matchBaseMassSelector(battlefield, mvBound[1]!, ctx);
    const threshold = resolveNumericOrX(mvBound[2]!, ctx);
    if (base && threshold !== null) {
      const isLess = mvBound[3]!.toLowerCase() === 'less';
      return base.filter((perm) => {
        const mv = getCardManaValue((perm as any)?.card ?? perm);
        return isLess ? mv <= threshold : mv >= threshold;
      });
    }
  }

  // 7. "... with mana value equal to the number of <counter> counters on this <perm>" (e.g. Powder Keg)
  const mvEqCounters = text.match(
    /^((?:all|each)\s+.+?)\s+with\s+mana\s+value\s+equal\s+to\s+the\s+number\s+of\s+([a-z0-9+\/-]+)\s+counters\s+on\s+this\s+(?:artifact|creature|enchantment|permanent)$/i
  );
  if (mvEqCounters) {
    const base = matchBaseMassSelector(battlefield, mvEqCounters[1]!, ctx);
    if (base) {
      const count = getSourceCounterCount(battlefield, mvEqCounters[2]!, ctx);
      return base.filter((perm) => getCardManaValue((perm as any)?.card ?? perm) === count);
    }
  }

  // 8. "... with the same mana value as the sacrificed <type>" (e.g. Sanguine Praetor)
  const sameMvSac = text.match(
    /^((?:all|each)\s+.+?)\s+with\s+the\s+same\s+mana\s+value\s+as\s+the\s+sacrificed\s+(?:creature|artifact|enchantment|permanent|land)$/i
  );
  if (sameMvSac) {
    const base = matchBaseMassSelector(battlefield, sameMvSac[1]!, ctx);
    const sacrificed = Array.isArray((ctx as any).lastSacrificedPermanents)
      ? (ctx as any).lastSacrificedPermanents
      : [];
    if (base && sacrificed.length > 0) {
      const mvs = new Set(sacrificed.map((p: any) => getCardManaValue(p?.card ?? p)));
      return base.filter((perm) => mvs.has(getCardManaValue((perm as any)?.card ?? perm)));
    }
  }

  // 9. "... with power greater/less than target/that creature's power" (e.g. Fell the Mighty, Mandate of Abaddon)
  const powerCmp = text.match(
    /^((?:all|each)\s+.+?)\s+with\s+power\s+(greater|less)\s+than\s+(?:target|that)\s+creature's\s+power$/i
  );
  if (powerCmp) {
    const base = matchBaseMassSelector(battlefield, powerCmp[1]!, ctx);
    const boundIds = collectBoundBattlefieldIds(ctx);
    const refPerm = boundIds.length > 0
      ? battlefield.find((p) => String((p as any)?.id || '').trim() === boundIds[0])
      : undefined;
    if (base && refPerm) {
      const refPower = readFilterPower(refPerm);
      if (refPower !== null) {
        const isGreater = powerCmp[2]!.toLowerCase() === 'greater';
        return base.filter((perm) => {
          const pwr = readFilterPower(perm);
          if (pwr === null) return false;
          return isGreater ? pwr > refPower : pwr < refPower;
        });
      }
    }
  }

  return null;
}
