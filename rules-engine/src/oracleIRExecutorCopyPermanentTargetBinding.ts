/**
 * rules-engine/src/oracleIRExecutorCopyPermanentTargetBinding.ts
 *
 * copy_permanent helpers for "becomes a copy of target <object>":
 * - resolveCopyPermanentTargetBinding: the copy source is the ability's own target (a card in a graveyard
 *   or exile, or a permanent), read from the bound chosen ids. With two targets ("Target artifact or creature
 *   becomes a copy of another target artifact or creature", "target legendary creature you control becomes a
 *   copy of target creature card in exile") the first bound id is the permanent that changes and the second
 *   is the copied object.
 * - readCopyPermanentExceptions: generic "except ..." clauses (it has <keywords> and this ability, it's N/N,
 *   its name is X, it's legendary / a <type> in addition to its other types).
 *
 * Public entry symbols: resolveCopyPermanentTargetBinding, readCopyPermanentExceptions, CopyPermanentExceptions.
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

type CopyStep = Extract<OracleEffectStep, { kind: 'copy_permanent' }>;

const stripDuration = (text: string): string =>
  String(text || '')
    .trim()
    .toLowerCase()
    .replace(/^until (?:end of turn|your next turn),\s*/i, '')
    .trim();

function boundIds(ctx: OracleIRExecutionContext): string[] {
  const sc: any = ctx?.selectorContext || {};
  const ids = [
    ...(Array.isArray(sc.chosenObjectIds) ? sc.chosenObjectIds : []),
    sc.targetPermanentId,
    sc.targetCreatureId,
    (ctx as any)?.targetPermanentId,
    (ctx as any)?.targetCreatureId,
  ].map((id: any) => String(id || '').trim()).filter(Boolean);
  return Array.from(new Set(ids));
}

function findObjectById(state: GameState, id: string): any | null {
  const perm = ((state.battlefield || []) as any[]).find((p) => String(p?.id || '').trim() === id);
  if (perm) return perm;
  for (const player of (state.players || []) as any[]) {
    for (const zone of ['graveyard', 'exile', 'hand'] as const) {
      const card = (Array.isArray(player?.[zone]) ? player[zone] : []).find((c: any) => String(c?.id || '').trim() === id);
      if (card) return card;
    }
  }
  const zones: any = (state as any).zones || {};
  for (const pid of Object.keys(zones)) {
    for (const zone of ['graveyard', 'exile', 'hand'] as const) {
      const card = (Array.isArray(zones[pid]?.[zone]) ? zones[pid][zone] : []).find((c: any) => String(c?.id || '').trim() === id);
      if (card) return card;
    }
  }
  return null;
}

/** Bind "becomes a copy of [another] target X" to the ability's chosen target ids. */
export function resolveCopyPermanentTargetBinding(
  step: CopyStep,
  state: GameState,
  ctx: OracleIRExecutionContext,
): { targetId?: string; sourceObject: any } | null {
  if ((step.source as any)?.kind !== 'raw') return null;
  const sourceText = stripDuration(String((step.source as any)?.text || ''));
  if (!/^(?:another )?target\b/.test(sourceText)) return null;
  const ids = boundIds(ctx);
  const targetText = stripDuration(String((step.target as any)?.text || ''));
  if (/^target\b/.test(targetText)) {
    if (ids.length !== 2) return null;
    const sourceObject = findObjectById(state, ids[1]);
    return sourceObject ? { targetId: ids[0], sourceObject } : null;
  }
  const selfId = String(ctx?.sourceId || '').trim();
  const explicit = [
    String(ctx?.selectorContext?.targetCreatureId || '').trim(),
    String(ctx?.selectorContext?.targetPermanentId || '').trim(),
    String((ctx as { targetCreatureId?: string }).targetCreatureId || '').trim(),
    String((ctx as { targetPermanentId?: string }).targetPermanentId || '').trim(),
  ].filter((id) => id && id !== selfId);
  for (const id of explicit) {
    const sourceObject = findObjectById(state, id);
    if (sourceObject) return { sourceObject };
  }
  const candidates = ids.filter((id) => id !== selfId);
  const battlefieldCandidates = candidates.filter((id) =>
    ((state.battlefield || []) as Array<{ id?: string }>).some((perm) => String(perm?.id || '').trim() === id),
  );
  const unique = battlefieldCandidates.length === 1 ? battlefieldCandidates : candidates;
  if (unique.length !== 1) return null;
  const sourceObject = findObjectById(state, unique[0]);
  return sourceObject ? { sourceObject } : null;
}

export interface CopyPermanentExceptions {
  /** Text of "this ability" (the copying ability line of the permanent before it changed). */
  readonly abilityText?: string;
  readonly keywords: readonly string[];
  readonly power?: number;
  readonly toughness?: number;
  readonly name?: string;
  readonly addSupertypes: readonly string[];
  readonly addTypes: readonly string[];
}

/** Parse generic "except ..." clauses of a copy effect; returns null for the plain "it has this ability". */
export function readCopyPermanentExceptions(retainText: string, permanent: any, stepRaw: string): CopyPermanentExceptions | null {
  const raw = String(retainText || '').trim();
  if (!raw || /^it has this ability$/i.test(raw)) return null;
  const lower = raw.toLowerCase();
  let abilityText: string | undefined;
  if (/\b(?:has|have) this ability\b/.test(lower)) {
    const oracle = String(permanent?.card?.oracle_text || permanent?.oracle_text || '');
    const line = oracle.split(/\n+/).find((l) => /becomes? a copy of/i.test(l));
    abilityText = String(line || stepRaw || '').trim() || undefined;
  }
  const kw = lower.match(/\bit has ([a-z ,]+?) and this ability\b/);
  const keywords = kw
    ? kw[1].split(/,|\band\b/).map((k) => k.trim()).filter((k) => /^[a-z ]+$/.test(k) && k.length > 0)
    : [];
  const pt = lower.match(/\bit(?:'s| is) (\d+)\/(\d+)\b/);
  // The name clause ends at a comma, at " and it ..." (Sarkhan, Soul Aflame), or at the end.
  const nameMatch = raw.match(/\bits name is (.+?)(?=,|\s+and\s+it(?:'s|\u2019s| is)\b|$)/i);
  const name = nameMatch && !/^this (?:permanent|creature)$/i.test(nameMatch[1].trim()) ? nameMatch[1].trim() : undefined;
  const addSupertypes = /\bit's legendary in addition to its other types\b/.test(lower) ? ['Legendary'] : [];
  const typeMatch = raw.match(/\bit's an? ((?:[A-Z][a-z]+ )*[a-z]+) in addition to its other types\b/);
  const addTypes = typeMatch && !/^legendary$/i.test(typeMatch[1]) ? typeMatch[1].split(/\s+/) : [];
  return {
    ...(abilityText ? { abilityText } : {}),
    keywords,
    ...(pt ? { power: Number(pt[1]), toughness: Number(pt[2]) } : {}),
    ...(name ? { name } : {}),
    addSupertypes,
    addTypes,
  };
}

/** Apply supertypes/types from the exceptions to a copied type line. */
export function applyCopyTypeExceptions(typeLine: string, ex: CopyPermanentExceptions | null): string {
  if (!ex || (ex.addSupertypes.length === 0 && ex.addTypes.length === 0)) return typeLine;
  const [left, right] = String(typeLine || '').split(/\s+\u2014\s+|\s+-\s+/);
  const words = String(left || '').split(/\s+/).filter(Boolean);
  const lowerWords = words.map((w) => w.toLowerCase());
  const supers = ex.addSupertypes.filter((s) => !lowerWords.includes(s.toLowerCase()));
  const types = ex.addTypes.map((t) => t.charAt(0).toUpperCase() + t.slice(1)).filter((t) => !lowerWords.includes(t.toLowerCase()));
  const head = [...supers, ...words, ...types].join(' ');
  return right ? head + ' \u2014 ' + right : head;
}
