/**
 * Outcome sweep driver: runs one card through cast / play, ETB, activated abilities and death on a
 * fresh table, then classifies every phase as ok, noop, throw, stuck or skipped.
 *
 *   ok      state changed (or a resolution-time prompt appeared)
 *   noop    the action completed with no observable change
 *   throw   exception, error log, or the action was rejected with a socket error
 *   stuck   a prompt or the stack could not be resolved (or the card timed out)
 *   skipped the minimal board cannot exercise it (reason recorded)
 */
import { extractActivatedAbilitiesFromText } from '../../src/socket/interaction-handlers/interactionActivateBattlefieldAbilityHelpers.js';
import { getOracleIrGapTelemetrySnapshot, resetOracleIrGapTelemetry } from '../../src/state/modules/oracleIrGapTelemetry.js';
import { ResolutionQueueManager } from '../../src/state/resolution/index.js';
import { detectActivationTimingRestriction } from '../../src/state/modules/activation-timing.js';
import {
  applySourceSituationCounters, primaryFace, refillManaPool, seedSituationStack, sourcePermanent, SWEEP_P1, SWEEP_P2,
  SWEEP_SOURCE_CARD_ID, type SweepCard,
} from './sweepBoard.js';
import { applyDyingCounters } from './sweepBoardDyingCounterSeeds.js';
import { seedPatternBoardForText } from './sweepPatternBoardSeeds.js';
import { seedCountedManaBoard } from './sweepCountedManaBoardSeeds.js';
import { closeSweepTable, openSweepTable, type SweepTable } from './sweepHarness.js';
import {
  apply, calibratedNoise, changeVerdict, errorText, failureVerdict, meaningfulWeak, phase, runAction,
  type SweepCardOutcome, type SweepClass, type SweepPhaseKind, type SweepPhaseOutcome,
} from './sweepPhaseCore.js';
import {
  diesTriggerLine, errorFamily, etbTriggerLine, isConditionalText, needsStackTarget, normalizeSelfName,
  oracleFamily, unsupportedCardReason, untestedTriggerKinds, zoneOnlyAbility,
} from './sweepFamilies.js';
import { activationXValue, zoneAbilityPhases } from './sweepZoneAbilities.js';
import { planeswalkerLoyaltyAbilityId, topUpLoyaltyForMinusAbility } from './sweepLoyaltyTopUp.js';
import { seedFilteredMassRemoval, seedFriendlyAttachTarget } from './sweepFilteredBoardSeeds.js';
import { prepareUntapActivation, seedUntapBoardForText } from './sweepUntapBoardSeeds.js';
import { kickedSelfEntryChanges, kickerCastOption } from './sweepKickerCastOption.js';
import { seedRequirementBoardForText } from './sweepRequirementSeeds.js';
import { seedHistoryAndCounters } from './sweepHistoryCounterSeeds.js';
import { seedAm109ForText } from './sweepAm109ConditionSeeds.js';
import { seedAm109bForText } from './sweepAm109bSeeds.js';
import { castOnlyTiming, seedAm111ForText, seedCastOnlyAttackers } from './sweepAm111SetupSeeds.js';
import { seedAm115ForText } from './sweepAm115SetupSeeds.js';
import { clearArtifactManaValueSeed, restoreSourceForRoomAbility, seedArtifactManaValue, seedForEachCounterStack, seedConditionForText, seedMassRemovalForText, seedRoomForText, withSpellArtifactManaValueSeed } from './sweepConditionalBoardSeeds.js';

export type { SweepCardOutcome, SweepClass, SweepPhaseKind, SweepPhaseOutcome } from './sweepPhaseCore.js';

const CLASS_RANK: Record<SweepClass, number> = { throw: 4, stuck: 3, noop: 2, ok: 1, skipped: 0 };
const MAX_ABILITIES = 6;

function findSource(table: SweepTable): any {
  const battlefield: any[] = table.game.state?.battlefield || [];
  return battlefield.find((perm) => String(perm?.card?.id ?? '') === SWEEP_SOURCE_CARD_ID);
}

function sourceStillInHand(table: SweepTable): boolean {
  return (table.game.state?.zones?.[SWEEP_P1]?.hand || []).some((card: any) => String(card?.id) === SWEEP_SOURCE_CARD_ID);
}

/**
 * The seat that activates the source's abilities: its current controller (Pendant of Prosperity and other
 * "enters under the control of an opponent" permanents belong to p2 by now), falling back to p1.
 */
export function sweepActivatingPlayer(table: Pick<SweepTable, 'handlers'>, perm: any): string {
  const controller = String(perm?.controller ?? '').trim();
  return controller && table.handlers[controller] ? controller : SWEEP_P1;
}

/** Clears leftovers between phases so a stuck cast cannot poison later phases. */
function resetBetweenPhases(table: SweepTable): void {
  try { ResolutionQueueManager.removeQueue(table.gameId); } catch { /* reset */ }
  table.game.state.stack = [];
  table.game.state.priority = SWEEP_P1;
  refillManaPool(table.game.state, SWEEP_P1);
}

function readyPermanent(table: SweepTable, perm: any): void {
  perm.tapped = false;
  perm.summoningSickness = false;
  perm.enteredThisTurn = false;
  for (const key of Object.keys(perm)) if (/^loyaltyActivat/i.test(key)) delete perm[key];
  for (const key of Object.keys(table.game.state)) if (/^loyaltyActivat/i.test(key)) delete table.game.state[key];
  refillManaPool(table.game.state, SWEEP_P1);
}

/** The client sends a face index for cards whose face is chosen at cast time (MDFC, split, adventure, omen). */
function castFaceIndex(card: SweepCard): { faceIndex?: number } {
  const faced = Array.isArray(card.card_faces) && card.card_faces.length > 1;
  return faced && ['modal_dfc', 'split', 'adventure', 'omen', 'prepare'].includes(String(card.layout || '')) ? { faceIndex: 0 } : {};
}

/**
 * Kicker cards are cast through castSpellFromHand, the client path that honours alternateCostId 'kicker',
 * timesKicked and xValue. A kicked spell whose own mana cost contains {X} uses requestCastSpell, which asks the
 * caster to choose X just as it does for unkicked spells.
 */
function castSpellForSweep(table: SweepTable, card: SweepCard, text: string, gameId: string): unknown {
  const kicker = kickerCastOption(text);
  const payload = { gameId, cardId: SWEEP_SOURCE_CARD_ID, ...castFaceIndex(card), ...kicker };
  const manaCost = String(table.game.state?.zones?.[SWEEP_P1]?.hand?.find((c: any) => String(c?.id) === SWEEP_SOURCE_CARD_ID)?.mana_cost
    ?? primaryFace(card).mana_cost ?? '');
  const askForX = kicker.xValue === undefined && /\{X\}/i.test(manaCost);
  return Object.keys(kicker).length > 0 && !askForX
    ? table.handlers[SWEEP_P1].castSpellFromHand(payload)
    : table.handlers[SWEEP_P1].requestCastSpell(payload);
}

/** Abilities written inside quotes are granted to other objects (tokens, equipped creature), not the source's own. */
function isQuotedGrant(oracle: string, ability: { cost: string; fullText: string }): boolean {
  const unquoted = oracle.replace(/"[^"]*"/g, ' ');
  const cost = String(ability.cost || '').toLowerCase().trim();
  return Boolean(cost) && oracle.includes(cost) && !unquoted.includes(cost);
}

/** The swept card is cast "in response" to the seeded stack: its hand copy gets the Flash keyword line. */
function grantSeededFlash(table: SweepTable): void {
  const hand: any[] = table.game.state?.zones?.[SWEEP_P1]?.hand || [];
  const card = hand.find((entry) => String(entry?.id) === SWEEP_SOURCE_CARD_ID);
  if (card && !/\bflash\b/i.test(String(card.oracle_text || ''))) card.oracle_text = 'Flash\n' + String(card.oracle_text || '');
}

async function castOrPlayPhases(table: SweepTable, card: SweepCard, faceType: string, text: string, out: SweepPhaseOutcome[]): Promise<void> {
  const isLand = /\bLand\b/.test(faceType);
  const isPermanent = /\b(?:Creature|Artifact|Enchantment|Planeswalker|Land|Battle)\b/.test(faceType);
  const name = String(card.name || '');
  // A spell's own text, or a permanent's enter trigger, that targets a spell or ability needs those on the stack first.
  const etbLine = isPermanent ? etbTriggerLine(text, name) : undefined;
  const stackText = isPermanent ? etbLine || '' : text;
  const seeded = needsStackTarget(stackText) ? seedSituationStack(table.game.state, stackText) : seedForEachCounterStack(table, stackText);
  // A sorcery-speed permanent cannot be cast over a non-empty stack (requestCastSpell ignores a client timing flag);
  // the seeded stack stands in for "in response", so its hand copy is given flash (recorded as timing_bypass).
  const timingBypass = seeded.length > 0 && !/\bInstant\b/.test(faceType) && !/\bflash\b/i.test(text);
  const roomSeeded = seedRoomForText(table, stackText, SWEEP_P1);
  const massSeeded = seedMassRemovalForText(table, stackText, SWEEP_P2);
  const conditionSeeded = seedConditionForText(table, stackText, SWEEP_P1);
  const patternSeeded = seedPatternBoardForText(table, stackText, SWEEP_P1);
  const filteredSeeded = [...seedFilteredMassRemoval(table, stackText, SWEEP_P1), ...seedCountedManaBoard(table, stackText, SWEEP_P1)];
  const attachSeeded = seedFriendlyAttachTarget(table, stackText, SWEEP_P1);
  const untapSeeded = seedUntapBoardForText(table.game.state, isPermanent ? text : stackText, SWEEP_P1);
  const requirementSeeded = seedRequirementBoardForText(table, isPermanent ? text : stackText, SWEEP_P1);
  const historyText = isPermanent
    ? [stackText, ...text.split('\n').filter((line) => !line.includes(':') && /\b(?:enters? with|cast this spell|as this .{0,30} enters)\b/i.test(line))].join('\n')
    : stackText;
  const historySeeded = seedHistoryAndCounters(table, historyText, SWEEP_P1);
  const am109Seeded = [...seedAm109ForText(table, isPermanent ? text : stackText, SWEEP_P1), ...seedAm109bForText(table, isPermanent ? text : stackText, SWEEP_P1), ...seedAm111ForText(table, isPermanent ? text : stackText, SWEEP_P1), ...seedAm115ForText(table, isPermanent ? text : stackText, SWEEP_P1), ...seedCastOnlyAttackers(table, text, SWEEP_P1)];
  if (timingBypass) grantSeededFlash(table);
  const gameId = table.gameId;
  const castTiming = isPermanent ? null : castOnlyTiming(text);
  const savedCastTiming = { phase: table.game.state.phase, step: table.game.state.step, turnPlayer: table.game.state.turnPlayer };
  if (castTiming) {
    table.game.state.phase = castTiming.phase;
    table.game.state.step = castTiming.step;
    if (castTiming.opponentTurn) table.game.state.turnPlayer = SWEEP_P2;
  }
  let castRun;
  try {
    castRun = await withSpellArtifactManaValueSeed(table, text, SWEEP_P1, isLand, () => isLand
    ? runAction(table, () => table.handlers[SWEEP_P1].playLand({ gameId, cardId: SWEEP_SOURCE_CARD_ID }), { ignoreCardIds: [SWEEP_SOURCE_CARD_ID] })
    : runAction(table, () => castSpellForSweep(table, card, text, gameId), { ignoreCardIds: [SWEEP_SOURCE_CARD_ID] }));
  } finally {
    table.game.state.phase = savedCastTiming.phase;
    table.game.state.step = savedCastTiming.step;
    table.game.state.turnPlayer = savedCastTiming.turnPlayer;
  }
  const { run, note: artifactSeeded } = castRun;
  const kind: SweepPhaseKind = isLand ? 'play' : 'cast';
  const main = phase(kind, isPermanent ? 'permanent' : 'spell', isPermanent ? `enter: ${faceType}` : text, run);
  if (seeded.length > 0) main.notes.push(`stack_seeded:${seeded.join(',')}`);
  if (timingBypass) main.notes.push('timing_bypass:seeded_stack');
  if (roomSeeded) main.notes.push(roomSeeded);
  if (artifactSeeded) main.notes.push(artifactSeeded);
  if (massSeeded) main.notes.push(massSeeded);
  main.notes.push(...patternSeeded, ...filteredSeeded);
  if (attachSeeded) main.notes.push(attachSeeded);
  if (conditionSeeded) main.notes.push(conditionSeeded);
  main.notes.push(...untapSeeded, ...requirementSeeded, ...historySeeded, ...am109Seeded);
  const failure = failureVerdict(run);
  const onBattlefield = Boolean(findSource(table));
  if (failure) {
    out.push(apply(main, failure));
  } else if (!run.settle.preResolve && !isLand && sourceStillInHand(table)) {
    out.push(apply(main, { cls: 'stuck', detail: `cast_not_started${run.settle.castPrompts.length ? `:${run.settle.castPrompts[run.settle.castPrompts.length - 1]}` : ''}` }));
  } else if (isPermanent) {
    // Gone again with other changes (Shivan Wumpus put back on top after a land sacrifice): the entry worked.
    const leftWithEffect = !onBattlefield && (run.diff.strong.length > 0 || run.settle.resolvePrompts.length > 0);
    out.push(apply(main, onBattlefield ? { cls: 'ok' } : leftWithEffect ? { cls: 'ok', detail: 'left_battlefield_after_entry' } : { cls: 'noop', detail: 'permanent_not_on_battlefield' }));
  } else {
    out.push(apply(main, changeVerdict(run.diff, run.settle.resolvePrompts)));
  }
  const entered = findSource(table);
  const counters = entered?.counters && Object.keys(entered.counters).length ? JSON.stringify(entered.counters) : '';
  if (counters) main.notes.push(`source_counters:${counters}`);
  if (etbLine) {
    const etb = phase('etb', 'etb_trigger', etbLine, run);
    if (roomSeeded) etb.notes.push(roomSeeded);
    etb.notes.push(...patternSeeded, ...filteredSeeded);
    if (attachSeeded) etb.notes.push(attachSeeded);
    if (conditionSeeded) etb.notes.push(conditionSeeded);
    etb.notes.push(...untapSeeded, ...requirementSeeded, ...historySeeded);
    if (seeded.length > 0) etb.notes.push(`stack_seeded:${seeded.join(',')}`);
    if (failure) apply(etb, { cls: 'skipped', detail: `entry_failed:${failure.cls}` });
    else if (!onBattlefield && run.diff.strong.length === 0 && run.settle.resolvePrompts.length === 0) apply(etb, { cls: 'skipped', detail: 'not_on_battlefield' });
    else {
      const selfChanges = run.gaps.length === 0 ? kickedSelfEntryChanges(table.game, card, text, SWEEP_SOURCE_CARD_ID) : [];
      if (selfChanges.length > 0) {
        run.diff.strong.push(...selfChanges);
        etb.changes.push(...selfChanges);
      }
      apply(etb, changeVerdict(run.diff, run.settle.resolvePrompts));
    }
    out.push(etb);
  }
}

async function activationPhases(table: SweepTable, text: string, out: SweepPhaseOutcome[], card: SweepCard): Promise<void> {
  let perm = findSource(table);
  if (!perm) return;
  const oracle = String(perm.card?.oracle_text || text || '').toLowerCase();
  const abilities = extractActivatedAbilitiesFromText(oracle).slice(0, MAX_ABILITIES);
  applySourceSituationCounters(perm, oracle);
  for (let index = 0; index < abilities.length; index++) {
    const ability = abilities[index];
    const label = `ability_${index}`;
    perm = findSource(table);
    let sourceReplaced = false;
    if (!perm && index > 0 && !isQuotedGrant(oracle, ability) && !zoneOnlyAbility(ability.fullText)) {
      perm = restoreSourceForRoomAbility(table, () => sourcePermanent(card), ability.fullText);
      sourceReplaced = Boolean(perm);
    }
    if (!perm) {
      out.push(apply(phase('activate', label, ability.fullText), { cls: 'skipped', detail: 'source_left_battlefield' }));
      continue;
    }
    if (isQuotedGrant(oracle, ability)) {
      out.push(apply(phase('activate', label, ability.fullText), { cls: 'skipped', detail: 'quoted_grant_not_own_ability' }));
      continue;
    }
    const zone = zoneOnlyAbility(ability.fullText);
    if (zone) {
      // Swept from its own zone by zoneAbilityPhases (when cheap); never activated from the battlefield.
      out.push(apply(phase('activate', label, ability.fullText), { cls: 'skipped', detail: `zone_ability:${zone}` }));
      continue;
    }
    resetBetweenPhases(table);
    readyPermanent(table, perm);
    if (/\{q\}/i.test(ability.cost)) perm.tapped = true;
    // Loyalty abilities are activated by loyalty-line id (pw-ability-K), so the ability text is the line the server activates.
    const loyaltyTopUp = topUpLoyaltyForMinusAbility(perm, ability);
    const seeded = needsStackTarget(ability.effect) || needsStackTarget(ability.fullText)
      ? seedSituationStack(table.game.state, `${ability.effect}\n${ability.fullText}`)
      : [];
    const permId = String(perm.id);
    const actor = sweepActivatingPlayer(table, perm);
    if (actor !== SWEEP_P1) {
      table.game.state.priority = actor;
      refillManaPool(table.game.state, actor);
    }
    const savedTiming = {
      phase: table.game.state.phase,
      step: table.game.state.step,
      turnPlayer: table.game.state.turnPlayer,
    };
    const timing = detectActivationTimingRestriction(ability.fullText);
    if (timing === 'your_upkeep' || timing === 'opponent_upkeep') {
      table.game.state.phase = 'upkeep';
      table.game.state.step = 'UPKEEP';
      if (timing === 'opponent_upkeep') table.game.state.turnPlayer = actor === SWEEP_P1 ? SWEEP_P2 : SWEEP_P1;
    }
    const roomSeeded = seedRoomForText(table, ability.fullText, actor);
    const artifactSeeded = seedArtifactManaValue(table, ability, actor, perm);
    const conditionSeeded = seedConditionForText(table, ability.fullText, actor, perm);
    const patternSeeded = seedPatternBoardForText(table, ability.fullText, actor, perm);
    const filteredSeeded = [...seedFilteredMassRemoval(table, ability.fullText, actor), ...seedCountedManaBoard(table, ability.fullText, actor)];
    const attachSeeded = seedFriendlyAttachTarget(table, ability.fullText, actor, perm);
    const untapSeeded = prepareUntapActivation(table.game.state, perm, ability.fullText, actor);
    const requirementSeeded = seedRequirementBoardForText(table, ability.fullText, actor, perm);
    const historySeeded = seedHistoryAndCounters(table, ability.fullText, actor, perm);
    const am109Seeded = [...seedAm109ForText(table, ability.fullText, actor, perm), ...seedAm109bForText(table, ability.fullText, actor, perm), ...seedAm111ForText(table, ability.fullText, actor, perm), ...seedAm115ForText(table, ability.fullText, actor, perm)];
    let run: Awaited<ReturnType<typeof runAction>>;
    try {
      run = await runAction(
        table,
        () => table.handlers[actor].activateBattlefieldAbility({
          gameId: table.gameId, permanentId: permId, abilityId: planeswalkerLoyaltyAbilityId(perm, abilities, index) ?? `${SWEEP_SOURCE_CARD_ID}-ability-${index}`, ...activationXValue(ability),
        }),
        { ignoreSigOfPermId: permId },
      );
    } finally {
      clearArtifactManaValueSeed(table);
      table.game.state.phase = savedTiming.phase;
      table.game.state.step = savedTiming.step;
      table.game.state.turnPlayer = savedTiming.turnPlayer;
    }
    const outcome = phase('activate', label, ability.fullText, run);
    if (seeded.length > 0) outcome.notes.push(`stack_seeded:${seeded.join(',')}`);
    if (actor !== SWEEP_P1) outcome.notes.push('activated_as:' + actor);
    if (loyaltyTopUp) outcome.notes.push(loyaltyTopUp);
    if (roomSeeded) outcome.notes.push(roomSeeded);
    if (artifactSeeded) outcome.notes.push(artifactSeeded);
    if (conditionSeeded) outcome.notes.push(conditionSeeded);
    outcome.notes.push(...patternSeeded, ...filteredSeeded);
    if (attachSeeded) outcome.notes.push(attachSeeded);
    outcome.notes.push(...untapSeeded, ...requirementSeeded, ...historySeeded, ...am109Seeded);
    if (sourceReplaced) outcome.notes.push('source_replaced_for_room_ability');
    outcome.family = oracleFamily(ability.effect);
    outcome.conditional = isConditionalText(ability.fullText);
    const failure = failureVerdict(run);
    if (failure) {
      out.push(apply(outcome, failure));
      continue;
    }
    const anyPrompt = [...run.settle.castPrompts, ...run.settle.resolvePrompts].filter((type) => type !== 'mana_payment_choice');
    if (!run.settle.preResolve && anyPrompt.length === 0 && run.totalDiff.strong.length === 0 && !run.totalDiff.manaGain) {
      const weak = meaningfulWeak(run.totalDiff.weak);
      out.push(apply(outcome, weak.length ? { cls: 'ok', detail: `no_stack_weak:${weak.slice(0, 3).join(',')}` } : { cls: 'noop', detail: 'nothing_happened' }));
      continue;
    }
    out.push(apply(outcome, changeVerdict(run.diff, run.settle.preResolve ? run.settle.resolvePrompts : anyPrompt)));
  }
}

async function deathPhase(table: SweepTable, text: string, name: string, out: SweepPhaseOutcome[]): Promise<void> {
  const line = diesTriggerLine(text, name);
  if (!line) return;
  const perm = findSource(table);
  if (!perm) {
    out.push(apply(phase('death', 'dies_trigger', line), { cls: 'skipped', detail: 'source_not_on_battlefield' }));
    return;
  }
  resetBetweenPhases(table);
  const seeded = applyDyingCounters(perm, line);
  const stackSeeded = needsStackTarget(line) ? seedSituationStack(table.game.state, line) : [];
  const roomSeeded = seedRoomForText(table, line, sweepActivatingPlayer(table, perm));
  const patternSeeded = seedPatternBoardForText(table, line, sweepActivatingPlayer(table, perm), perm);
  const filteredSeeded = [...seedFilteredMassRemoval(table, line, sweepActivatingPlayer(table, perm)), ...seedCountedManaBoard(table, line, sweepActivatingPlayer(table, perm))];
  const historySeeded = seedHistoryAndCounters(table, line, sweepActivatingPlayer(table, perm), perm);
  const am109Seeded = [...seedAm109ForText(table, line, sweepActivatingPlayer(table, perm), perm), ...seedAm109bForText(table, line, sweepActivatingPlayer(table, perm), perm), ...seedAm111ForText(table, line, sweepActivatingPlayer(table, perm), perm), ...seedAm115ForText(table, line, sweepActivatingPlayer(table, perm), perm)];
  const run = await runAction(table, () => table.game.movePermanentToGraveyard(String(perm.id), true), {
    ignoreCardIds: [SWEEP_SOURCE_CARD_ID], resolveIgnoreCardIds: [],
  });
  const outcome = phase('death', 'dies_trigger', line, run);
  if (Object.keys(seeded).length > 0) outcome.notes.push(`seeded_dying_counters:${JSON.stringify(seeded)}`);
  if (roomSeeded) outcome.notes.push(roomSeeded);
  if (stackSeeded.length > 0) outcome.notes.push(`stack_seeded:${stackSeeded.join(',')}`);
  outcome.notes.push(...patternSeeded, ...filteredSeeded, ...historySeeded, ...am109Seeded);
  out.push(apply(outcome, failureVerdict(run) || changeVerdict(run.diff, [...run.settle.castPrompts, ...run.settle.resolvePrompts])));
}

async function runCardPhases(table: SweepTable, card: SweepCard, out: SweepPhaseOutcome[], index: number): Promise<void> {
  const face = primaryFace(card);
  const faceType = String(face.type_line || card.type_line || '');
  const text = String(face.oracle_text || '');
  await castOrPlayPhases(table, card, faceType, text, out);
  const isPermanent = /\b(?:Creature|Artifact|Enchantment|Planeswalker|Land|Battle)\b/.test(faceType);
  const wantsBoard = extractActivatedAbilitiesFromText(text.toLowerCase()).length > 0 || Boolean(diesTriggerLine(text, String(card.name || '')));
  if (isPermanent && wantsBoard && !findSource(table)) {
    resetBetweenPhases(table);
    table.game.state.battlefield.push(sourcePermanent(card));
    out.push(apply(phase('cast', 'placed_directly', 'source placed on battlefield for ability phases'), { cls: 'skipped', detail: 'placed_directly' }));
  }
  if (isPermanent) {
    await activationPhases(table, text, out, card);
    await deathPhase(table, text, String(card.name || ''), out);
  }
  await zoneAbilityPhases(card, `${table.gameId}_zone`, index, out);
}

/**
 * The engine reports a skipped turn-face-up step through Oracle IR telemetry (turn_face_up) without recording an
 * automation gap, so a face-up / morph effect that did nothing can still look ok (weak delayed-trigger bookkeeping).
 * Transform / convert steps share the turn_face_up label and are left alone: only clauses about face up / face down match.
 */
export function skippedFaceUpStep(telemetry: string[]): boolean {
  return telemetry.some((line) => /(?:skipped|unwired|unapplied)_mandatory_step:\s*turn_face_(?:up|down)\b/.test(line)
    && /face[- ](?:up|down)|\bmorph\b|\bmanifest\b/i.test(line) && !/\b(?:transform|convert)/i.test(line));
}
function summarize(card: SweepCard, phases: SweepPhaseOutcome[], started: number, telemetry: string[], untested: string[]): SweepCardOutcome {
  const face = primaryFace(card);
  let worst: SweepPhaseOutcome | undefined;
  for (const entry of phases) if (!worst || CLASS_RANK[entry.class] > CLASS_RANK[worst.class]) worst = entry;
  if (worst && worst.class === 'ok' && skippedFaceUpStep(telemetry)) {
    const scopes = telemetry.filter((line) => skippedFaceUpStep([line])).map((line) => line.split(':')[1] || '');
    const scopePhases: Record<string, string[]> = { activated: ['activate'], spell: ['cast', 'play'], trigger: ['etb', 'death'] };
    const wanted = new Set(scopes.flatMap((scope) => scopePhases[scope] || []));
    for (const entry of phases) {
      if (entry.class === 'ok' && (wanted.size === 0 || wanted.has(entry.phase))) apply(entry, { cls: 'noop', detail: 'skipped_face_up_step' });
    }
    worst = undefined;
    for (const entry of phases) if (!worst || CLASS_RANK[entry.class] > CLASS_RANK[worst.class]) worst = entry;
  }
  return {
    name: String(card.name || ''),
    set: card.set,
    typeLine: String(face.type_line || card.type_line || ''),
    class: worst && worst.class === 'ok' && skippedFaceUpStep(telemetry) ? 'noop' : worst ? worst.class : 'skipped',
    detail: worst && worst.class === 'ok' && skippedFaceUpStep(telemetry) ? worst.phase + ':skipped_face_up_step' : worst ? worst.phase + ':' + (worst.detail || worst.family) : 'no_phases',
    phases,
    telemetry,
    untestedTriggers: untested,
    ms: Date.now() - started,
  };
}

function telemetryLines(): string[] {
  try {
    const snapshot = getOracleIrGapTelemetrySnapshot();
    return [...new Set(snapshot.recentEvents.map((event) => `${event.kind}:${event.scope}:${String(event.reasons?.[0] || '').slice(0, 80)}`))].slice(0, 8);
  } catch {
    return [];
  }
}

export async function sweepOneCard(card: SweepCard, options: { index: number; timeoutMs?: number }): Promise<SweepCardOutcome> {
  const started = Date.now();
  const face = primaryFace(card);
  const text = String(face.oracle_text || '');
  const untested = untestedTriggerKinds(text, String(card.name || ''));
  const unsupported = unsupportedCardReason(String(card.type_line || face.type_line || ''), card.layout);
  if (unsupported) {
    const skipped = apply(phase('cast', 'card', text), { cls: 'skipped', detail: unsupported });
    return summarize(card, [skipped], started, [], untested);
  }
  const gameId = `outcome_sweep_${options.index}`;
  const phases: SweepPhaseOutcome[] = [];
  resetOracleIrGapTelemetry();
  let timer: NodeJS.Timeout | undefined;
  try {
    const table = openSweepTable(gameId, card);
    const work = runCardPhases(table, card, phases, options.index);
    const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), options.timeoutMs ?? 20000); });
    const finished = work.then(() => 'done' as const);
    finished.catch(() => { /* surfaced through the race below */ });
    const winner = await Promise.race([finished, timeout]);
    if (winner === 'timeout') {
      phases.push(apply(phase('cast', 'card', normalizeSelfName(text, String(card.name || ''))), { cls: 'stuck', detail: 'timeout' }));
    }
  } catch (error) {
    phases.push(apply(phase('cast', 'harness', text), { cls: 'throw', detail: errorFamily(`harness: ${errorText(error)}`) }));
  } finally {
    if (timer) clearTimeout(timer);
    closeSweepTable(gameId);
  }
  return summarize(card, phases, started, telemetryLines(), untested);
}

const CALIBRATION_CARDS: SweepCard[] = [
  { name: 'Sweep Calibration Sorcery', type_line: 'Sorcery', mana_cost: '{1}', cmc: 1, colors: [], oracle_text: 'Sweep calibration text.' },
  { name: 'Sweep Calibration Golem', type_line: 'Artifact Creature \u2014 Golem', mana_cost: '{1}', cmc: 1, colors: [], power: '1', toughness: '1',
    oracle_text: '{1}: Sweep calibration text.' },
];

/** Learns the weak keys a no-effect spell, permanent and activation still touch; returns them. */
export async function calibrateSweepNoise(): Promise<string[]> {
  for (let i = 0; i < CALIBRATION_CARDS.length; i++) {
    const outcome = await sweepOneCard(CALIBRATION_CARDS[i], { index: 990000 + i });
    for (const entry of outcome.phases) for (const key of entry.weak) calibratedNoise.add(key);
  }
  return [...calibratedNoise].sort();
}
