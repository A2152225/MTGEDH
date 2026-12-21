/**
 * AM-34 commander-canary deal_damage steps whose text is not plain damage.
 *  - Swirling Sandstorm: "Threshold - ... deals 5 damage to each creature without flying if there are seven or
 *    more cards in your graveyard." The trailing condition stayed inside the target text.
 *  - Terminal Velocity: "That permanent gains haste, \"When this permanent leaves the battlefield, ...\", and
 *    \"At the beginning of your end step, sacrifice this permanent.\"" was parsed as deal_damage.
 * Public: tryApplyMisparsedDamageGrant, prepareDamageTargetWithTrailingCondition.
 * Leaf must not import oracleIRExecutorDamageStepHandlers.ts.
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

type DealDamageStep = Extract<OracleEffectStep, { kind: 'deal_damage' }>;

export type MisparsedDamageGrantResult = {
  readonly applied: true;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly excessDamageDealtThisWay: number;
};

const norm = (value: unknown): string =>
  String(value || '').replace(/\u2019/g, "'").replace(/[\u2014\u2013]/g, '-').replace(/\s+/g, ' ').trim();

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function graveyardSize(state: GameState, playerId: string): number {
  const player = (state.players || []).find((p: any) => String(p?.id || '').trim() === playerId) as any;
  return Array.isArray(player?.graveyard) ? player.graveyard.length : 0;
}

/**
 * "... to <selector> if there are N or more cards in your graveyard": evaluate the trailing condition.
 * Returns an applied no-op when it is false; when true, rewrites the target text in place (without the
 * condition) and returns null so normal damage resolution continues.
 */
export function prepareDamageTargetWithTrailingCondition(
  state: GameState,
  step: DealDamageStep,
  ctx: OracleIRExecutionContext,
): MisparsedDamageGrantResult | null {
  const target = step.target as { kind?: string; text?: string } | undefined;
  if (!target || target.kind !== 'raw') return null;
  const text = norm(target.text);
  const match = text.match(/^(.+?) if there are (\d+|one|two|three|four|five|six|seven|eight|nine|ten) or more cards in your graveyard$/i);
  if (!match) return null;
  const thresholdWord = match[2].toLowerCase();
  const threshold = /^\d+$/.test(thresholdWord) ? Number(thresholdWord) : NUMBER_WORDS[thresholdWord];
  if (!Number.isFinite(threshold)) return null;
  const controllerId = String(ctx.controllerId || 'p1').trim() || 'p1';
  if (graveyardSize(state, controllerId) < threshold) {
    return {
      applied: true,
      state,
      log: ['Condition not met (fewer than ' + threshold + ' cards in graveyard): ' + String(step.raw || '')],
      excessDamageDealtThisWay: 0,
    };
  }
  (step as { target: unknown }).target = { ...(target as object), text: match[1].trim() };
  return null;
}

/** "That permanent gains A, \"B,\" and \"C.\"" mis-parsed as deal_damage: grant the abilities instead. */
export function tryApplyMisparsedDamageGrant(
  state: GameState,
  step: DealDamageStep,
  ctx: OracleIRExecutionContext,
): MisparsedDamageGrantResult | null {
  const raw = norm(step.raw);
  const match = raw.match(/^(?:that|the) (permanent|creature|artifact) gains (.+)$/i);
  if (!match || !/"/.test(match[2])) return null;
  const body = match[2].replace(/\.$/, '');
  const abilities: string[] = [];
  const quoted = /"([^"]+)"/g;
  let qm: RegExpExecArray | null;
  while ((qm = quoted.exec(body)) !== null) {
    const text = qm[1].replace(/[,.]$/, '').trim();
    if (text) abilities.push(text);
  }
  const unquoted = body.replace(/"[^"]+"/g, ' ').replace(/\band\b/gi, ',').split(',').map((s) => s.trim()).filter(Boolean);
  const keywords = unquoted.filter((word) => /^[a-z][a-z -]*$/i.test(word) && word.split(' ').length <= 3);
  if (abilities.length === 0) return null;

  const controllerId = String(ctx.controllerId || 'p1').trim() || 'p1';
  const battlefield = (state.battlefield || []) as any[];
  const antecedentIds = [
    ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
    ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
  ].map((id) => String(id || '').trim()).filter(Boolean);
  let targets = battlefield.filter((perm) => antecedentIds.includes(String(perm?.id || '').trim()));
  if (targets.length === 0) {
    // The permanent this spell just put onto the battlefield from hand (enteredFromZone hand, this turn).
    const fromHand = battlefield.filter((perm) =>
      String(perm?.enteredFromZone || perm?.card?.enteredFromZone || '').trim() === 'hand' && perm?.enteredThisTurn === true);
    if (fromHand.length >= 1) targets = [fromHand[fromHand.length - 1]];
  }
  if (targets.length === 0) {
    const moved = [...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : [])]
      .map((card: any) => String(card?.id || '').trim()).filter(Boolean);
    targets = battlefield.filter((perm) =>
      moved.includes(String(perm?.id || '').trim()) || moved.includes(String(perm?.card?.id || '').trim()));
  }
  if (targets.length === 0) {
    return { applied: true, state, log: ['No permanent was put onto the battlefield to gain abilities: ' + raw], excessDamageDealtThisWay: 0 };
  }
  const targetIds = new Set(targets.map((perm) => String(perm?.id || '').trim()));
  const nextBattlefield = battlefield.map((perm) => {
    if (!targetIds.has(String(perm?.id || '').trim())) return perm;
    const granted = Array.isArray(perm?.grantedAbilities) ? [...perm.grantedAbilities] : [];
    for (const ability of [...keywords, ...abilities]) {
      if (!granted.some((entry: unknown) => norm(entry).toLowerCase() === ability.toLowerCase())) granted.push(ability);
    }
    const temporaryEffects = Array.isArray(perm?.temporaryEffects) ? [...perm.temporaryEffects] : [];
    temporaryEffects.push({
      id: String(perm?.id || '') + ':granted-abilities:' + (temporaryEffects.length + 1),
      description: raw,
      expiresAt: 'leaves_battlefield',
      sourceId: String(ctx.sourceId || '').trim() || undefined,
      sourceName: String(ctx.sourceName || '').trim() || undefined,
      grantedAbilities: [...keywords, ...abilities],
    });
    void controllerId;
    return { ...perm, grantedAbilities: granted, temporaryEffects };
  });
  return {
    applied: true,
    state: { ...(state as any), battlefield: nextBattlefield } as GameState,
    log: [targets.length + ' permanent(s) gain ' + [...keywords, ...abilities].join('; ')],
    excessDamageDealtThisWay: 0,
  };
}
