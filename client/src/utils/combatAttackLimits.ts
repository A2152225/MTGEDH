// client/src/utils/combatAttackLimits.ts
// AM-37: client mirror of the server's attacker caps, per-player attack bans and multi-attacker
// deterrents for the declare-attackers picker. Oracle-pattern driven; no card-name routing.
// Server origins:
//   staticEffectSpec-handlers/staticEffectSpecOracleParsingAttackYouTax.ts (ATTACK_YOU_CAP_RE, GLOBAL_ATTACK_CAP_RE, TAPPED/UNTAPPED prefixes)
//   staticEffectSpec-handlers/batch65LongTailStatics.ts (max attackers against source)
//   staticEffectSpecAttackYouTax.ts (collectAttackYouMaxAttackersForDefender / collectMaxAttackersAgainstPermanent / collectMaxAttackersEachCombat)
//   socket/combat-handlers/combatDeclareAttackersRequest.ts (cap counting: per player by targetPlayerId, per permanent by targetPermanentId)
//   socket/combat-handlers/combatDeclareAttackersSupport.ts (cantAttackPlayers) + rules-engine isThisCombatAttackRestrictionExpired
//   state/modules/triggers/intervening-if-eval-early-clauses.ts ("if N or more of those creatures are attacking you ...")

export interface AttackCap {
  max: number | null;
  sources: string[];
}

export interface AttackLimitDefender {
  id: string;
  name?: string;
  defendingPlayerId?: string;
  isPermanent?: boolean;
}

export interface AttackLimitContext {
  battlefield: readonly any[];
  defenders: readonly AttackLimitDefender[];
  players: readonly any[];
  attackingPlayerId: string;
  /** Game view (turnNumber / turn, combatPhasesThisTurn) for "this combat" expiry. */
  state?: any;
}

export type SelectedAttackers = ReadonlyMap<string, string | undefined>;

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, an: 1,
};
const UNTIL_EOT = /\b(?:this turn|this combat|until end of turn|until your next turn)\b/i;
const UNTAPPED_PREFIX = /^as long as this (?:creature|permanent) is untapped,?\s*/i;
const TAPPED_PREFIX = /^as long as (?:this (?:creature|permanent)|~|[a-z][a-z' ,.-]{0,40}?) is tapped,?\s*/i;
const ATTACKING_PREFIX = /^as long as this (?:creature|permanent) is attacking,?\s*/i;
const ATTACK_YOU_CAP_RE = /^no more than ([a-z]+|\d+) creatures? can attack you(?: each combat)?$/i;
const GLOBAL_ATTACK_CAP_RE = /^no more than ([a-z]+|\d+) creatures? can attack each combat$/i;
const AGAINST_SOURCE_RE = /no more than ([a-z]+|\d+) creatures? can attack (?:~|this (?:planeswalker|creature|permanent))(?: each combat)?/;
const GRANTED_PW_CAP_RE = /planeswalkers you control have "no more than ([a-z]+|\d+) creatures? can attack this planeswalker(?: each combat)?\.?"/i;
const DETERRENT_RE = /whenever (?:an opponent|one or more opponents) attacks? with (?:one or more )?creatures,[^.]*?\bif ([a-z]+|\d+) or more (?:of those creatures|creatures) are attacking you\b/i;

function readCount(raw: string): number | null {
  const s = String(raw || '').trim().toLowerCase();
  if (/^\d+$/.test(s)) return Number(s) || null;
  return NUMBER_WORDS[s] ?? null;
}

function nameOf(perm: any): string {
  return String(perm?.card?.name || perm?.name || 'an effect');
}

function oracleOf(perm: any): string {
  const parts = [perm?.card?.oracle_text || perm?.oracle_text || ''];
  if (Array.isArray(perm?.grantedAbilities)) parts.push(perm.grantedAbilities.map((a: unknown) => String(a || '')).join('\n'));
  return parts.join('\n').replace(/\u2019/g, "'");
}

function typeLineOf(perm: any): string {
  return String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
}

function splitSentences(text: string): string[] {
  return String(text || '')
    .replace(/\([^)]*\)/g, ' ')
    .split(/(?:\n+|[.!;]+)/)
    .map((sentence) => sentence.replace(/^[\s\u2014\u2013-]+/, '').trim())
    .filter((sentence) => sentence.length > 0);
}

function liveSources(battlefield: readonly any[] | undefined): any[] {
  return (Array.isArray(battlefield) ? battlefield : []).filter((p) => p && p.phasedOut !== true && p.faceDown !== true);
}

function keepLowest(acc: { max: number | null; sources: string[] }, cap: number, source: string): void {
  if (acc.max === null || cap < acc.max) {
    acc.max = cap;
    acc.sources.length = 0;
    acc.sources.push(source);
  } else if (cap === acc.max && !acc.sources.includes(source)) {
    acc.sources.push(source);
  }
}

type Gate = 'tapped' | 'untapped' | 'attacking' | null;

/** Strip ability-word and "as long as ..." prefixes the same way the server parser does. */
function stripPrefixes(raw: string): { sentence: string; gate: Gate; unsupported: boolean } {
  let sentence = raw.replace(/^[a-z][a-z'\u2019]*(?:\s+[a-z][a-z'\u2019]*)?\s*[\u2014\u2013-]\s+/i, '');
  let gate: Gate = null;
  if (UNTAPPED_PREFIX.test(sentence)) {
    sentence = sentence.replace(UNTAPPED_PREFIX, '').trim();
    gate = 'untapped';
  } else if (TAPPED_PREFIX.test(sentence)) {
    sentence = sentence.replace(TAPPED_PREFIX, '').trim();
    gate = 'tapped';
  } else if (ATTACKING_PREFIX.test(sentence)) {
    sentence = sentence.replace(ATTACKING_PREFIX, '').trim();
    gate = 'attacking';
  }
  return { sentence, gate, unsupported: /^as long as\b/i.test(sentence) };
}

function gateHolds(gate: Gate, perm: any): boolean {
  if (gate === 'tapped') return perm?.tapped === true;
  if (gate === 'untapped') return perm?.tapped !== true;
  if (gate === 'attacking') return Boolean(perm?.attacking);
  return true;
}

/** Lowest "no more than N creatures can attack you" cap for this defending player (null = none). */
export function collectMaxAttackersForDefender(battlefield: readonly any[] | undefined, defenderId: string): AttackCap {
  const controller = String(defenderId || '').trim();
  const acc: AttackCap = { max: null, sources: [] };
  if (!controller) return acc;
  for (const perm of liveSources(battlefield)) {
    if (String(perm.controller || '') !== controller) continue;
    for (const raw of splitSentences(oracleOf(perm))) {
      const { sentence, gate, unsupported } = stripPrefixes(raw);
      if (unsupported || !gateHolds(gate, perm)) continue;
      const m = sentence.match(ATTACK_YOU_CAP_RE);
      if (!m) continue;
      const cap = readCount(m[1]);
      if (cap) keepLowest(acc, cap, nameOf(perm));
    }
  }
  return acc;
}

/** Lowest global "no more than N creatures can attack each combat" cap (null = none). */
export function collectGlobalMaxAttackers(battlefield: readonly any[] | undefined): AttackCap {
  const acc: AttackCap = { max: null, sources: [] };
  for (const perm of liveSources(battlefield)) {
    for (const raw of splitSentences(oracleOf(perm))) {
      if (UNTIL_EOT.test(raw)) continue;
      const { sentence, gate, unsupported } = stripPrefixes(raw);
      if (unsupported || gate || !gateHolds(gate, perm)) continue;
      const m = sentence.match(GLOBAL_ATTACK_CAP_RE);
      if (!m) continue;
      const cap = readCount(m[1]);
      if (cap) keepLowest(acc, cap, nameOf(perm));
    }
  }
  return acc;
}

/** Lowest "no more than N creatures can attack <this permanent>" cap, including granted planeswalker caps. */
export function collectMaxAttackersAgainstPermanent(battlefield: readonly any[] | undefined, permanentId: string): AttackCap {
  const acc: AttackCap = { max: null, sources: [] };
  const targetId = String(permanentId || '').trim();
  const all = liveSources(battlefield);
  const target = all.find((p) => String(p.id || '') === targetId);
  if (!target) return acc;
  const name = nameOf(target).toLowerCase();
  let normalized = oracleOf(target).toLowerCase();
  if (name) normalized = normalized.split(name).join('~');
  const short = name.split(',')[0].trim();
  if (short && short !== name && short.length >= 3) normalized = normalized.split(short).join('~');
  const m = normalized.match(AGAINST_SOURCE_RE);
  const own = m ? readCount(m[1]) : null;
  if (own) keepLowest(acc, own, nameOf(target));
  if (/\bplaneswalker\b/.test(typeLineOf(target))) {
    for (const perm of all) {
      if (String(perm.controller || '') !== String(target.controller || '')) continue;
      const g = oracleOf(perm).toLowerCase().match(GRANTED_PW_CAP_RE);
      const cap = g ? readCount(g[1]) : null;
      if (cap) keepLowest(acc, cap, nameOf(perm));
    }
  }
  return acc;
}

/** Mirror of rules-engine isThisCombatAttackRestrictionExpired. */
function thisCombatEntryExpired(entry: any, state: any, attackerControllerId: unknown): boolean {
  if (!entry || typeof entry !== 'object' || entry.until !== 'this_combat' || !state) return false;
  const turn = Number(state?.turnNumber ?? state?.turn ?? 0) || 0;
  if (Number(entry.turnNumber ?? 0) !== turn) return true;
  const controller = String(attackerControllerId || '').trim();
  if (entry.combatPhase !== undefined && controller) {
    const current = Number(state?.combatPhasesThisTurn?.[controller]);
    if (Number.isFinite(current) && current !== Number(entry.combatPhase)) return true;
  }
  return false;
}

export function buildAttackLimitContext(input: {
  battlefield?: readonly any[];
  defenders?: readonly any[];
  players?: readonly any[];
  attackingPlayerId?: string;
  state?: any;
}): AttackLimitContext {
  return {
    battlefield: Array.isArray(input.battlefield) ? input.battlefield : [],
    defenders: Array.isArray(input.defenders) ? input.defenders : [],
    players: Array.isArray(input.players) ? input.players : [],
    attackingPlayerId: String(input.attackingPlayerId || ''),
    state: input.state,
  };
}

function playerName(ctx: AttackLimitContext, id: string): string {
  const p = ctx.players.find((x: any) => String(x?.id) === String(id));
  return String(p?.name || id);
}

/** Defending player behind a target id (player id, or the controller/protector of a planeswalker/battle). */
export function defendingPlayerForTarget(ctx: AttackLimitContext, targetId: string): string {
  const id = String(targetId || '').trim();
  if (!id) return '';
  if (ctx.players.some((p: any) => String(p?.id) === id)) return id;
  const d = ctx.defenders.find((x) => String(x.id) === id);
  if (d?.defendingPlayerId) return String(d.defendingPlayerId);
  const perm = ctx.battlefield.find((p: any) => String(p?.id) === id);
  if (!perm) return id;
  const isBattle = /\bbattle\b/.test(typeLineOf(perm));
  return String((isBattle ? perm.protector || perm.protectorId || perm.chosenOpponentId || perm.chosenPlayer : null) || perm.controller || id);
}

export function isPermanentTarget(ctx: AttackLimitContext, targetId: string): boolean {
  const id = String(targetId || '').trim();
  if (!id || ctx.players.some((p: any) => String(p?.id) === id)) return false;
  const d = ctx.defenders.find((x) => String(x.id) === id);
  if (d?.isPermanent) return true;
  return ctx.battlefield.some((p: any) => String(p?.id) === id);
}

function targetLabel(ctx: AttackLimitContext, targetId: string): string {
  const d = ctx.defenders.find((x) => String(x.id) === String(targetId));
  if (d?.name) return String(d.name);
  return playerName(ctx, defendingPlayerForTarget(ctx, targetId));
}

function findCreature(ctx: AttackLimitContext, creatureId: string): any {
  return ctx.battlefield.find((p: any) => String(p?.id) === String(creatureId));
}

/** Reason this creature can't attack that defending player (or their planeswalkers) right now, else null. */
export function getCantAttackPlayerReason(creature: any, defendingPlayerId: string, state?: any): string | null {
  const defender = String(defendingPlayerId || '').trim();
  if (!creature || !defender) return null;
  const entry = creature?.cantAttackPlayers?.[defender];
  if (!entry) return null;
  if (thisCombatEntryExpired(entry, state, creature?.controller)) return null;
  const scope = entry && typeof entry === 'object' && entry.until === 'this_combat' ? ' this combat' : ' right now';
  return String(creature?.card?.name || 'This creature') + " can't attack that player" + scope + '.';
}

export function cantAttackTargetReason(ctx: AttackLimitContext, creatureId: string, targetId: string): string | null {
  const creature = findCreature(ctx, creatureId);
  if (!creature) return null;
  return getCantAttackPlayerReason(creature, defendingPlayerForTarget(ctx, targetId), ctx.state);
}

interface Counts {
  total: number;
  byPlayer: Map<string, number>;
  byPermanent: Map<string, number>;
  towardDefender: Map<string, number>;
}

function countSelections(ctx: AttackLimitContext, selected: SelectedAttackers, ignoreCreatureId?: string): Counts {
  const counts: Counts = { total: 0, byPlayer: new Map(), byPermanent: new Map(), towardDefender: new Map() };
  for (const [creatureId, target] of selected) {
    if (ignoreCreatureId && String(creatureId) === String(ignoreCreatureId)) continue;
    counts.total += 1;
    const t = String(target || '').trim();
    if (!t) continue;
    const defender = defendingPlayerForTarget(ctx, t);
    counts.towardDefender.set(defender, (counts.towardDefender.get(defender) || 0) + 1);
    if (isPermanentTarget(ctx, t)) counts.byPermanent.set(t, (counts.byPermanent.get(t) || 0) + 1);
    else counts.byPlayer.set(t, (counts.byPlayer.get(t) || 0) + 1);
  }
  return counts;
}

const plural = (n: number) => (n === 1 ? 'attacker' : 'attackers');

/** Why assigning creatureId to targetId would be illegal (null = allowed). Retargeting/deselecting stay allowed. */
export function attackAssignmentBlockReason(
  ctx: AttackLimitContext,
  selected: SelectedAttackers,
  creatureId: string,
  targetId: string,
): string | null {
  const banned = cantAttackTargetReason(ctx, creatureId, targetId);
  if (banned) return banned;
  const already = selected.has(creatureId);
  const others = countSelections(ctx, selected, creatureId);
  const global = collectGlobalMaxAttackers(ctx.battlefield);
  if (global.max !== null && others.total + 1 > global.max) {
    return 'Max ' + global.max + ' ' + plural(global.max) + ' (' + global.sources.join(', ') + ')';
  }
  void already;
  if (isPermanentTarget(ctx, targetId)) {
    const cap = collectMaxAttackersAgainstPermanent(ctx.battlefield, targetId);
    if (cap.max !== null && (others.byPermanent.get(String(targetId)) || 0) + 1 > cap.max) {
      return 'Max ' + cap.max + ' ' + plural(cap.max) + ' vs ' + targetLabel(ctx, targetId) + ' (' + cap.sources.join(', ') + ')';
    }
  } else {
    const cap = collectMaxAttackersForDefender(ctx.battlefield, targetId);
    if (cap.max !== null && (others.byPlayer.get(String(targetId)) || 0) + 1 > cap.max) {
      return 'Max ' + cap.max + ' ' + plural(cap.max) + ' vs ' + targetLabel(ctx, targetId) + ' (' + cap.sources.join(', ') + ')';
    }
  }
  return null;
}

/** First preferred target the creature may legally be assigned to, else undefined. */
export function pickDefaultAttackTarget(
  ctx: AttackLimitContext,
  selected: SelectedAttackers,
  creatureId: string,
  preferred: readonly (string | undefined)[],
): string | undefined {
  const order = [...preferred, ...ctx.defenders.map((d) => String(d.id))].map((x) => String(x || '').trim()).filter(Boolean);
  const seen = new Set<string>();
  for (const target of order) {
    if (seen.has(target)) continue;
    seen.add(target);
    if (!attackAssignmentBlockReason(ctx, selected, creatureId, target)) return target;
  }
  return undefined;
}

/** Add as many of creatureIds as the caps/bans allow to targetId. */
export function addAttackersWithinLimits(
  ctx: AttackLimitContext,
  selected: SelectedAttackers,
  creatureIds: readonly string[],
  targetId: string,
): Map<string, string | undefined> {
  const next = new Map(selected);
  for (const id of creatureIds) {
    if (next.has(id)) continue;
    if (attackAssignmentBlockReason(ctx, next, id, targetId)) continue;
    next.set(id, targetId);
  }
  return next;
}

export interface DeterrentWarning {
  sourceName: string;
  threshold: number;
  defenderId: string;
  count: number;
  active: boolean;
  label: string;
}

/** "Whenever an opponent attacks with creatures, if N or more of those creatures are attacking you ..." sources. */
export function collectMultiAttackerDeterrents(battlefield: readonly any[] | undefined, defenderId: string): Array<{ sourceName: string; threshold: number; defenderId: string }> {
  const out: Array<{ sourceName: string; threshold: number; defenderId: string }> = [];
  for (const perm of liveSources(battlefield)) {
    if (String(perm.controller || '') !== String(defenderId)) continue;
    const m = oracleOf(perm).match(DETERRENT_RE);
    const n = m ? readCount(m[1]) : null;
    if (n) out.push({ sourceName: nameOf(perm), threshold: n, defenderId: String(defenderId) });
  }
  return out;
}

export interface CapStatusLine {
  kind: 'global' | 'defender' | 'permanent';
  targetId?: string;
  max: number;
  count: number;
  reached: boolean;
  exceeded: boolean;
  label: string;
}

export interface AttackSelectionEvaluation {
  statusLines: CapStatusLine[];
  violations: string[];
  deterrents: DeterrentWarning[];
}

export function evaluateAttackSelection(ctx: AttackLimitContext, selected: SelectedAttackers): AttackSelectionEvaluation {
  const counts = countSelections(ctx, selected);
  const statusLines: CapStatusLine[] = [];
  const violations: string[] = [];
  const line = (kind: CapStatusLine['kind'], head: string, max: number, count: number, targetId?: string) => {
    statusLines.push({ kind, targetId, max, count, reached: count >= max, exceeded: count > max, label: head + ': ' + count + '/' + max });
  };

  const global = collectGlobalMaxAttackers(ctx.battlefield);
  if (global.max !== null) {
    line('global', 'Max ' + global.max + ' ' + plural(global.max) + ' (' + global.sources.join(', ') + ')', global.max, counts.total);
    if (counts.total > global.max) violations.push('No more than ' + global.max + ' creature' + (global.max === 1 ? '' : 's') + ' can attack this combat (' + global.sources.join(', ') + ').');
  }

  const defenderPlayers = new Set<string>();
  for (const d of ctx.defenders) defenderPlayers.add(defendingPlayerForTarget(ctx, String(d.id)));
  for (const defender of defenderPlayers) {
    const cap = collectMaxAttackersForDefender(ctx.battlefield, defender);
    if (cap.max === null) continue;
    const count = counts.byPlayer.get(defender) || 0;
    line('defender', 'Max ' + cap.max + ' ' + plural(cap.max) + ' vs ' + playerName(ctx, defender) + ' (' + cap.sources.join(', ') + ')', cap.max, count, defender);
    if (count > cap.max) violations.push('No more than ' + cap.max + ' creature' + (cap.max === 1 ? '' : 's') + ' can attack ' + playerName(ctx, defender) + ' this combat (' + cap.sources.join(', ') + ').');
  }

  for (const d of ctx.defenders) {
    const id = String(d.id);
    if (!isPermanentTarget(ctx, id)) continue;
    const cap = collectMaxAttackersAgainstPermanent(ctx.battlefield, id);
    if (cap.max === null) continue;
    const count = counts.byPermanent.get(id) || 0;
    const perm = ctx.battlefield.find((p: any) => String(p?.id) === id);
    line('permanent', 'Max ' + cap.max + ' ' + plural(cap.max) + ' vs ' + targetLabel(ctx, id) + (cap.sources.length === 1 && cap.sources[0] === nameOf(perm) ? '' : ' (' + cap.sources.join(', ') + ')'), cap.max, count, id);
    if (count > cap.max) {
      violations.push('No more than ' + cap.max + ' creature' + (cap.max === 1 ? '' : 's') + ' can attack ' + (perm ? nameOf(perm) : 'that permanent') + ' this combat (' + cap.sources.join(', ') + ').');
    }
  }

  for (const [creatureId, target] of selected) {
    const t = String(target || '').trim();
    if (!t) continue;
    const banned = cantAttackTargetReason(ctx, String(creatureId), t);
    if (banned) violations.push(banned.replace('that player', targetLabel(ctx, t)));
  }

  const deterrents: DeterrentWarning[] = [];
  for (const defender of defenderPlayers) {
    const count = counts.towardDefender.get(defender) || 0;
    for (const det of collectMultiAttackerDeterrents(ctx.battlefield, defender)) {
      deterrents.push({
        ...det,
        count,
        active: count >= det.threshold,
        label: det.threshold + '+ attackers triggers ' + det.sourceName,
      });
    }
  }
  return { statusLines, violations, deterrents };
}
