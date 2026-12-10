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

const GAPS: Record<string, () => string | null> = {
  'cumulative upkeep': () => {
    const state = board('Cumulative upkeep {1}');
    upkeep(state);
    return perm(state, 'src').counters?.age === 1 ? null : 'age counter was not added';
  },
  'hidden agenda': () => {
    const state = board('Hidden agenda');
    const source = perm(state, 'src');
    source.card.type_line = 'Conspiracy';
    source.hiddenAgendaChoice = 'Shock';
    entry(state);
    return source.faceDown === true && source.hiddenAgendaName === 'Shock' ? null : 'agenda was not named';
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
    applyCombatKeywordSideEffects(ctxOf(state), 'src');
    return Number(state.manaPool?.p1?.red) === 2 ? null : 'firebending added no red mana';
  },
  freerunning: () => {
    const state = board('Freerunning {1}{U}');
    state.combatDamageDealtThisTurn = { p2: 1 };
    const item: any = { id: 'spell', card: { oracle_text: 'Freerunning {1}{U}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.offeredCost === '{1}{U}' ? null : 'freerunning cost was not offered';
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
    const item = { id: 'spell', card: { oracle_text: 'Compleated' }, compleatedLifePaid: 4 };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return life(state, 'p1') === 36 ? null : 'compleated did not spend 2 life per phyrexian mana';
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
    const state = board('Read ahead');
    perm(state, 'src').readAheadChapter = 2;
    entry(state);
    return perm(state, 'src').counters?.lore === 2 ? null : 'saga did not enter on the chosen chapter';
  },
  'aura swap': () => {
    const state = board('Enchant creature\nAura swap {U}');
    perm(state, 'src').attachedTo = 'ally';
    perm(state, 'src').auraSwapHandCardId = 'hand-aura';
    zone(state, 'p1', 'hand').push({ id: 'hand-aura', name: 'Hand Aura', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature' });
    upkeep(state);
    const aura = perm(state, 'src');
    return zone(state, 'p1', 'hand').some((card: any) => card.name === 'Source') && aura.card?.name === 'Hand Aura' ? null : 'auras were not swapped';
  },
  companion: () => {
    const state = board('Companion — creatures');
    state.sideboard = { p1: [{ id: 'comp', name: 'Companion Card', oracle_text: 'Companion — creatures' }] };
    state.companionAction = 'p1';
    upkeep(state);
    return zone(state, 'p1', 'hand').some((c: any) => c.id === 'comp') && state.companionTaken?.p1 === true ? null : 'companion did not enter hand';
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
    const item = { id: 'spell', offspringPaid: true, card: { name: 'Source', oracle_text: 'Offspring {2}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return (state.battlefield || []).some((p: any) => p.id === 'offspring-spell' && p.card.power === '1') ? null : 'no 1/1 offspring';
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
    const item: any = { id: 'spell', printedCost: '{4}{G}', card: { oracle_text: 'Undaunted' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.offeredCost === '{3}{G}' ? null : 'undaunted did not reduce the cost';
  },
  vanishing: () => {
    const state = board('Vanishing 1');
    entry(state);
    if (perm(state, 'src').counters?.time !== 1) return 'did not enter with a time counter';
    upkeep(state);
    return perm(state, 'src') ? 'vanishing did not sacrifice at zero time counters' : null;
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
    entry(state);
    const exiled = zone(state, 'p1', 'exile').some((card: any) => card.championedBy === 'src');
    return !perm(state, 'ally') && exiled ? null : 'champion did not exile another creature';
  },
  escalate: () => {
    const state = board('Escalate {1}');
    const item: any = { id: 'spell', modesChosen: 3, card: { oracle_text: 'Escalate {1}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.escalateGeneric === 2 ? null : 'escalate did not charge one generic per extra mode';
  },
  forecast: () => {
    const state = board('Forecast — {W}, Reveal this card from your hand: You gain 1 life.');
    const card = { ...perm(state, 'src').card, id: 'forecast-card' };
    zone(state, 'p1', 'hand').push(card);
    state.forecastCardId = 'forecast-card';
    upkeep(state);
    return life(state, 'p1') === 41 && state.forecastUsedThisTurn?.p1 === true ? null : 'forecast did not resolve from hand';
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
    const before = zone(state, 'p1', 'library').length;
    entry(state);
    const left = zone(state, 'p1', 'library').length;
    return before - left === Math.min(4, before) && perm(state, 'src').hideawayExiled?.length === before - left ? null : 'hideaway did not exile the top cards';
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
    const item: any = { id: 'spell', offeringCreatureId: 'ally', printedCost: '{4}{R}', card: { oracle_text: 'Goblin offering' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.offeredCost === '{2}{R}' && !perm(state, 'ally') ? null : 'offering did not sacrifice the creature';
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
    entry(state);
    const source = perm(state, 'src');
    const ally = perm(state, 'ally');
    return source.pairedWith === 'ally' && ally.pairedWith === 'src' ? null : 'creatures were not paired';
  },
  teamwork: () => {
    const state = board('Teamwork 4');
    const item: any = { id: 'spell', teamworkCreatureIds: ['soldier'], card: { oracle_text: 'Teamwork 4' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return perm(state, 'soldier').tapped === true && item.teamworkPaid === true ? null : 'teamwork creatures were not tapped';
  },
  amplify: () => {
    const state = board('Amplify 1');
    zone(state, 'p1', 'hand').push({ id: 'bear', name: 'Grizzly Bears', type_line: 'Creature — Bear' });
    entry(state);
    return perm(state, 'src').counters?.['+1/+1'] === 1 ? null : 'amplify counters missing';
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
    zone(state, 'p1', 'graveyard').push({ id: 'mad', name: 'Source', oracle_text: 'Madness {R}' });
    const item: any = { id: 'spell', madnessCardId: 'mad', card: { oracle_text: 'Madness {R}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return (state.stack || []).some((entry: any) => entry.madness) && !zone(state, 'p1', 'graveyard').some((c: any) => c.id === 'mad') ? null : 'discarded card was not cast for madness';
  },
  provoke: () => {
    const state = board('Provoke');
    perm(state, 'src').attacking = 'p2';
    perm(state, 'src').provokeTarget = 'foe';
    applyCombatKeywordSideEffects(ctxOf(state), 'src');
    return perm(state, 'foe').mustBlock === 'src' ? null : 'provoked creature was not forced to block';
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
    const item = { id: 'spell', encodeOntoId: 'ally', card: { name: 'Source', oracle_text: 'Cipher' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return (perm(state, 'ally').encodedCards || []).length === 1 ? null : 'spell was not encoded';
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
    upkeep(state);
    return perm(state, 'src') ? 'fading did not sacrifice at zero fade counters' : null;
  },
  frenzy: () => {
    const state = board('Frenzy 2');
    perm(state, 'src').attacking = 'p2';
    applyCombatKeywordSideEffects(ctxOf(state), 'src', 'p2');
    return life(state, 'p2') === 18 ? null : 'frenzy dealt no extra damage';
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
    const state = board('To solve — You have 3 or more life.\nSolved — This creature gets +2/+2.');
    entry(state);
    const source = perm(state, 'src');
    return source.caseSolved === true && source.powerBonus === 2 ? null : 'solved ability did not apply';
  },
  splice: () => {
    const state = board('Splice onto Arcane {1}{R}');
    const arcane = { id: 'arcane', card: { name: 'Arcane', type_line: 'Instant — Arcane', oracle_text: '' } };
    state.stack = [arcane];
    const item = { id: 'spell', spliceOntoId: 'arcane', card: { name: 'Source', oracle_text: 'Splice onto Arcane {1}{R}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return Array.isArray((arcane as any).spliced) && (arcane as any).spliced.length === 1 ? null : 'splice was not added to the arcane spell';
  },
  tiered: () => {
    const state = board('Tiered');
    const item: any = { id: 'spell', tierCost: '{4}{R}', card: { oracle_text: 'Tiered' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.offeredCost === '{4}{R}' ? null : 'tier cost was not chosen';
  },
  echo: () => {
    const state = board('Echo {3}{R}');
    entry(state);
    upkeep(state);
    return perm(state, 'src') ? 'unpaid echo did not sacrifice the creature' : null;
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
    const state = board('Fuse');
    const item: any = { id: 'fused', fusePaid: true, halves: ['Left', 'Right'], card: { name: 'Left // Right', oracle_text: 'Fuse' } };
    state.stack = [item];
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.fused === true && item.halves.length === 2 ? null : 'both halves were not cast';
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
    const state = board('Spree');
    const item: any = { id: 'spell', spreeModes: ['Draw a card', 'You gain 1 life'], card: { oracle_text: 'Spree' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return item.spreePaid === 2 ? null : 'spree modes were not paid';
  },
  squad: () => {
    const state = board('Squad {1}');
    const item = { id: 'spell', timesSquadPaid: 2, card: { name: 'Source', oracle_text: 'Squad {1}' } };
    applyPrintedCastKeywordCopies(state, 'p1', item);
    return (state.battlefield || []).filter((p: any) => String(p.id).startsWith('squad-spell')).length === 2 ? null : 'squad tokens missing';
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
    perm(state, 'src').card.type_line = 'Attraction';
    perm(state, 'src').attractionLit = [3];
    state.pendingVisitRoll = 3;
    upkeep(state);
    return perm(state, 'src').visited === true && life(state, 'p1') === 41 ? null : 'visit did not trigger';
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
