import type { OracleEffectStep } from './oracleIR';
import {
  parseFilteredBattlefieldDescriptor,
  permanentMatchesFilteredBattlefieldDescriptor,
  type ParsedFilteredBattlefieldSelector,
} from './oracleIRFilteredBattlefieldDescriptors';

export function resolveFilteredCreatureIds(
  state: any,
  battlefield: readonly any[],
  text: string,
  ctx: { readonly controllerId: unknown; readonly sourceId?: string },
): string[] | null {
  const parsed = parseFilteredBattlefieldDescriptor(text);
  if (!parsed || /\btarget\b/i.test(text)) return null;
  const controller = String(ctx.controllerId || '').trim();
  const source = String(ctx.sourceId || '').trim();
  return battlefield.filter((perm: any) => {
    const owner = String(perm?.controller || '').trim();
    if (parsed.controllerFilter === 'you' && (!owner || owner !== controller)) return false;
    if (parsed.controllerFilter === 'opponents' && (!owner || owner === controller)) return false;
    if (parsed.excludeSourceId && source && String(perm?.id || '').trim() === source) return false;
    return permanentMatchesFilteredBattlefieldDescriptor(perm, parsed.filtered, state?.battlefield, state);
  }).map((perm: any) => String(perm?.id || '').trim()).filter(Boolean);
}

function isCreatureGroup(parsed: ParsedFilteredBattlefieldSelector): boolean {
  return parsed.filtered.alternatives.every((alt) =>
    alt.some((term) => term === 'creature' || term.startsWith('creaturetype:'))
  );
}

/** Reuse the existing P/T clause parser for an otherwise unrecognized group of creatures. */
export function parseFilteredGroupModifyPt<P extends {
  clause: string;
  rawClause: string;
}>(params: P, parse: (params: P) => OracleEffectStep | null): OracleEffectStep | null {
  const clause = String(params.clause || '').trim().replace(/^[\u2022•]\s*/, '');
  const match = clause.match(/^(then\s+)?(.+?)\s+((?:each\s+)?gets?\s+[+-]?(?:\d+|x)\s*\/\s*[+-]?(?:\d+|x)\s+.+)$/i);
  if (!match) return null;
  const subject = match[2].trim();
  if (/\btarget\b/i.test(subject) || /^(?:when|whenever|at the beginning|if)\b/i.test(subject)) return null;
  const parsed = parseFilteredBattlefieldDescriptor(subject);
  if (!parsed || !isCreatureGroup(parsed)) return null;
  const normalized = parse({ ...params, clause: (match[1] || '') + 'all creatures ' + match[3] });
  if (!normalized) return null;
  const target = { kind: 'raw', text: subject.replace(/\u2019/g, "'").toLowerCase().replace(/\s+/g, ' ') };
  if (normalized.kind === 'modify_pt') {
    return { ...normalized, target, raw: params.rawClause } as unknown as OracleEffectStep;
  }
  return null;
}
