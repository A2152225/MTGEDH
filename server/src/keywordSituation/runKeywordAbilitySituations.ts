/**
 * One outcome per keyword ability (CR 702).
 *
 * Abilities that already have a combat or targeting board stay on that board.
 * Every other ability is a situation in keywordAbilitySituationSpecs.ts:
 * the trigger applier, a static rule, an alternate cost, or a printed line.
 * A step that applies without the outcome is a miss.
 *
 * Public entry symbols: KNOWN_KEYWORD_ABILITY_DEFECTS,
 *   runKeywordAbilitySituations, keywordAbilitySituationSummary.
 */
import { applyOracleIRStepsToGameState } from '../../../rules-engine/src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../../../rules-engine/src/oracleIRParser.js';
import { canBlockAttacker } from '../socket/combat-handlers/combatLegalityGates.js';
import { hasFlashOrInstant } from '../state/modules/can-respond-handlers/canRespondTopLibraryFlashExile.js';
import { isSplitSecondLockActive } from '../socket/interaction-handlers/interactionActivateBattlefieldAbilityHelpers.js';
import {
  getCardColorSymbolsForPitchCost,
  hasConvokeAlternateCost,
  hasDelveAlternateCost,
  hasImproviseAlternateCost,
  parseKeywordAlternateManaCost,
} from '../state/modules/alternate-costs.js';
import { applyKeywordTriggerFallbackFromOracle } from '../state/modules/triggerKeywordFallbackUtils.js';
import { getCascadeInstancesForCast } from '../state/modules/cascadeCastGrants.js';
import { getCyclingDefinitionForActivation } from '../socket/interaction-handlers/interactionCyclingActivationDefinitions.js';
import { getCastFromGraveyardActivationCost } from '../socket/interaction-handlers/interactionGraveyardCastCostAndTimingRules.js';
import { buildAlternateCostPaymentExtrasForCast } from '../socket/game-actions-handlers/gameActionsCommandZoneAndAlternateCastCosts.js';
import { canCascadeInto } from '../../../rules-engine/src/keywordAbilities/cascade.js';
import { getAllCreatureTypes, hasChangeling } from '../../../rules-engine/src/tribalSupport.js';
import { oracleTextHasOwnKeyword } from '../../../rules-engine/src/oracleOwnKeywordText.js';
import { parseMTMTECost } from '../../../rules-engine/src/keywordAbilities/moreThanMeetsTheEye.js';
import { COMPREHENSIVE_RULES_KEYWORD_ABILITIES } from '../../../rules-engine/src/comprehensiveRulesKeywordAbilities.js';
import { KEYWORD_ABILITIES_ON_A_BOARD } from './keywordAbilityBoards.js';
import { keywordActionBoard } from './runKeywordActionSituations.js';
import { ABILITY_SITUATION_SPECS } from './keywordAbilitySituationSpecs.js';
import { runKeywordAbilityLiveOutcome } from './keywordAbilityLiveOutcomes.js';
import type { KeywordSituationResult } from './runKeywordActionSituations.js';
import { stampPermanentEntryTimestamp } from '../../../rules-engine/src/permanentTimestamps.js';

export type { KeywordSituationResult };

/** Abilities whose row is still `gap`: no live outcome yet. Remove the gap when the outcome is real. */
export const KNOWN_KEYWORD_ABILITY_DEFECTS: readonly string[] = ABILITY_SITUATION_SPECS
  .filter((spec) => spec.split('|')[1] === 'gap')
  .map((spec) => spec.split('|')[0] || '');

type Ctx = { state: any; inactive: Set<string>; passesInRow: { value: number }; bumpSeq: () => void };

function gameCtx(state: any): Ctx {
  return { state, inactive: new Set(), passesInRow: { value: 0 }, bumpSeq: () => {} };
}

function perm(state: any, id: string) {
  return (state.battlefield || []).find((entry: any) => entry?.id === id);
}

function triggerBoard(oracle: string, setup: string) {
  const src: any = {
    id: 'src', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false,
    counters: {}, basePower: 2, baseToughness: 2, power: 2, toughness: 2,
    card: { id: 'src_card', name: 'Source', type_line: 'Creature — Soldier', oracle_text: oracle, power: '2', toughness: '2' },
  };
  const foe: any = {
    id: 'foe', controller: 'p2', owner: 'p2', tapped: false, summoningSickness: false,
    counters: {}, basePower: 2, baseToughness: 2, power: 2, toughness: 2,
    card: { id: 'foe_card', name: 'Foe', type_line: 'Creature — Soldier', oracle_text: '', power: '2', toughness: '2' },
  };
  const ally: any = {
    id: 'ally', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false,
    counters: {}, basePower: 4, baseToughness: 4, power: 4, toughness: 4,
    card: { id: 'ally_card', name: 'Ally', type_line: 'Creature — Dragon', oracle_text: '', power: '4', toughness: '4' },
  };
  const attacking = setup === 'attacking' || setup === 'battle' || setup === 'mostLife' || setup === 'defending' || setup === 'blocked' || setup === 'twoBlockers';
  if (attacking) src.attacking = 'p2';
  if (setup === 'battle') ally.attacking = 'p2';
  const mostLife = setup === 'mostLife';
  const state: any = {
    players: [
      { id: 'p1', life: mostLife ? 20 : 40 },
      { id: 'p2', life: mostLife ? 40 : 20 },
    ],
    life: mostLife ? { p1: 20, p2: 40 } : { p1: 40, p2: 20 },
    battlefield: [src, foe, ally],
    poisonCounters: {},
    zones: {
      p1: { hand: [], graveyard: [] as any[], library: [] },
      p2: { hand: [], graveyard: [], library: [] },
    },
    opponentsDealtDamageThisTurn: setup === 'damage',
    manaColorsUsedToCast: setup === 'colors' ? 2 : 0,
  };
  if (setup === 'spiritGy') {
    state.zones.p1.graveyard.push({ id: 'spirit1', name: 'Kodama', type_line: 'Creature — Spirit', cmc: 1 });
  }
  const defending = attacking || setup === 'blocked' || setup === 'twoBlockers';
  const triggerItem: any = {
    source: 'src',
    permanentId: 'src',
    defendingPlayer: defending ? 'p2' : undefined,
    enteringCreature: setup === 'entering'
      ? { id: 'big', power: 5, toughness: 5, card: { power: '5', toughness: '5' } }
      : undefined,
  };
  if (setup === 'blocked') triggerItem.value = { blockingCreatureIds: ['foe'] };
  if (setup === 'twoBlockers') triggerItem.value = { blockingCreatureIds: ['foe', 'blocker2'] };
  if (setup === 'twoBlockers') {
    const secondBlocker = {
      id: 'blocker2', controller: 'p2', owner: 'p2', tapped: false,
      card: { name: 'Second', type_line: 'Creature — Soldier', oracle_text: '' },
    };
    state.battlefield.push(secondBlocker);
    stampPermanentEntryTimestamp(state, secondBlocker as any);
  }
  return { state, triggerItem, src };
}

function expectTrigger(state: any, expect: string): string | null {
  const src = perm(state, 'src');
  if (expect === 'choice') {
    const pending = state.pendingKeywordChoice || [];
    return pending.length > 0 ? null : 'trigger did not ask';
  }
  if (expect === 'renowned') {
    return src?.renowned === true && Number(src?.counters?.['+1/+1'] || 0) >= 1
      ? null
      : 'creature did not become renowned';
  }
  if (expect.startsWith('counter:')) {
    const [, type, count] = expect.split(':');
    const got = Number(src?.counters?.[type!] || 0);
    return got === Number(count) ? null : `${type} is ${got}`;
  }
  if (expect.startsWith('boost:')) {
    const got = Number(src?.tempPowerBonus || 0);
    return got === Number(expect.slice(6)) ? null : `power bonus ${got}`;
  }
  if (expect.startsWith('otherBoost:')) {
    const ally = perm(state, 'ally');
    const foe = perm(state, 'foe');
    const want = Number(expect.slice(11));
    const got = want < 0 ? Number(foe?.tempPowerBonus || 0) : Number(ally?.tempPowerBonus || 0);
    return got === want ? null : `other power bonus ${got}`;
  }
  if (expect.startsWith('life:')) {
    const [, playerId, life] = expect.split(':');
    const got = state.life?.[playerId!];
    return got === Number(life) ? null : `${playerId} life ${got}`;
  }
  if (expect.startsWith('poison:')) {
    const got = Number(state.poisonCounters?.p2 || 0);
    return got === Number(expect.slice(7)) ? null : `poison ${got}`;
  }
  if (expect.startsWith('token:')) {
    const name = expect.slice(6);
    const found = (state.battlefield || []).some((entry: any) => String(entry?.card?.name || '') === name);
    return found ? null : `no ${name} token`;
  }
  return `unknown trigger expect ${expect}`;
}

function runTrigger(oracle: string, timing: string, setup: string, expect: string): string | null {
  const { state, triggerItem } = triggerBoard(oracle, setup);
  triggerItem.triggerType = timing;
  applyKeywordTriggerFallbackFromOracle({
    ctx: gameCtx(state) as any,
    controller: 'p1' as any,
    sourceName: 'Source',
    description: oracle,
    triggerItem,
    state,
    triggerCard: { name: 'Source', oracle_text: oracle, type_line: 'Creature — Soldier' },
    battlefield: state.battlefield,
  });
  return expectTrigger(state, expect);
}

function moveSourceToGraveyard(state: any) {
  const source = perm(state, 'src');
  if (!source) return;
  state.battlefield = (state.battlefield || []).filter((entry: any) => entry?.id !== 'src');
  const owner = (state.players || []).find((player: any) => player.id === 'p1');
  owner?.graveyard?.push({ ...source.card, id: 'src', power: source.card?.power || '2', toughness: source.card?.toughness || '2' });
}

function runIr(text: string, expect: string, setup = ''): string | null {
  const beforeState = keywordActionBoard();
  if (setup === 'gy' || setup === 'gyAlly') moveSourceToGraveyard(beforeState);
  if (setup === 'mv') {
    const source = perm(beforeState, 'src');
    if (source?.card) source.card.manaValue = 2;
  }
  const before = (beforeState.battlefield || []).length;
  const targetId = setup === 'ally' || setup === 'gyAlly' || setup === 'gy' ? 'ally' : 'foe';
  const steps = parseOracleTextToIR(text, 'Ability').abilities.flatMap((ability: any) => ability.steps || []);
  const result = applyOracleIRStepsToGameState(beforeState, steps, {
    controllerId: 'p1',
    sourceId: 'src',
    sourceName: 'Source',
    targetPermanentId: targetId,
    targetCreatureId: targetId,
    targetPlayerId: 'p2',
  }, { allowOptional: true });
  const state = result.state || beforeState;
  const asked = (result.automationGaps || []).some((gap: any) => String(gap.reasonCode || gap.classification || '') === 'player_choice_required');
  if (expect === 'choice') return asked ? null : 'did not ask';
  if (expect === 'grew') return (state.battlefield || []).length > before ? null : 'no token entered';
  if (expect.startsWith('token:')) {
    const name = expect.slice(6);
    const found = (state.battlefield || []).some((entry: any) => new RegExp(name, 'i').test(String(entry?.card?.name || '')));
    return found ? null : `no ${name}`;
  }
  if (expect.startsWith('tokenCount:')) {
    const [, name, count] = expect.split(':');
    const got = (state.battlefield || []).filter((entry: any) => new RegExp(name || '', 'i').test(String(entry?.card?.name || ''))).length;
    return got === Number(count) ? null : `${name} count ${got}`;
  }
  if (expect.startsWith('counter:')) {
    const [, id, type, count] = expect.split(':');
    const got = Number(perm(state, id!)?.counters?.[type!] || 0);
    return got === Number(count) ? null : `${id} ${type} is ${got}`;
  }
  if (expect.startsWith('returned:')) {
    const type = expect.slice('returned:'.length);
    const returned = (state.battlefield || []).find((entry: any) => entry?.card?.name === 'Source');
    const got = Number(returned?.counters?.[type] || 0);
    return got === 1 ? null : `returned Source ${type} is ${got}`;
  }
  if (expect === 'oppExile') {
    const opponent = (state.players || []).find((player: any) => player.id === 'p2');
    return (opponent?.exile || []).length > 0 ? null : 'opponent exiled nothing';
  }
  if (expect === 'scavenge') {
    const owner = (state.players || []).find((player: any) => player.id === 'p1');
    const exiled = (owner?.exile || []).some((card: any) => card?.name === 'Source');
    const counters = Number(perm(state, 'ally')?.counters?.['+1/+1'] || 0);
    return exiled && counters === 3 ? null : `exiled ${exiled} ally counters ${counters}`;
  }
  if (expect === 'encore') {
    const owner = (state.players || []).find((player: any) => player.id === 'p1');
    const exiled = (owner?.exile || []).some((card: any) => card?.name === 'Source');
    const token = (state.battlefield || []).find((entry: any) => entry?.isToken && entry?.card?.name === 'Source');
    return exiled && token?.tapped && token?.attacking ? null : `exiled ${exiled} token ${Boolean(token)}`;
  }
  if (expect === 'unearth') {
    const owner = (state.players || []).find((player: any) => player.id === 'p1');
    const onBattlefield = (state.battlefield || []).some((entry: any) => entry?.card?.name === 'Source');
    const inGraveyard = (owner?.graveyard || []).some((card: any) => card?.name === 'Source');
    return onBattlefield && !inGraveyard ? null : `battlefield ${onBattlefield} graveyard ${inGraveyard}`;
  }
  if (expect.startsWith('attached:')) {
    const target = expect.slice('attached:'.length);
    const attached = String(perm(state, 'src')?.attachedTo || '');
    return attached === target ? null : `attached to ${attached || 'nothing'}`;
  }
  if (expect.startsWith('handHas:')) {
    const name = expect.slice('handHas:'.length);
    const owner = (state.players || []).find((player: any) => player.id === 'p1');
    const found = (owner?.hand || []).some((card: any) => card?.name === name);
    return found ? null : `${name} was not in hand`;
  }
  if (expect.startsWith('bfHas:')) {
    const name = expect.slice('bfHas:'.length);
    const found = (state.battlefield || []).some((entry: any) => entry?.card?.name === name);
    return found ? null : `${name} was not on the battlefield`;
  }
  return `unknown ir expect ${expect}`;
}

function runRule(rule: string): string | null {
  if (rule === 'indestructible') {
    const state = keywordActionBoard();
    const foe = perm(state, 'foe');
    foe.card.oracle_text = 'Indestructible';
    const steps = parseOracleTextToIR("Destroy target creature you don't control.", 'Ability').abilities.flatMap((ability: any) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1', sourceId: 'src', sourceName: 'Source', targetPermanentId: 'foe', targetCreatureId: 'foe', targetPlayerId: 'p2',
    });
    return perm(result.state || state, 'foe') ? null : 'indestructible creature was destroyed';
  }
  if (rule === 'flash') {
    const flash = hasFlashOrInstant({ type_line: 'Creature', oracle_text: 'Flash' });
    const flashback = hasFlashOrInstant({ type_line: 'Sorcery', oracle_text: 'Flashback {2}{R}' });
    return flash && !flashback ? null : `flash ${flash} flashback ${flashback}`;
  }
  if (rule === 'changeling') {
    const types = getAllCreatureTypes('Creature — Shapeshifter', 'Changeling');
    return hasChangeling('Changeling', 'Creature — Shapeshifter') && types.includes('Elf') && types.includes('Dragon')
      ? null
      : 'changeling was not every creature type';
  }
  if (rule === 'split second') {
    const locked = isSplitSecondLockActive({ stack: [{ card: { oracle_text: 'Split second' } }] });
    const open = isSplitSecondLockActive({ stack: [{ card: { oracle_text: 'Draw a card.' } }] });
    return locked && !open ? null : `lock ${locked} open ${open}`;
  }
  if (rule === 'devoid') {
    const colors = getCardColorSymbolsForPitchCost({ mana_cost: '{R}', oracle_text: 'Devoid' });
    return colors.length === 0 ? null : `colors ${colors.join('')}`;
  }
  if (rule === 'decayed') {
    const blocker = { id: 'b', controller: 'p1', card: { name: 'Zombie', type_line: 'Creature — Zombie', oracle_text: 'Decayed' } };
    const attacker = { id: 'a', controller: 'p2', card: { name: 'Bear', type_line: 'Creature — Bear', oracle_text: '' } };
    const check = canBlockAttacker(blocker, attacker, [blocker, attacker], 'p1');
    return check.canBlock ? 'decayed creature was allowed to block' : null;
  }
  return `unknown rule ${rule}`;
}

function costContext(extraBattlefield: any[] = []) {
  return {
    game: {
      state: {
        battlefield: extraBattlefield,
        zones: { p1: { hand: [], graveyard: [{ id: 'gy', name: 'Divination' }], library: [] } },
      },
    },
    playerId: 'p1',
  };
}

function runAlt(kind: string, oracle: string): string | null {
  const card = { oracle_text: oracle, mana_cost: '{1}', type_line: 'Sorcery', name: 'Spell' };
  const creature = { id: 'c', controller: 'p1', owner: 'p1', tapped: false, card: { type_line: 'Creature — Dragon', oracle_text: '' } };
  const artifact = { id: 'a', controller: 'p1', owner: 'p1', tapped: false, card: { type_line: 'Artifact', oracle_text: '' } };
  const state = {
    battlefield: kind === 'improvise' ? [artifact] : [creature],
    zones: { p1: { graveyard: [{ id: 'gy' }], hand: [], library: [] } },
  };
  const ctx = gameCtx(state) as any;
  const ok = kind === 'convoke'
    ? hasConvokeAlternateCost(ctx, 'p1' as any, card)
    : kind === 'delve'
      ? hasDelveAlternateCost(ctx, 'p1' as any, card)
      : hasImproviseAlternateCost(ctx, 'p1' as any, card);
  return ok ? null : `${kind} could not help pay {1}`;
}

function offered(oracle: string, keywordId: string, timing?: { game: any; playerId: string }): boolean {
  const extras = buildAlternateCostPaymentExtrasForCast(oracle, 'hand', {} as any, undefined, timing);
  return (extras.extraAlternateCosts || []).some((entry) => entry.id === keywordId);
}

function runHand(keywordId: string, oracle: string): string | null {
  const timing = keywordId === 'mutate' ? costContext([{ owner: 'p1', card: { type_line: 'Creature — Dragon' } }]) : undefined;
  return offered(oracle, keywordId, timing) ? null : `${keywordId} was not offered from hand`;
}

function runFace(keywordId: string, oracle: string): string | null {
  return offered(oracle, keywordId) ? null : `${keywordId} was not offered as a face-down cast`;
}

function runWeb(oracle: string): string | null {
  const timing = costContext([{ id: 'spider', controller: 'p1', owner: 'p1', tapped: true, card: { type_line: 'Creature — Spider', oracle_text: '' } }]);
  return offered(oracle, 'web_slinging', timing) ? null : 'web-slinging was not offered';
}

function runGy(abilityId: string, oracle: string): string | null {
  const card = abilityId === 'aftermath'
    ? { oracle_text: oracle, mana_cost: '{1}{W}', card_faces: [{ oracle_text: 'Aftermath', mana_cost: '{1}{W}' }] }
    : abilityId === 'retrace'
      ? { oracle_text: oracle, mana_cost: '{1}{U}' }
      : { oracle_text: oracle };
  const cost = getCastFromGraveyardActivationCost(card, abilityId);
  return cost.hasAbility === false ? `${abilityId} was not a graveyard cast` : null;
}

function runCycle(oracle: string): string | null {
  const definition = getCyclingDefinitionForActivation(oracle, 'cycling', 'card');
  return definition?.cost === '{2}' && definition.stackDescription === 'Draw a card'
    ? null
    : `cycling ${definition?.cost || 'missing'} / ${definition?.stackDescription || 'missing'}`;
}

function runCascade(oracle: string): string | null {
  const count = getCascadeInstancesForCast({}, 'p1', { oracle_text: oracle, name: 'Spell', manaValue: 4 });
  const hit = canCascadeInto(4, 2, false) && !canCascadeInto(4, 2, true) && !canCascadeInto(4, 4, false);
  return count >= 1 && hit ? null : `cascade count ${count}`;
}

function runMtmte(oracle: string): string | null {
  const recognized = oracleTextHasOwnKeyword(oracle, 'more than meets the eye');
  const cost = parseMTMTECost(oracle);
  const offeredCost = parseKeywordAlternateManaCost(oracle, 'more than meets the eye');
  return recognized && cost === '{4}' && offeredCost === '{4}'
    ? null
    : `recognized ${recognized} cost ${cost} offered ${offeredCost}`;
}

function runSpec(spec: string): KeywordSituationResult {
  const [name, kind, a, b, c, d] = spec.split('|');
  try {
    let detail: string | null = 'no check';
    if (kind === 'trigger') detail = runTrigger(a || '', b || '', c || '', d || '');
    else if (kind === 'ir') detail = runIr(a || '', b || '', c || '');
    else if (kind === 'rule') detail = runRule(a || '');
    else if (kind === 'alt') detail = runAlt(a || '', b || '');
    else if (kind === 'hand') detail = runHand(a || '', b || '');
    else if (kind === 'face') detail = runFace(a || '', b || '');
    else if (kind === 'web') detail = runWeb(a || '');
    else if (kind === 'gy') detail = runGy(a || '', b || '');
    else if (kind === 'cycle') detail = runCycle(a || '');
    else if (kind === 'cascade') detail = runCascade(a || '');
    else if (kind === 'mtmte') detail = runMtmte(a || '');
    else if (kind === 'live') detail = runKeywordAbilityLiveOutcome(name || '');
    else if (kind === 'gap') detail = 'no live outcome for this ability yet';
    return { name: name || spec, ok: detail == null, detail: detail || a || kind || '' };
  } catch (err) {
    return { name: name || spec, ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

export function runKeywordAbilitySituations(): KeywordSituationResult[] {
  const boards = new Map(KEYWORD_ABILITIES_ON_A_BOARD.map((entry) => [entry.name, entry.board]));
  const specs = new Map<string, string>();
  for (const spec of ABILITY_SITUATION_SPECS) {
    const name = spec.split('|')[0] || '';
    if (!specs.has(name)) specs.set(name, spec);
  }
  return COMPREHENSIVE_RULES_KEYWORD_ABILITIES.map((name) => {
    const board = boards.get(name);
    if (board) return { name, ok: true, detail: `outcome is checked on ${board}` };
    const spec = specs.get(name);
    if (!spec) return { name, ok: false, detail: 'no situation row' };
    return runSpec(spec);
  });
}

export function keywordAbilitySituationSummary(results = runKeywordAbilitySituations()) {
  const failed = results.filter((row) => !row.ok);
  const known = new Set(KNOWN_KEYWORD_ABILITY_DEFECTS);
  return {
    results,
    failed,
    unexpected: failed.filter((row) => !known.has(row.name)),
    fixed: KNOWN_KEYWORD_ABILITY_DEFECTS.filter((name) => !failed.some((row) => row.name === name)),
    missing: COMPREHENSIVE_RULES_KEYWORD_ABILITIES.filter((name) => !results.some((row) => row.name === name)),
  };
}
