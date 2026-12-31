import { readFilterPower } from './oracleIRFilterPowerToughness';
import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { hasDefender } from './actions/combat';
import { countDilemmasFacedThisTurn, countFederationCreatureTypes, countOpponentsAttackedThisTurn } from './trekCountBases';

type TypeLineLower = (obj: unknown) => string;
type IsAttackingObject = (obj: unknown) => boolean;
type HasFlyingKeyword = (obj: unknown) => boolean;
type HasExecutorClass = (obj: unknown, klass: string) => boolean;
type GetExcludedId = () => string;
type ParseClassList = (value: string) => readonly string[] | null;
type FindObjectById = (id: string) => unknown | null;
type NormalizeOracleText = (value: string) => string;

export function tryEvaluateModifyPtWhereMiscCounts(args: {
  state: GameState;
  raw: string;
  battlefield: readonly BattlefieldPermanent[];
  controlled: readonly BattlefieldPermanent[];
  opponentsControlled: readonly BattlefieldPermanent[];
  controllerId: string;
  ctx?: OracleIRExecutionContext;
  typeLineLower: TypeLineLower;
  isAttackingObject: IsAttackingObject;
  hasFlyingKeyword: HasFlyingKeyword;
  hasExecutorClass: HasExecutorClass;
  getExcludedId: GetExcludedId;
  parseClassList: ParseClassList;
  findObjectById: FindObjectById;
  normalizeOracleText: NormalizeOracleText;
}): number | null {
  const {
    state,
    raw,
    battlefield,
    controlled,
    opponentsControlled,
    controllerId,
    ctx,
    typeLineLower,
    isAttackingObject,
    hasFlyingKeyword,
    hasExecutorClass,
    getExcludedId,
    parseClassList,
    findObjectById,
    normalizeOracleText,
  } = args;

  if (/^x is the number of creatures? it devoured$/i.test(raw) || /^x is creatures? it devoured$/i.test(raw)) {
    const sourceId = String(ctx?.sourceId || '').trim();
    const source = (sourceId ? findObjectById(sourceId) : null)
      || (ctx as any)?.sourceLastKnownPermanent;
    const candidates = [
      source?.creaturesDevoured,
      source?.devoured,
      source?.card?.creaturesDevoured,
      source?.card?.devoured,
    ];
    for (const value of candidates) {
      const n = Number(value);
      if (Number.isFinite(n)) return Math.max(0, Math.floor(n));
    }
    return null;
  }

  {
    const m = raw.match(/^x is the number of (tapped|untapped) (.+) you control$/i);
    if (m) {
      const which = String(m[1] || '').toLowerCase();
      const classes = parseClassList(String(m[2] || ''));
      if (!classes) return null;
      return controlled.filter((p: any) => {
        const tapped = Boolean((p as any)?.tapped || (p as any)?.isTapped);
        if (which === 'tapped' ? !tapped : tapped) return false;
        return classes.some((klass) => hasExecutorClass(p, klass));
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of (tapped|untapped) creatures you control$/i);
    if (m) {
      const which = String(m[1] || '').toLowerCase();
      return controlled.filter((p: any) => {
        if (!hasExecutorClass(p, 'creature')) return false;
        const tapped = Boolean((p as any)?.tapped || (p as any)?.isTapped);
        return which === 'tapped' ? tapped : !tapped;
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of creatures you control$/i);
    if (m) {
      return controlled.filter((p: any) => hasExecutorClass(p, 'creature')).length;
    }
  }

  {
    const m = raw.match(/^x is the result minus (\d+)$/i);
    if (m) {
      const playerRoll = (state as any)?.lastDieRollByPlayer?.[controllerId];
      const rollResult = Number.isFinite(Number(playerRoll?.result))
        ? Number(playerRoll.result)
        : Number((state as any)?.lastDieRoll?.result);
      if (!Number.isFinite(rollResult)) return null;
      return Math.max(0, rollResult - Number(m[1] || 0));
    }
  }

  {
    const m = raw.match(/^x is the number of other creatures? you control$/i);
    if (m) {
      const excludedId = getExcludedId();
      return controlled.filter((p: any) => {
        if (excludedId && String((p as any)?.id || '').trim() === excludedId) return false;
        return hasExecutorClass(p, 'creature');
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of legendary creatures you control$/i);
    if (m) {
      return controlled.filter((p: any) => {
        const tl = typeLineLower(p);
        return tl.includes('legendary') && hasExecutorClass(p, 'creature');
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of creatures? attacking you$/i);
    if (m) {
      return (battlefield as any[]).filter((perm) => {
        if (String(perm?.controller || '').trim() === String(controllerId || '').trim()) return false;
        if (!hasExecutorClass(perm, 'creature') || !isAttackingObject(perm)) return false;
        // `attacking` may hold the defending player's id (or a planeswalker/battle id, or `true`).
        const attackingField = typeof perm?.attacking === 'string' ? perm.attacking.trim() : '';
        const attackingFieldIsPlayer = (state.players || []).some((player: any) => String(player?.id || '').trim() === attackingField);
        const attackingPlayerId = String(
          perm?.attackingPlayerId || perm?.defendingPlayerId || (attackingFieldIsPlayer ? attackingField : '') || '',
        ).trim();
        return !attackingPlayerId || attackingPlayerId === String(controllerId || '').trim();
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of creatures (?:you control with defender|with defender you control)$/i);
    if (m) {
      return controlled.filter((p: any) => hasExecutorClass(p, 'creature') && hasDefender(p)).length;
    }
  }

  {
    const plusOnePatterns = [
      /^x is the number of creatures you control with a \+1\/\+1 counter on (?:it|them)$/i,
      /^x is the number of creature you control with a \+1\/\+1 counter on it$/i,
      /^x is creature you control with a \+1\/\+1 counter on it$/i,
      /^x is the number of creatures you control with \+1\/\+1 counters on (?:it|them)$/i,
      /^creatures you control with a \+1\/\+1 counter on (?:it|them)$/i,
      /^creature you control with a \+1\/\+1 counter on (?:it|them)$/i,
    ];
    if (plusOnePatterns.some((pattern) => pattern.test(raw))) {
      return controlled.filter((p: any) => {
        if (!hasExecutorClass(p, 'creature')) return false;
        const counters = (p as any)?.counters;
        if (!counters || typeof counters !== 'object') return false;
        const amount = Number((counters as Record<string, unknown>)['+1/+1']);
        return Number.isFinite(amount) && amount > 0;
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of permanents you control with oil counters on them$/i);
    if (m) {
      return controlled.filter((p: any) => {
        const counters = (p as any)?.counters;
        if (!counters || typeof counters !== 'object') return false;
        const entries = Object.entries(counters as Record<string, unknown>);
        for (const [key, value] of entries) {
          if (String(key || '').trim().toLowerCase() !== 'oil') continue;
          const n = Number(value);
          return Number.isFinite(n) && n > 0;
        }
        return false;
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the total (power|toughness) of (other )?creatures you control$/i);
    if (m) {
      const which = String(m[1] || '').toLowerCase();
      const isOther = Boolean(String(m[2] || '').trim());
      const excludedId = isOther ? getExcludedId() : '';

      return controlled.reduce((sum: number, p: any) => {
        if (!hasExecutorClass(p, 'creature')) return sum;
        if (excludedId && String((p as any)?.id || '').trim() === excludedId) return sum;
        const n = Number(which === 'power'
          ? ((p as any)?.power ?? (p as any)?.card?.power)
          : ((p as any)?.toughness ?? (p as any)?.card?.toughness));
        return sum + (Number.isFinite(n) ? n : 0);
      }, 0);
    }
  }

  {
    const m = raw.match(/^x is the number of creatures you control with power (\d+) or greater$/i);
    if (m) {
      const threshold = Math.max(0, parseInt(String(m[1] || '0'), 10) || 0);
      return controlled.filter((p: any) => {
        if (!hasExecutorClass(p, 'creature')) return false;
        const n = readFilterPower(p) ?? Number((p as any)?.power ?? (p as any)?.card?.power);
        return Number.isFinite(n) && n >= threshold;
      }).length;
    }
  }

  // R32 Battlefront / dilemma count bases (Martok, Worf, Captain Sisko).
  if (/^x is the number of opponents you(?:'ve)? attacked this turn(?:\.|$)/i.test(raw)) return countOpponentsAttackedThisTurn(args.state, String(controllerId || ''));
  if (/^x is the number of dilemmas you(?:'ve| have)? faced this turn(?:\.|$)/i.test(raw)) return countDilemmasFacedThisTurn(args.state, String(controllerId || ''));

  {
    const m = raw.match(/^x is the number of creature types among non-borg creatures you control$/i);
    if (m) return countFederationCreatureTypes(controlled as any, String(controllerId || ''));
  }

  {
    const m = raw.match(/^x is the number of differently named lands you control$/i);
    if (m) {
      const seen = new Set<string>();
      for (const p of controlled as any[]) {
        if (!hasExecutorClass(p, 'land')) continue;
        const name = normalizeOracleText(String((p as any)?.name || (p as any)?.card?.name || ''));
        if (!name) continue;
        seen.add(name);
      }
      return seen.size;
    }
  }

  {
    const m = raw.match(/^x is the number of (.+)$/i);
    if (m) {
      const phrase = String(m[1] || '').toLowerCase();
      const mentionsAttackingCreatures = /\bcreatures?\b/.test(phrase) && /\battacking\b/.test(phrase);
      if (mentionsAttackingCreatures && !/\bwith\s+flying\b/.test(phrase) && !/\battacking\s+you\b/.test(phrase)) {
        const isOther = /\bother\b/.test(phrase);
        const excludedId = isOther ? getExcludedId() : '';
        const useOpponents = /\b(?:your opponents control|an opponent controls|you don['’]?t control|you do not control)\b/.test(phrase);
        const useControlled = /\byou control\b/.test(phrase);
        const pool = useOpponents ? opponentsControlled : useControlled ? controlled : battlefield;
        return pool.filter((p: any) => {
          if (excludedId && String((p as any)?.id || '').trim() === excludedId) return false;
          if (!hasExecutorClass(p, 'creature')) return false;
          return isAttackingObject(p);
        }).length;
      }
    }
  }

  {
    const m = raw.match(/^x is the number of creatures attacking you$/i);
    if (m) {
      return battlefield.filter((p: any) => {
        if (!hasExecutorClass(p, 'creature')) return false;
        if (!isAttackingObject(p)) return false;
        const attackedId = String((p as any)?.attacking || (p as any)?.attackingPlayerId || (p as any)?.defendingPlayerId || '').trim();
        return attackedId === controllerId;
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the difference between the chosen creatures'? powers$/i);
    if (m) {
      const chosenIds = Array.isArray(ctx?.selectorContext?.chosenObjectIds)
        ? ctx.selectorContext.chosenObjectIds.map(id => String(id || '').trim()).filter(Boolean)
        : [];
      if (chosenIds.length < 2) return null;

      const chosenCreatures = chosenIds
        .map(id => findObjectById(id))
        .filter((obj): obj is any => Boolean(obj) && hasExecutorClass(obj, 'creature'));
      if (chosenCreatures.length < 2) return null;

      const powerValues = chosenCreatures.slice(0, 2).map(obj => Number((obj as any)?.power ?? (obj as any)?.card?.power));
      if (powerValues.some(value => !Number.isFinite(value))) return null;
      return Math.abs(Number(powerValues[0]) - Number(powerValues[1]));
    }
  }

  {
    const m = raw.match(/^x is the total (power|toughness) of (other )?attacking creatures$/i);
    if (m) {
      const which = String(m[1] || '').toLowerCase();
      const isOther = Boolean(String(m[2] || '').trim());
      const excludedId = isOther ? getExcludedId() : '';

      return battlefield.reduce((sum: number, p: any) => {
        if (!hasExecutorClass(p, 'creature')) return sum;
        if (!isAttackingObject(p)) return sum;
        if (excludedId && String((p as any)?.id || '').trim() === excludedId) return sum;
        const n = Number(which === 'power'
          ? ((p as any)?.power ?? (p as any)?.card?.power)
          : ((p as any)?.toughness ?? (p as any)?.card?.toughness));
        return sum + (Number.isFinite(n) ? n : 0);
      }, 0);
    }
  }

  {
    const m = raw.match(/^x is the number of attacking creatures you control$/i);
    if (m) {
      return battlefield.filter((p: any) => {
        if (!hasExecutorClass(p, 'creature')) return false;
        if (String((p as any)?.controller || (p as any)?.controllerId || '').trim() !== String(controllerId || '').trim()) {
          return false;
        }
        return isAttackingObject(p);
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of attacking creatures with flying$/i);
    if (m) {
      return battlefield.filter((p: any) => {
        if (!hasExecutorClass(p, 'creature')) return false;
        if (!isAttackingObject(p)) return false;
        return hasFlyingKeyword(p);
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of players being attacked$/i);
    if (m) {
      const playerIds = new Set((state.players || []).map((p: any) => String((p as any)?.id || '').trim()).filter(Boolean));
      const attacked = new Set<string>();
      for (const p of battlefield as any[]) {
        if (!isAttackingObject(p)) continue;
        const candidates = [
          (p as any)?.attacking,
          (p as any)?.defendingPlayerId,
        ];
        for (const value of candidates) {
          const id = String(value || '').trim();
          if (id && playerIds.has(id)) attacked.add(id);
        }
      }
      return attacked.size;
    }
  }

  {
    const m = raw.match(/^x is the number of opponents who investigated this way$/i);
    if (m) {
      return (state.players || []).filter((player: any) => {
        const playerId = String(player?.id || '').trim();
        if (!playerId || playerId === String(controllerId || '').trim()) return false;
        return Boolean(player?.investigatedThisWay);
      }).length;
    }
  }

  {
    const m = raw.match(
      /^x is the number of (?:noncreature, nonland|noncreature nonland) cards in your graveyard$/i,
    );
    if (m) {
      const player = (state.players || []).find(
        (entry: any) => String(entry?.id || '').trim() === String(controllerId || '').trim(),
      ) as any;
      const graveyard = Array.isArray(player?.graveyard) ? player.graveyard : [];
      return graveyard.filter((card: any) => {
        const typeLine = String((card as any)?.type_line || (card as any)?.typeLine || '').toLowerCase();
        return !/\bcreature\b/.test(typeLine) && !/\bland\b/.test(typeLine);
      }).length;
    }
  }

  {
    const m = raw.match(/^x is the number of card types among cards in all graveyards$/i);
    if (m) {
      const seen = new Set<string>();
      for (const player of state.players || []) {
        const graveyard = Array.isArray((player as any)?.graveyard) ? (player as any).graveyard : [];
        for (const card of graveyard) {
          const typeLine = String((card as any)?.type_line || (card as any)?.typeLine || '').toLowerCase();
          for (const cardType of ['artifact', 'creature', 'enchantment', 'instant', 'land', 'planeswalker', 'sorcery', 'battle']) {
            if (new RegExp(`\\b${cardType}\\b`).test(typeLine)) seen.add(cardType);
          }
        }
      }
      return seen.size;
    }
  }

  return null;
}

/** Returns battlefield permanent IDs matched by count expressions used in "for each" antecedents. */
export function collectBattlefieldPermanentsForCountExpression(args: {
  state: GameState;
  raw: string;
  controlled: readonly BattlefieldPermanent[];
  hasExecutorClass: HasExecutorClass;
  normalizeOracleText: NormalizeOracleText;
}): readonly string[] {
  const { raw, controlled, hasExecutorClass, normalizeOracleText } = args;
  const normalized = normalizeOracleText(String(raw || ''));
  if (!normalized) return [];

  const plusOnePatterns = [
    /^x is the number of creatures you control with a \+1\/\+1 counter on (?:it|them)$/i,
    /^x is the number of creature you control with a \+1\/\+1 counter on it$/i,
    /^x is creature you control with a \+1\/\+1 counter on it$/i,
    /^x is the number of creatures you control with \+1\/\+1 counters on (?:it|them)$/i,
    /^creatures you control with a \+1\/\+1 counter on (?:it|them)$/i,
    /^creature you control with a \+1\/\+1 counter on (?:it|them)$/i,
    /^the number of creatures you control with a \+1\/\+1 counter on (?:it|them)$/i,
    /^the number of creature you control with a \+1\/\+1 counter on it$/i,
  ];
  if (!plusOnePatterns.some((pattern) => pattern.test(normalized))) return [];

  return controlled
    .filter((p: any) => {
      if (!hasExecutorClass(p, 'creature')) return false;
      const counters = (p as any)?.counters;
      if (!counters || typeof counters !== 'object') return false;
      const amount = Number((counters as Record<string, unknown>)['+1/+1']);
      return Number.isFinite(amount) && amount > 0;
    })
    .map((p: any) => String((p as any)?.id || '').trim())
    .filter(Boolean);
}
