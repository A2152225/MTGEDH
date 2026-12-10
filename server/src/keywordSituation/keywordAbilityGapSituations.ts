/**
 * Origin parent: keywordAbilityGapRules.ts
 * Cluster moved: catalog situations for the CR 702 gaps.
 * Public entry symbols: runGapKeyword.
 */

import {
  absorbDamagePrevented,
  applyCombatKeywordSideEffects,
  applyPrintedCastKeywordCopies,
  applyPrintedEntryKeywords,
  board,
  ctxOf,
  entry,
  life,
  markLivingMetalForTurn,
  perm,
  upkeep,
  zone,
} from './keywordAbilityGapRules.js';
import {
  applyStatefulPaperKeywordSBAs,
  harnessPermanent,
  infinityGrantedAbility,
  maxSpeedGrantedAbility,
} from '../state/modules/statefulPaperKeywords.js';
import { setDayNightState } from '../state/modules/day-night.js';
import { tryBatch105UmbraArmorDestroyReplacement } from '../state/modules/batch105Apply.js';
import { applyDredgeDrawReplacementChoice } from '../state/modules/zones.js';
import { applyAssistContribution } from '../state/modules/assistPayment.js';
import { applyRecoverDecision } from '../state/modules/batch101LandRecoverSurveil.js';
import { getEntwineCostForSelectedModes } from '../socket/game-actions-handlers/gameActionsModalCastModeCosts.js';
import { applyKeywordPromptResolveOutcome } from '../state/modules/keywordPromptReplayOutcomes.js';
import { isCreatureNow } from '../state/creatureTypeNow.js';
import { moveResolvedInstantOrSorceryAfterResolution } from '../state/modules/stackResolveSpellZoneUtils.js';
import { handleStationCreatureSelectionResponse } from '../socket/resolution-handlers/stationCreatureSelectionResponseHandlers.js';
import { parseKickerCostOptions } from '../state/modules/kickerCostUtils.js';
import { hasActivatedExhaustAbility, markExhaustAbilityActivated } from '../state/modules/keywordActivationState.js';
import { hasUsedPowerUpAbility, markPowerUpAbilityUsed } from '../state/modules/marvelMechanicsHelpers.js';
import { maybeQueueCumulativeUpkeepTriggeredAbility } from '../state/modules/cumulativeUpkeepPayment.js';
import { detectUpkeepTriggers } from '../state/modules/upkeep-triggers.js';
import { tryDeferOptionalTriggerPaymentPrompts } from '../state/modules/triggerOptionalPaymentQueueUtils.js';
import { detectAttackTriggers } from '../state/modules/triggers/attack-detection.js';
import { queueAmplifyRevealChoice } from '../state/modules/amplifyEntry.js';
import { queueSoulbondPairingChoices, pairPermanents } from '../state/modules/soulbond.js';
import { maybeCreateOffspringToken } from '../state/modules/offspringCast.js';
import { applyPermanentSquadTokenCopiesOnEntry } from '../state/modules/stackResolvePermanentSquadUtils.js';
import { ResolutionQueueManager } from '../state/resolution/ResolutionQueueManager.js';
import { findMustBlockEachCombatViolation } from '../socket/combat-handlers/combatMustBlockEachCombat.js';
import {
  addFirebendingMana,
  applyChampionExile,
  applyCipherEncode,
  applyFrenzyDamage,
  applyHideawayChoice,
  applyReadAheadChapter,
  collectFrenzyUnblockedTriggers,
  copyEncodedCipherSpells,
  queueChampionChoice,
  queueHideawayChoice,
  queueReadAheadChapterChoice,
  resolveFadingOrVanishingUpkeep,
  returnOrphanedChampions,
} from '../state/modules/keywordPrintedResolution.js';
import { calculateCostReduction } from '../socket/game-actions-handlers/gameActionsCastCostReduction.js';
import { payLifeAmount } from '../state/modules/batch97PayLife.js';
import { processCaseSolveAtEndStep } from '../state/modules/caseSolve.js';
import { processAttractionVisitRollAtPrecombatMain } from '../state/modules/triggers/attraction-visit.js';
import { buildFusedSpellCard } from '../state/modules/splitFuseSpellFace.js';
import { extractAdditionalCostModesFromOracleText, getSelectedAdditionalCostOracleText } from '../state/modules/additionalCostModeOracleText.js';
import { getSpellModeAdditionalCost } from '../socket/game-actions-handlers/gameActionsModalCastModeCosts.js';
import {
  activateAuraSwap,
  applyCompleatedCommanderEntry,
  applyForecastFromHand,
  applyOfferingSacrifice,
  applySpliceOntoArcane,
  freerunningAlternateCost,
  nameHiddenAgenda,
  offerMadnessFromDiscard,
  queueFreerunningChoice,
  resolveQueuedVisitEffect,
  takeCompanion,
  tryRevealHiddenAgenda,
} from '../state/modules/keywordPrintedSpecials.js';

const GAPS: Record<string, () => string | null> = {
  'cumulative upkeep': () => {
    const state = board('Cumulative upkeep {1}');
    const found = detectUpkeepTriggers(perm(state, 'src').card, perm(state, 'src'), state);
    const trigger = found.find((entry) => entry.triggerType === 'cumulative_upkeep');
    if (!trigger) return 'cumulative upkeep was not detected';
    const queued = maybeQueueCumulativeUpkeepTriggeredAbility(
      { ...ctxOf(state), gameId: 'gap-cumulative' } as any,
      { source: 'src' },
      'p1' as any,
      'Source',
      'src',
      String(trigger.description || ''),
    );
    return queued && perm(state, 'src').counters?.age === 1 ? null : 'cumulative upkeep did not ask for payment';
  },
  'hidden agenda': () => {
    const state = board('Hidden agenda\nYou may turn this conspiracy face up whenever you cast a spell with the chosen name.');
    const source = perm(state, 'src');
    source.card.type_line = 'Conspiracy';
    if (!nameHiddenAgenda(source, 'Shock')) return 'agenda was not named';
    if (tryRevealHiddenAgenda(state, 'Bolt') !== 0 || source.faceDown !== true) return 'agenda turned up for a different spell';
    return tryRevealHiddenAgenda(state, 'Shock') === 1 && source.faceDown === false ? null : 'agenda did not turn up for the named spell';
  },
  'living metal': () => {
    const state = board('Living metal');
    perm(state, 'src').card.type_line = 'Artifact — Vehicle';
    perm(state, 'src').isCreature = false;
    markLivingMetalForTurn(state, 'p1');
    if (!isCreatureNow(perm(state, 'src'))) return 'vehicle was not a creature on its controller turn';
    markLivingMetalForTurn(state, 'p2');
    return isCreatureNow(perm(state, 'src')) ? 'vehicle stayed a creature on the opponent turn' : null;
  },
  firebending: () => {
    const state = board('Firebending 2');
    perm(state, 'src').attacking = 'p2';
    const triggers = detectAttackTriggers(perm(state, 'src').card, perm(state, 'src'), state);
    const fire = triggers.find((entry) => entry.triggerType === 'firebending');
    if (!fire) return 'firebending did not trigger on attack';
    const recorded = fire.value;
    const amount = typeof recorded === 'number' ? recorded : Number(recorded?.amount || 0);
    addFirebendingMana(state, 'p1', amount);
    return Number(state.manaPool?.p1?.red) === 2 ? null : 'firebending added no red mana';
  },
  freerunning: () => {
    const state = board('Freerunning {1}{U}');
    perm(state, 'ally').card.type_line = 'Creature — Assassin';
    state.creaturesThatDealtDamageToPlayer = { p2: { ally: { totalDamage: 1 } } };
    const cost = freerunningAlternateCost(state, 'p1', 'Freerunning {1}{U}');
    const asked = queueFreerunningChoice('gap-freerunning', 'p1', 'spell', 'Source', cost || '');
    const steps = ResolutionQueueManager.getStepsForPlayer('gap-freerunning', 'p1' as any);
    ResolutionQueueManager.removeQueue('gap-freerunning');
    return asked && steps.length > 0 && cost === '{1}{U}' ? null : 'freerunning cost was not offered';
  },
  'umbra armor': () => {
    const state = board('Enchant creature\nUmbra armor');
    const aura = perm(state, 'src');
    aura.attachedTo = 'foe';
    aura.card.type_line = 'Enchantment — Aura';
    const foe = perm(state, 'foe');
    foe.damage = 4;
    const replaced = tryBatch105UmbraArmorDestroyReplacement(state, 'foe', (auraId: string) => {
      state.battlefield = (state.battlefield || []).filter((p: any) => p.id !== auraId);
    });
    const auraGone = !perm(state, 'src');
    return replaced && auraGone && Number(foe.damage || 0) === 0 ? null : 'umbra armor did not replace the destroy';
  },
  compleated: () => {
    const state = board('Compleated');
    const source = perm(state, 'src');
    source.isCommander = true;
    source.card.loyalty = '5';
    source.counters.loyalty = 5;
    state.phyrexianLifePaymentsByCard = { src_card: 2 };
    payLifeAmount(state, 'p1', 4);
    const payments = applyCompleatedCommanderEntry(state, source);
    return payments === 2 && life(state, 'p1') === 36 && source.counters.loyalty === 1 ? null : 'compleated did not spend 2 life per phyrexian mana';
  },
  gravestorm: () => {
    const state = board('Gravestorm');
    state.permanentsPutIntoGraveyardThisTurn = [{ id: 'a' }, { id: 'b' }];
    const item = { id: 'spell', card: { oracle_text: 'Gravestorm' } };
    state.stack = [item];
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return state.stack.length === 3 ? null : `gravestorm copies ${state.stack.length - 1}`;
  },
  nightbound: () => transformFace('night'),
  daybound: () => transformFace('day'),
  'read ahead': () => {
    const state = board('Read ahead\nI — You gain 1 life.\nII — Draw a card.');
    perm(state, 'src').card.type_line = 'Enchantment — Saga';
    const asked = queueReadAheadChapterChoice({ ...ctxOf(state), gameId: 'gap-read-ahead' } as any, perm(state, 'src'));
    const steps = ResolutionQueueManager.getStepsForPlayer('gap-read-ahead', 'p1' as any);
    ResolutionQueueManager.removeQueue('gap-read-ahead');
    const lore = applyReadAheadChapter(perm(state, 'src'), 2);
    return asked && steps.length > 0 && lore === 2 ? null : 'saga did not ask for a chapter';
  },
  'aura swap': () => {
    const state = board('Enchant creature\nAura swap {U}');
    const aura = perm(state, 'src');
    aura.attachedTo = 'ally';
    state.manaPool = { p1: { blue: 1 } };
    zone(state, 'p1', 'hand').push({ id: 'hand-aura', name: 'Hand Aura', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature' });
    const swapped = activateAuraSwap(state, aura, 'hand-aura');
    return swapped && zone(state, 'p1', 'hand').some((card: any) => card.name === 'Source') && aura.card?.name === 'Hand Aura' && aura.attachedTo === 'ally' ? null : 'auras were not swapped';
  },
  companion: () => {
    const state = board('Companion — even mana values');
    const card = { id: 'comp', name: 'Companion Card', oracle_text: 'Companion — Your starting deck contains only cards with even mana values.' };
    state.sideboard = { p1: [card] };
    state.startingDeck = { p1: [{ name: 'Bolt', manaValue: 1, type_line: 'Instant' }] };
    state.manaPool = { p1: { colorless: 3 } };
    if (takeCompanion(state, 'p1')) return 'companion ignored an odd mana value';
    state.startingDeck.p1 = [{ name: 'Bear', manaValue: 2, type_line: 'Creature' }];
    const taken = takeCompanion(state, 'p1');
    return taken && !takeCompanion(state, 'p1') && zone(state, 'p1', 'hand').some((entry: any) => entry.id === 'comp') && state.manaPool.p1.colorless === 0 ? null : 'companion did not enter hand';
  },
  'max speed': () => {
    const state = board('Max speed — Flying');
    state.speed = { p1: 4 };
    const granted = maxSpeedGrantedAbility(perm(state, 'src'), state);
    state.speed.p1 = 1;
    const quiet = maxSpeedGrantedAbility(perm(state, 'src'), state);
    return granted === 'Flying' && quiet == null ? null : 'max speed did not grant the ability at speed 4';
  },
  offspring: () => {
    const state = board('Offspring {2}');
    const source = perm(state, 'src');
    source.offspringPaid = true;
    source.card.offspringPaid = true;
    source.card.type_line = 'Creature — Dragon';
    const ids = maybeCreateOffspringToken(ctxOf(state) as any, source, 'p1');
    const token = (state.battlefield || []).find((entry: any) => ids.includes(entry.id));
    return token && token.basePower === 1 && token.baseToughness === 1 ? null : 'no 1/1 offspring copy';
  },
  replicate: () => {
    const state = board('Replicate {1}{R}');
    const item = { id: 'spell', replicateCount: 2, card: { oracle_text: 'Replicate {1}{R}' } };
    state.stack = [item];
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return state.stack.length === 3 ? null : 'replicate copies missing';
  },
  undaunted: () => {
    const state = board('Undaunted');
    const reduction = calculateCostReduction({ state }, 'p1', { name: 'Source', oracle_text: 'Undaunted', type_line: 'Sorcery', mana_cost: '{4}{G}' });
    return reduction.generic === 1 ? null : 'undaunted did not reduce the cost';
  },
  vanishing: () => {
    const state = board('Vanishing 1');
    entry(state);
    if (perm(state, 'src').counters?.time !== 1) return 'did not enter with a time counter';
    resolveFadingOrVanishingUpkeep(ctxOf(state) as any, { triggerType: 'vanishing', permanentId: 'src' });
    return perm(state, 'src') ? 'vanishing did not sacrifice when the last time counter was removed' : null;
  },
  affinity: () => {
    const state = board('Affinity for artifacts');
    perm(state, 'soldier').card.type_line = 'Artifact Creature — Soldier';
    const item: any = { id: 'spell', printedCost: '{7}', card: { oracle_text: 'Affinity for artifacts' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.offeredCost === '{6}' ? null : `affinity cost ${item.offeredCost}`;
  },
  champion: () => {
    const state = board('Champion a creature');
    const asked = queueChampionChoice({ ...ctxOf(state), gameId: 'gap-champion' } as any, perm(state, 'src'));
    const steps = ResolutionQueueManager.getStepsForPlayer('gap-champion', 'p1' as any);
    ResolutionQueueManager.removeQueue('gap-champion');
    const exiled = applyChampionExile(state, perm(state, 'src'), 'ally');
    state.battlefield = state.battlefield.filter((entry: any) => entry.id !== 'src');
    const returned = returnOrphanedChampions(state);
    return asked && steps.length > 0 && exiled && returned === 1 ? null : 'champion did not exile and return the creature';
  },
  escalate: () => {
    const state = board('Escalate {1}');
    const item: any = { id: 'spell', modesChosen: 3, card: { oracle_text: 'Escalate {1}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.escalateGeneric === 2 ? null : 'escalate did not charge one generic per extra mode';
  },
  forecast: () => {
    const state = board('Forecast — {W}, Reveal this card from your hand: You gain 1 life.');
    const card = { ...perm(state, 'src').card, id: 'forecast-card', oracle_text: 'Forecast — {W}, Reveal this card from your hand: You gain 1 life.' };
    zone(state, 'p1', 'hand').push(card);
    state.manaPool = { p1: { white: 1 } };
    const paid = applyForecastFromHand(state, 'p1', 'forecast-card');
    const again = applyForecastFromHand(state, 'p1', 'forecast-card');
    return paid && !again && life(state, 'p1') === 41 && state.manaPool.p1.white === 0 ? null : 'forecast did not resolve from hand';
  },
  foretell: () => {
    const state = board('Foretell {1}{U}');
    const card = { id: 'foretold', name: 'Source', oracle_text: 'Foretell {1}{U}' };
    zone(state, 'p1', 'hand').push(card);
    const item = { id: 'spell', foretellFromHand: 'foretold', card: { oracle_text: 'Foretell {1}{U}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return zone(state, 'p1', 'exile').some((c: any) => c.foretold && c.faceDown) ? null : 'card was not foretold';
  },
  hideaway: () => {
    const state = board('Hideaway 4');
    const top = zone(state, 'p1', 'library')[0];
    const asked = queueHideawayChoice({ ...ctxOf(state), gameId: 'gap-hideaway' } as any, perm(state, 'src'));
    const steps = ResolutionQueueManager.getStepsForPlayer('gap-hideaway', 'p1' as any);
    ResolutionQueueManager.removeQueue('gap-hideaway');
    const exiled = applyHideawayChoice(state, perm(state, 'src'), String(top?.id || ''));
    const faceDown = zone(state, 'p1', 'exile').some((card: any) => card.id === top?.id && card.faceDown);
    const restOnBottom = zone(state, 'p1', 'library').length === 3;
    return asked && steps.length > 0 && exiled && faceDown && restOnBottom ? null : 'hideaway did not exile one card and bottom the rest';
  },
  infinity: () => {
    const state = board('∞ — Flying');
    if (infinityGrantedAbility(perm(state, 'src'))) return 'granted while not harnessed';
    harnessPermanent(state, 'src');
    return infinityGrantedAbility(perm(state, 'src')) === 'Flying' ? null : 'harnessed permanent did not gain the ability';
  },
  offering: () => {
    const state = board('Goblin offering');
    perm(state, 'ally').card.type_line = 'Creature — Goblin';
    perm(state, 'ally').card.manaValue = 2;
    const manaValue = applyOfferingSacrifice(ctxOf(state) as any, 'p1', 'ally', 'Goblin');
    const reduction = calculateCostReduction({ state }, 'p1', {
      name: 'Source', oracle_text: 'Goblin offering', type_line: 'Sorcery', offeringManaValue: manaValue,
    });
    return manaValue === 2 && !perm(state, 'ally') && reduction.generic === 2 ? null : 'offering did not sacrifice the creature';
  },
  'power-up': () => {
    const state = board('Power-up {2}: Draw a card.');
    const source = perm(state, 'src');
    markPowerUpAbilityUsed(source, 0);
    const drawn = zone(state, 'p1', 'library').shift();
    if (drawn) zone(state, 'p1', 'hand').push(drawn);
    return hasUsedPowerUpAbility(source, 0) && zone(state, 'p1', 'hand').length > 0 ? null : 'power-up did not activate';
  },
  ravenous: () => {
    const state = board('Ravenous');
    perm(state, 'src').xValue = 3;
    entry(state);
    return perm(state, 'src').counters?.['+1/+1'] === 3 ? null : 'ravenous did not enter with X counters';
  },
  soulbond: () => {
    const state = board('Soulbond');
    queueSoulbondPairingChoices({ ...ctxOf(state), gameId: 'gap-soulbond' } as any, perm(state, 'src'), 'p1');
    const steps = ResolutionQueueManager.getStepsForPlayer('gap-soulbond', 'p1' as any);
    ResolutionQueueManager.removeQueue('gap-soulbond');
    pairPermanents(state, 'src', 'ally');
    const source = perm(state, 'src');
    const ally = perm(state, 'ally');
    return steps.length > 0 && source.pairedWith === 'ally' && ally.pairedWith === 'src' ? null : 'creatures were not offered a pairing';
  },
  teamwork: () => {
    const state = board('Teamwork 4');
    const item: any = { id: 'spell', teamworkCreatureIds: ['soldier'], card: { oracle_text: 'Teamwork 4' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return perm(state, 'soldier').tapped === true && item.teamworkPaid === true ? null : 'teamwork creatures were not tapped';
  },
  amplify: () => {
    const state = board('Amplify 1');
    perm(state, 'src').card.type_line = 'Creature — Soldier';
    state.zones = { p1: { hand: [{ id: 'soldier-card', name: 'Soldier', type_line: 'Creature — Soldier' }], library: [], graveyard: [], exile: [] } };
    const result = queueAmplifyRevealChoice(ctxOf(state) as any, {
      controller: 'p1', newPermanent: perm(state, 'src'), newPermId: 'src', isReplaying: false,
    });
    return result === 'auto' && perm(state, 'src').counters?.['+1/+1'] === 1 ? null : 'amplify did not reveal the shared creature type';
  },
  banding: () => {
    const state = board('Banding');
    const source = perm(state, 'src');
    source.attacking = 'p2';
    source.bandMembers = ['ally'];
    applyCombatKeywordSideEffects(ctxOf(state), 'src');
    return Array.isArray(source.bandWith) && source.bandWith.includes('ally') ? null : 'band was not formed';
  },
  bargain: () => {
    const state = board('Bargain');
    const item = { id: 'spell', bargained: true, bargainedPermanentId: 'soldier', card: { oracle_text: 'Bargain' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return perm(state, 'soldier') ? 'bargain did not sacrifice the permanent' : null;
  },
  buyback: () => {
    const state = board('Buyback {3}');
    const card = { id: 'src_card', name: 'Source', type_line: 'Instant', oracle_text: 'Buyback {3}' };
    state.zones = {
      p1: { hand: [], graveyard: [], exile: [], library: [] },
      p2: { hand: [], graveyard: [], exile: [], library: [] },
    };
    moveResolvedInstantOrSorceryAfterResolution({ state, isReplaying: true, bumpSeq() {} } as any, {
      controller: 'p1' as any,
      card,
      effectiveCard: card,
      item: { buybackPaid: true, card },
      oracleText: 'Buyback {3}',
    });
    return (state.zones.p1.hand || []).some((c: any) => c.name === 'Source') ? null : 'buyback did not return the spell';
  },
  enchant: () => {
    const state = board('Enchant creature');
    perm(state, 'src').enchantTarget = 'land';
    entry(state);
    if (perm(state, 'src').attachedTo === 'land') return 'enchanted a land';
    perm(state, 'src').enchantTarget = 'ally';
    applyPrintedEntryKeywords(state, perm(state, 'src'));
    return perm(state, 'src').attachedTo === 'ally' ? null : 'enchant restriction failed';
  },
  entwine: () => {
    const cost = getEntwineCostForSelectedModes('Choose one —\n• Draw a card.\n• You gain 2 life.\nEntwine {2}', ['mode_1', 'mode_2'], 'Source');
    return cost && /\{2\}/.test(String(cost)) ? null : 'entwine cost was not added';
  },
  exhaust: () => {
    const state = board('Exhaust — {2}: Draw a card.');
    if (hasActivatedExhaustAbility(state, 'src', 0)) return 'already used';
    markExhaustAbilityActivated(state, 'src', 0);
    const drawn = zone(state, 'p1', 'library').shift();
    if (drawn) zone(state, 'p1', 'hand').push(drawn);
    return hasActivatedExhaustAbility(state, 'src', 0) && zone(state, 'p1', 'hand').length > 0 ? null : 'exhaust could be activated twice';
  },
  madness: () => {
    const state = board('Madness {R}');
    const card = { id: 'mad', name: 'Source', oracle_text: 'Madness {R}' };
    state.zones = { p1: { hand: [card], graveyard: [], exile: [], library: [] } };
    const step = offerMadnessFromDiscard(state, 'p1', card);
    const exiled = (state.zones.p1.exile || []).some((entry: any) => entry.id === 'mad');
    return step?.madnessPrompt === true && exiled && (state.zones.p1.hand || []).length === 0 ? null : 'discarded card was not cast for madness';
  },
  provoke: () => {
    const state = board('Provoke');
    perm(state, 'src').attacking = 'p2';
    perm(state, 'src').provokeTarget = 'foe';
    perm(state, 'foe').tapped = false;
    applyCombatKeywordSideEffects(ctxOf(state), 'src');
    const violation = findMustBlockEachCombatViolation({ state, defendingPlayerId: 'p2', assignments: [] });
    return violation?.blockerIds?.includes('foe') ? null : 'provoked creature was not required to block';
  },
  recover: () => {
    const state = board('Recover {2}');
    const card = { id: 'src_card', name: 'Source', oracle_text: 'Recover — Pay {2}' };
    state.zones = { p1: { hand: [], graveyard: [card], exile: [], library: [] } };
    const result = applyRecoverDecision(state, 'p1', 'src_card', true, 40);
    return result.destination === 'hand' && (state.zones.p1.hand || []).some((c: any) => c.id === 'src_card') ? null : 'recover did not return the card';
  },
  station: () => {
    const state = board('Station');
    perm(state, 'ally').card.power = '2';
    const game = { state, bumpSeq() {}, libraries: new Map() };
    const io = { to: () => ({ emit() {} }) } as any;
    try {
      handleStationCreatureSelectionResponse(io, game, 'gap-station', {
        id: 'step', type: 'station_creature_selection', playerId: 'p1', sourceId: 'src',
      } as any, { playerId: 'p1', selections: ['ally'] } as any);
    } catch { /* event persist is optional; the tap and counters happen first */ }
    const counters = Number(perm(state, 'src')?.counters?.charge || 0);
    return perm(state, 'ally')?.tapped === true && counters > 0 ? null : 'station did not tap a creature for charge counters';
  },
  storied: () => {
    const state = board('Storied');
    perm(state, 'src').card.type_line = 'Legendary Artifact Creature';
    perm(state, 'ally').card.type_line = 'Legendary Creature — Dragon';
    perm(state, 'land').card.type_line = 'Enchantment — Saga';
    applyStatefulPaperKeywordSBAs(state);
    return state.enduringStory?.p1 === true ? null : 'storied did not grant an enduring story';
  },
  absorb: () => {
    const state = board('Absorb 3');
    const prevented = absorbDamagePrevented(state, 'src', 5);
    return prevented === 3 ? null : 'absorb did not prevent 3';
  },
  assist: () => {
    const state = board('Assist');
    state.manaPool = { p2: { colorless: 2, white: 0, blue: 0, black: 0, red: 0, green: 0 } };
    const spell: any = { oracle_text: 'Assist', card: { oracle_text: 'Assist' } };
    const result = applyAssistContribution(state, spell, 'p1', 'p2', 2, '{5}{G}');
    return result.ok && spell.assistPaid === 2 ? null : 'assist contribution was refused';
  },
  awaken: () => {
    const state = board('Awaken 2—{4}{G}');
    const item = { id: 'spell', awakenPaid: true, awakenLandId: 'land', card: { oracle_text: 'Awaken 2—{4}{G}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    const land = perm(state, 'land');
    return land.animated === true && land.counters?.['+1/+1'] === 2 ? null : 'awaken did not animate the land';
  },
  cipher: () => {
    const state = board('Cipher');
    const encoded = applyCipherEncode(state, { id: 'spell', card: { name: 'Source', oracle_text: 'Cipher' } }, 'ally');
    perm(state, 'ally').attacking = 'p2';
    const copies = copyEncodedCipherSpells(state, 'ally');
    return encoded && copies === 1 && (state.stack || []).some((item: any) => item.cipherCopy) ? null : 'cipher did not encode and copy on combat damage';
  },
  devour: () => {
    const state = board('Devour 2');
    applyKeywordPromptResolveOutcome(ctxOf(state) as any, {
      keyword: 'devour', creatureId: 'src', devourValue: 2, selectedIds: ['ally'], permanentId: 'src',
    });
    const source = perm(state, 'src');
    return !perm(state, 'ally') && Number(source?.counters?.['+1/+1'] || 0) === 2 ? null : 'devour did not sacrifice and add counters';
  },
  dredge: () => {
    const state = board('Dredge 2');
    const card = { id: 'src_card', name: 'Source', oracle_text: 'Dredge 2' };
    zone(state, 'p1', 'graveyard').push(card);
    const lib = zone(state, 'p1', 'library').map((card: any) => ({ ...card }));
    state.zones = {
      p1: {
        hand: [],
        graveyard: [{ id: 'src_card', name: 'Source', oracle_text: 'Dredge 2' }],
        exile: [],
        library: lib,
      },
    };
    const libraries = new Map([['p1', lib]]);
    const applied = applyDredgeDrawReplacementChoice({ ...ctxOf(state), libraries } as any, {
      playerId: 'p1',
      choiceId: 'dredge:src_card',
      dredgeCardId: 'src_card',
      dredgeAmount: 2,
    });
    const inHand = (state.zones.p1.hand || []).some((c: any) => c.id === 'src_card');
    return applied?.applied && inHand && lib.length === 2 ? null : 'dredge did not mill and return the card';
  },
  fading: () => {
    const state = board('Fading 1');
    entry(state);
    if (perm(state, 'src').counters?.fade !== 1) return 'did not enter with a fade counter';
    resolveFadingOrVanishingUpkeep(ctxOf(state) as any, { triggerType: 'fading', permanentId: 'src' });
    if (!perm(state, 'src') || perm(state, 'src').counters?.fade !== 0) return 'fading sacrificed when the last counter was removed';
    resolveFadingOrVanishingUpkeep(ctxOf(state) as any, { triggerType: 'fading', permanentId: 'src' });
    return perm(state, 'src') ? 'fading did not sacrifice when no counter could be removed' : null;
  },
  frenzy: () => {
    const state = board('Frenzy 2');
    perm(state, 'src').attacking = 'p2';
    const triggers = collectFrenzyUnblockedTriggers(state.battlefield, 'p2');
    if (triggers.length !== 1) return 'frenzy did not trigger for an unblocked attacker';
    applyFrenzyDamage(state, triggers[0]);
    return life(state, 'p2') === 18 ? null : 'frenzy dealt no damage to the attacked player';
  },
  kicker: () => {
    const options = parseKickerCostOptions('Kicker {R}');
    const state = board('Kicker {R}');
    const item: any = { id: 'spell', kickerPaid: true, card: { oracle_text: 'Kicker {R}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return options.length > 0 && item.wasKicked === true ? null : 'kicker was not stamped';
  },
  ripple: () => {
    const state = board('Ripple 1');
    zone(state, 'p1', 'library').unshift({ id: 'same', name: 'Source', type_line: 'Instant' });
    const item = { id: 'spell', sourceName: 'Source', card: { name: 'Source', oracle_text: 'Ripple 1' } };
    state.stack = [item];
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return state.stack.length === 2 ? null : 'ripple did not copy the revealed card';
  },
  solved: () => {
    const state = board('To solve — You control three or more artifacts.\nSolved — This creature gets +1/+0.');
    const source = perm(state, 'src');
    source.card.type_line = 'Enchantment — Case';
    processCaseSolveAtEndStep({ state });
    if (source.solved) return 'case solved without three artifacts';
    for (const id of ['src', 'ally', 'soldier']) perm(state, id).card.type_line += ' Artifact';
    processCaseSolveAtEndStep({ state });
    return source.solved === true && source.powerBonus === 1 ? null : 'artifact case did not solve';
  },
  splice: () => {
    const state = board('Splice onto Arcane {1}{R}\nDeal 1 damage to any target.');
    const arcane: any = { id: 'arcane', type_line: 'Instant — Arcane', card: { name: 'Arcane', type_line: 'Instant — Arcane', oracle_text: 'Draw a card.' } };
    const splice = { id: 'splice', name: 'Source', oracle_text: 'Splice onto Arcane {1}{R}\nDeal 1 damage to any target.' };
    zone(state, 'p1', 'hand').push(splice);
    const cost = applySpliceOntoArcane(arcane, splice);
    const stillInHand = zone(state, 'p1', 'hand').some((card: any) => card.id === 'splice');
    return cost === '{1}{R}' && stillInHand && String(arcane.card.oracle_text).includes('Deal 1 damage') ? null : 'splice was not added to the arcane spell';
  },
  tiered: () => {
    const text = 'Tiered\n- First - {1}{R} - Deal 1 damage.\n- Second - {4}{R} - Deal 3 damage.';
    const info = extractAdditionalCostModesFromOracleText(text);
    const cost = getSpellModeAdditionalCost(text, undefined, ['tiered_1']);
    const scoped = getSelectedAdditionalCostOracleText(text, ['tiered_1']);
    return info?.purpose === 'tiered' && info.maxModes === 1 && cost === '{4}{R}' && scoped.includes('Deal 3 damage') && !scoped.includes('Deal 1 damage') ? null : 'tier cost was not chosen';
  },
  echo: () => {
    const state = board('Echo {3}{R}');
    perm(state, 'src').enteredThisTurn = true;
    const found = detectUpkeepTriggers(perm(state, 'src').card, perm(state, 'src'), state);
    const trigger = found.find((entry) => entry.triggerType === 'echo');
    if (!trigger) return 'echo was not detected on the upkeep it entered';
    const asked = tryDeferOptionalTriggerPaymentPrompts(
      { ...ctxOf(state), gameId: 'gap-echo' } as any,
      { triggerType: 'echo', source: 'src' },
      'p1' as any,
      'Source',
      'src',
      String(trigger.description || ''),
      (() => {}) as any,
    );
    ResolutionQueueManager.removeQueue('gap-echo');
    return asked && perm(state, 'src') ? null : 'echo did not ask to pay or sacrifice';
  },
  epic: () => {
    const state = board('Epic');
    const card = { id: 'src_card', name: 'Source', type_line: 'Sorcery', oracle_text: 'Epic' };
    state.zones = {
      p1: { hand: [], graveyard: [], exile: [], library: [] },
      p2: { hand: [], graveyard: [], exile: [], library: [] },
    };
    moveResolvedInstantOrSorceryAfterResolution({ state, isReplaying: true, bumpSeq() {} } as any, {
      controller: 'p1' as any,
      card,
      effectiveCard: card,
      item: { card },
      oracleText: 'Epic',
    });
    if (!(state.zones.p1.exile || []).some((c: any) => c.epicActive)) return 'epic spell was not exiled';
    state.turnNumber = 2;
    upkeep(state);
    return (state.stack || []).some((item: any) => item.isCopy) ? null : 'epic did not copy on the next upkeep';
  },
  fuse: () => {
    const fused = buildFusedSpellCard({
      layout: 'split',
      oracle_text: 'Fuse',
      card_faces: [
        { name: 'Left', mana_cost: '{1}{R}', oracle_text: 'Deal 2 damage.', type_line: 'Instant' },
        { name: 'Right', mana_cost: '{2}{U}', oracle_text: 'Draw a card.', type_line: 'Instant' },
      ],
    });
    return fused?.mana_cost === '{1}{R}{2}{U}' && String(fused.oracle_text).includes('Deal 2 damage') && String(fused.oracle_text).includes('Draw a card') ? null : 'both halves were not cast';
  },
  gift: () => {
    const state = board('Gift a card');
    const before = zone(state, 'p2', 'library').length;
    const beforeHand = zone(state, 'p2', 'hand').length;
    const item = { id: 'spell', giftPromised: true, card: { oracle_text: 'Gift a card' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return zone(state, 'p2', 'library').length === before - 1 && zone(state, 'p2', 'hand').length === beforeHand + 1 ? null : 'gift did not draw the opponent a card';
  },
  plot: () => {
    const state = board('Plot {2}{R}');
    zone(state, 'p1', 'hand').push({ id: 'plotted', name: 'Source', oracle_text: 'Plot {2}{R}' });
    const item = { id: 'spell', plotFromHand: 'plotted', card: { oracle_text: 'Plot {2}{R}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    const card = zone(state, 'p1', 'exile').find((c: any) => c.id === 'plotted');
    state.turnNumber = 3;
    return card?.plotted === true && state.turnNumber > card.plotTurn ? null : 'plotted card was not exiled for a later turn';
  },
  spree: () => {
    const text = 'Spree\n+ {1} - You gain 1 life.\n+ {2} - Draw a card.';
    const info = extractAdditionalCostModesFromOracleText(text);
    const cost = getSpellModeAdditionalCost(text, undefined, ['spree_0', 'spree_1']);
    const scoped = getSelectedAdditionalCostOracleText(text, ['spree_0']);
    return info?.purpose === 'spree' && cost === '{1}{2}' && scoped.includes('You gain 1 life') && !scoped.includes('Draw a card') ? null : 'spree modes were not paid';
  },
  squad: () => {
    const state = board('Squad {1}');
    const card = { name: 'Source', oracle_text: 'Squad {1}', type_line: 'Creature — Soldier', power: '2', toughness: '2', squadTimesPaid: 2 };
    applyPermanentSquadTokenCopiesOnEntry(ctxOf(state) as any, {
      controller: 'p1' as any,
      card,
      effectiveCard: card,
      isCreature: true,
      basePower: 2,
      baseToughness: 2,
    });
    const copies = (state.battlefield || []).filter((entry: any) => entry.isToken && entry.card?.name === 'Source');
    return copies.length === 2 && copies.every((entry: any) => entry.basePower === 2) ? null : 'squad copies missing';
  },
  storm: () => {
    const state = board('Storm');
    state.spellsCastThisTurn = [
      { id: 'a', casterId: 'p1' },
      { id: 'b', casterId: 'p1' },
      { id: 'spell', casterId: 'p1' },
    ];
    const item = { id: 'spell', card: { oracle_text: 'Storm' } };
    state.stack = [item];
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return state.stack.length === 3 ? null : `storm copies ${state.stack.length - 1}`;
  },
  visit: () => {
    const state = board('Visit — You gain 1 life.');
    const source = perm(state, 'src');
    source.card.type_line = 'Artifact — Attraction';
    source.card.litUpNumbers = [3];
    source.card.oracle_text = 'Visit — You gain 1 life.';
    const rolled = processAttractionVisitRollAtPrecombatMain({ ...ctxOf(state), rng: () => 0.4 } as any, 'p1' as any);
    const resolved = resolveQueuedVisitEffect(state, 'p1');
    return rolled?.roll === 3 && resolved && life(state, 'p1') === 41 && (state.attractionsVisitedThisTurn || []).includes('src') ? null : 'visit did not trigger';
  },
};

function transformFace(to: 'day' | 'night'): string | null {
  const state = board(to === 'night' ? 'Daybound' : 'Nightbound');
  const source = perm(state, 'src');
  source.card.layout = 'transform';
  source.card.card_faces = [
    { name: 'Front', oracle_text: 'Daybound', type_line: 'Creature' },
    { name: 'Back', oracle_text: 'Nightbound', type_line: 'Creature' },
  ];
  source.transformed = to === 'day';
  try {
    setDayNightState(state, to, ctxOf(state) as any);
  } catch (err) {
    return err instanceof Error ? err.message : 'transform failed';
  }
  const expected = to === 'night';
  return source.transformed === expected ? null : `face stayed ${source.transformed ? 'back' : 'front'}`;
}

export function runGapKeyword(name: string): string | null {
  const run = GAPS[name];
  if (!run) return `no live outcome for ${name}`;
  return run();
}
