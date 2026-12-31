import { parseOracleTextToIR } from '../../../../rules-engine/src/oracleIRParser.js';
import { flattenOracleResolutionSteps } from '../../../../rules-engine/src/oracleIRThisWayBinding.js';
import {
  collectOracleEffectStepsWithOverlay,
  collectSpellResolutionEffectStepsWithOverlay,
} from '../../../../rules-engine/src/oracleIRCompilerEnvelope.js';
import type { OracleEffectStep, OracleObjectSelector } from '../../../../rules-engine/src/oracleIR.js';
import {
  resolveCompiledOverlayForCard,
  type CollectOracleEffectStepsOptions,
} from './oracleIrCompiledOverlayLookup.js';
import {
  isExternallyHandledOracleFragmentText,
  parseBareTriggerEffectFragmentSteps,
  repairGapClosureAbilitySteps,
  repairRandomChooseModeSagaAbilities,
} from '../../../../rules-engine/src/oracleIRParserPostprocess.js';
import { normalizeGameplayEffectText, stripReminderParentheticals } from '../../../../rules-engine/src/oracleReminderText.js';
import { isSupportedCopyPermanentTriggerPattern } from './trigger-copy-permanent.js';
import { splitDrawAndLoseLifeSteps } from '../../../../rules-engine/src/oracleIRParserPostprocessDrawAndLoseLifeSplit.js';
import { foldTokenEntersWithCountersRidersInSteps } from '../../../../rules-engine/src/oracleIRParserTokenEntersWithCounters.js';
import { foldCopySpellRidersInSteps } from '../../../../rules-engine/src/oracleIRParserCopySpellRiders.js';

export { isSupportedCopyPermanentTriggerPattern } from './trigger-copy-permanent.js';
export type { CollectOracleEffectStepsOptions } from './oracleIrCompiledOverlayLookup.js';

/**
 * Step kinds handled by applyOracleIRUncategorizedSpellFallback for mandatory steps.
 * Optional steps are skipped unless listed in TRIGGER_OPTIONAL_RUNTIME_STEP_KINDS.
 */
export const ORACLE_IR_FALLBACK_STEP_KINDS = new Set<string>([
  'tap_or_untap',
  'tap_matching_permanents',
  'turn_face_up',
  'exile_top',
  'impulse_exile_top',
  'add_mana',
  'retain_mana',
  'draw',
  'scry',
  'surveil',
  'gain_life',
  'lose_life',
  // "Your life total becomes N" (Form of the Dinosaur, Angel of Grace): CR 119.5 gain/loss of the difference.
  'set_life',
  // Earthbend N (Earth Rumble, Dai Li Agents): applyEarthbendStep animates the target land and adds counters; without
  // this entry the legacy uncategorized-spell fallback dropped the whole spell (all-or-nothing) silently.
  'earthbend',
  'lose_game',
  'win_game',
  'sacrifice',
  'add_counter',
  'add_player_counter',
  'deal_damage',
  'prevent_damage',
  'damage_cant_be_prevented',
  'double_counters',
  'discard',
  'mill',
  'create_token',
  'create_emblem',
  'gain_control',
  'grant_exile_permission',
  'skip_next_untap',
  'flip_coin',
  'phase_out',
  'venture_into_dungeon',
  'take_initiative',
  'become_monarch',
  'exchange_control',
  'add_types',
  'cant_activate_abilities',
  'modify_exile_permissions',
  'choose_card_name',
  'choose_number',
  'register_lose_game_replacement',
  'investigate',
  'blight',
  'destroy',
  'exile',
  'exile_named_cards_from_zones',
  'move_zone',
  'counter_spell',
  'goad',
  'proliferate',
  'redistribute_life_totals',
  'populate',
  'schedule_delayed_trigger',
  'explore',
  'time_travel',
  'connive',
  'unless_pays_mana',
  'unless_pays_life',
  'unless_discards',
  'unless_sacrifices',
  // "Any player may sacrifice a land. If a player does, ..." (Shivan Wumpus).
  'any_player_may',
  'reveal_hand',
  'look_hand',
  'look_permanent',
  'search_named_card_from_zones',
  'lose_unspent_mana',
  'conditional',
  'search_library',
  'shuffle_library',
  'shuffle_zones_into_library',
  'look_choose_from_top',
  'look_select_top',
  'look_top',
  'reveal_top',
  'choose_pile',
  'change_target',
  'choose_target_creature',
  'grant_temporary_ability',
  'grant_temporary_dies_trigger',
  'grant_temporary_etb_trigger',
  'each_player_choose_then_destroy_rest',
  'each_player_choose_then_sacrifice_rest',
  'secret_opponent_choice_damage',
  'secret_each_player_number',
  'may_cast_from_among',
  'may_reveal_hand_then_win_if_own_named_in_zones',
  'opponent_may_cast_from_hand_copy_or_draw',
  'targeted_player_action',
  'skip_next_turn',
  'skip_next_combat_phase',
  'grant_static_ability',
  'grant_leave_battlefield_replacement',
  'schedule_delayed_battlefield_action',
  'animate_permanent',
  'attach',
  // Cloudform / Lightform / Rageform: "it becomes an Aura with enchant creature" then manifest and attach.
  'become_aura',
  'fight',
  'modify_pt',
  'set_base_pt',
  'cant_attack',
  'cant_block',
  // Domineering Will / "They block this turn if able" — executor applies force_block;
  // missing from fallback set caused repeated smoke all_or_nothing_failure.
  'force_block',
  'remove_counter',
  'regenerate',
  'grant_graveyard_permission',
  'grant_graveyard_keyword_ability',
  'modify_graveyard_permissions',
  'copy_spell',
  'pay_mana',
  // Saga/upkeep energy payments (Vault 112 III) — executor + X_VALUE_SELECTION already exist.
  'pay_energy',
  // Trigger die tables (Journey to the Lost City) — was activated-only and blocked fallback.
  'roll_die',
  'die_roll_results',
  'join_forces',
  'tempting_offer',
  'add_extra_combat',
  'take_extra_turn',
  'end_turn',
  'end_combat_phase',
  'vote',
  'repeated_zone_draft',
  'separate_into_piles',
  'library_chaos_exchange',
  // Keyword actions with executor + server prompt coverage (AM-29). Unlisted, the trigger was neither IR-owned
  // nor legacy-handled ("Unhandled trigger effect") and resolved silently: the Ring tempts you (ring-bearer
  // prompt), manifest dread, learn (lesson/discard prompt), suspect, detain, switch power and toughness.
  'ring_tempts_you',
  'manifest_dread',
  'learn',
  'suspect',
  'detain',
  'switch_power_toughness',
  // "Target land becomes a Forest" / "... the basic land type of your choice" (Gaea's Liege, Reef Shaman): the
  // executor sets the type; a choice halts as player_choice and oracleIrServerBasicLandTypeChoicePrompts asks.
  'set_basic_land_type',
  // "When this creature enters, open an Attraction" (Complaints Clerk, Seasoned Buttoneer ...): was activated-only.
  'open_attraction',
  // Executor-backed steps that previously dropped abilities via all_or_nothing_failure (Zack Fair, Sibylline Soothsayer, Labyrinth of Skophos).
  'move_counters',
  'put_on_bottom',
  'remove_from_combat',
]);

/** Optional trigger steps with explicit runtime handlers outside the spell fallback. */
export const TRIGGER_OPTIONAL_RUNTIME_STEP_KINDS = new Set<string>(['copy_permanent']);

/**
 * Spell/trigger steps orchestrated by Effect Program (not uncategorized fallback).
 * Treated as fully wired for isSpellEffectFullyIrWired / primary retirement checks.
 */
export const ORACLE_IR_EFFECT_PROGRAM_STEP_KINDS = new Set<string>([
  'choose_mode',
  'fateseal',
  'clash',
  'player_choice',
  'vote',
  'end_combat_phase',
]);

export function normalizeTriggerEffectDescriptionForExecution(effectText: string): string {
  const raw = String(effectText || '').trim();
  if (!raw) return raw;

  const normalized = normalizeGameplayEffectText(raw);
  // Legacy regex handlers historically matched without trailing punctuation.
  const stripped = normalized.replace(/[.!?,;:]+$/g, '').trim();
  return stripped || normalized || raw;
}

/**
 * True when the controller may decline the entire triggered ability (Rule 603.4 optional).
 * "Each player may …" is mandatory at trigger time — per-player choices happen during resolution.
 * Keep in sync with isControllerOptionalTriggeredAbilityEffectText (rules-engine).
 */
export function isControllerOptionalTriggeredAbilityEffect(effectText: string): boolean {
  // "You may choose new targets for the copy" is a resolution detail, not a may-trigger (Lucky Clover).
  const lower = String(effectText || '').replace(/\u2019/g, "'").trim().toLowerCase()
    .replace(/\byou may choose new targets for (?:the|that|each|any of the) cop(?:y|ies)\b/g, '');
  if (!lower) return false;
  if (/\beach player may\b/.test(lower)) return false;
  if (/\bstarting with you, each player may\b/.test(lower)) return false;
  if (/\bin turn order, each player may\b/.test(lower)) return false;
  if (/\byou and (?:that player|target player) may each\b/.test(lower)) return false;
  // "You may [effect] unless that player pays {C}" is an opponent-tax prompt, not a
  // controller Yes/No may (Rhystic Study / Mystic Remora / Esper Sentinel).
  if (/\bunless\b[\s\S]*\b(?:that player|that opponent|its controller|they)\b[\s\S]*\bpays?\b/.test(lower)) {
    return false;
  }
  // Leading clause only: "Mill five. You may put …" is mandatory + optional resolution step.
  const withoutEventPrefix = lower
    .replace(/^(?:whenever|when|at the beginning of)[\s\S]*?,\s*/i, '')
    // Leading intervening-if ("if this card is in your graveyard and it's your turn, you may cast it ...").
    .replace(/^if\b[^,]*,\s*(?=you may\b)/i, '')
    .trim();
  return /^you may\b/.test(withoutEventPrefix);
}

export function normalizeTriggerEffectForIrAudit(effectText: string): string {
  const raw = String(effectText || '').trim();
  if (!raw) return raw;

  const preserveModalBullets = /[\u2022•]/.test(raw) && /\bchoose\b/i.test(raw);
  // Journey-style d20 tables: "1—9 | …\n10—19 | …" need newlines for die_roll_results.
  // normalizeGameplayEffectText collapses \s+ → space, so preserve newlines via placeholder.
  const preserveDieRollBands = /\d+\s*[-\u2013\u2014]\s*\d+\s*\|/.test(raw)
    || /^\s*\d+\s*\|/m.test(raw);

  let processed = preserveDieRollBands
    ? normalizeGameplayEffectTextPreservingNewlines(raw)
    : normalizeTriggerEffectDescriptionForExecution(raw);

  processed = processed
    .replace(/\btap enchanted (?:land|creature|permanent):[\s\S]*$/i, ' ')
    .replace(/\bactivate only if[\s\S]*$/i, ' ');

  if (!preserveModalBullets && !preserveDieRollBands) {
    processed = processed.replace(/\s+/g, ' ').trim();
  } else {
    processed = processed
      .replace(/[^\S\n]+/g, ' ')
      .replace(/\s*([\u2022•])\s*/g, '\n• ')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  return processed.length >= 4 ? processed : raw;
}

/** Like normalizeGameplayEffectText but keeps newlines (die-roll / modal band tables). */
function normalizeGameplayEffectTextPreservingNewlines(effectText: string): string {
  const text = String(effectText || '').trim();
  if (!text) return '';
  return normalizeGameplayEffectText(text.replace(/\n/g, ' <<<NL>>> '))
    .replace(/\s*<<<NL>>>\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function oracleObjectSelectorText(selector: OracleObjectSelector | undefined): string {
  if (!selector) return '';
  const legacyBattlefieldSelector = (value: unknown): value is {
    kind: 'battlefield_selector';
    types?: readonly string[];
    controllerFilter?: string;
  } => {
    if (!value || typeof value !== 'object') return false;
    return (value as { kind?: unknown }).kind === 'battlefield_selector';
  };
  const runtimeSelector: unknown = selector;
  if (legacyBattlefieldSelector(runtimeSelector)) {
    const types = Array.isArray(runtimeSelector.types) ? runtimeSelector.types.join(' ') : '';
    const controller = runtimeSelector.controllerFilter ? `${runtimeSelector.controllerFilter} ` : '';
    return `${controller}${types}`.trim();
  }
  if (selector.kind === 'raw') return String(selector.text || '').trim();
  return String((selector as { text?: string; raw?: string }).text || (selector as { raw?: string }).raw || '').trim();
}

export function wouldOracleIRFallbackPrefilterMatch(effectText: string): boolean {
  const lower = String(effectText || '').trim().toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('draw') ||
    (lower.includes('exile') && lower.includes('top') && lower.includes('library')) ||
    (lower.includes('add') && lower.includes('{')) ||
    lower.includes('scries') ||
    lower.includes('scry') ||
    lower.includes('surveils') ||
    lower.includes('surveil') ||
    lower.includes('gain') ||
    /\bhave .+ until end of turn\b/.test(lower) ||
    /\b(?:gets?|get) [+-]?(?:\d+|x)\s*\/\s*[+-]?(?:\d+|x)\b/.test(lower) ||
    lower.includes('double') ||
    lower.includes('lose') ||
    lower.includes('discard') ||
    lower.includes('mill') ||
    lower.includes('create') ||
    lower.includes('investigate') ||
    lower.includes('blight') ||
    (lower.includes('top') && lower.includes('library') && lower.includes('graveyard')) ||
    lower.includes('damage') ||
    lower.includes('prevent') ||
    lower.includes('blocked') ||
    /\bcan'?t block\b/.test(lower) ||
    lower.includes('deal') ||
    lower.includes('counter') ||
    lower.includes('sacrifice') ||
    lower.includes('destroy') ||
    lower.includes('exile') ||
    /\breturn\b/.test(lower) ||
    /\bput\b/.test(lower) ||
    /\bonto the battlefield\b/.test(lower) ||
    (lower.includes('create') && lower.includes('token')) ||
    lower.includes('copy') ||
    lower.includes('become') ||
    /\btap\b/.test(lower) ||
    /\buntap\b/.test(lower) ||
    lower.includes('goad') ||
    lower.includes('proliferate') ||
    lower.includes('populate') ||
    lower.includes('blight') ||
    lower.includes('explore') ||
    lower.includes('connive') ||
    lower.includes('additional combat') ||
    lower.includes('extra combat') ||
    lower.includes('search your library') ||
    (lower.includes('top') && lower.includes('library')) ||
    (lower.includes('cost') && (lower.includes('less') || lower.includes('more'))) ||
    lower.includes('venture') ||
    lower.includes('initiative') ||
    lower.includes('monarch') ||
    lower.includes("city's blessing")
  );
}

function isOptionalTriggerStep(step: OracleEffectStep): boolean {
  if (Boolean((step as { optional?: boolean }).optional)) return true;
  return /^you may\b/i.test(String(step.raw || '').trim());
}

const TRIGGER_CHOICE_STEP_KINDS = new Set<string>([
  'choose_creature_type',
  'choose_color',
  'choose_card_name',
  'choose_basic_land_type',
  'choose_opponent',
  'choose_target_creature',
  'choose_number',
]);

/** gain_control steps with server executor + prepared-sync coverage in applyOracleIRStepsOnServer. */
export function isSupportedGainControlTriggerPattern(
  step: OracleEffectStep,
): boolean {
  if (step.kind !== 'gain_control') return false;
  const raw = String(step.raw || '')
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase();
  if (!raw) return false;
  return (
    /each player gains control of all creatures they own/.test(raw)
    || /each player gains control of all permanents they own/.test(raw)
    || /each player gains control of all nontoken permanents they own/.test(raw)
    || /the attacking player gains control of this artifact and untaps it/.test(raw)
  );
}

/**
 * Uncategorized-spell fallback include check. Same wired surface as primary
 * ownership (`isTriggerStepRuntimeWired`) except unknown steps stay out so
 * all-or-nothing refuse still applies to mixed parses.
 */
export function isUncategorizedFallbackExecutableStep(step: OracleEffectStep): boolean {
  if (!step || step.kind === 'unknown') return false;
  return isTriggerStepRuntimeWired(step);
}

function isSelfToTargetMoveCountersStep(step: OracleEffectStep): boolean {
  const from = (step as any).from;
  const to = (step as any).to;
  if (from?.kind !== 'raw' || to?.kind !== 'raw') return false;
  const fromText = String(from.text || '').trim().toLowerCase();
  const toText = String(to.text || '').trim().toLowerCase();
  return /^(?:it|this (?:creature|permanent))$/.test(fromText) && /^target\b/.test(toText);
}

function isTwoTargetMoveCountersStep(step: OracleEffectStep): boolean {
  const raw = String((step as { raw?: string }).raw || '').replace(/\s+/g, ' ').trim();
  return /^move (?:a|an|one|two|three|\d+|any number of|all) (?:\S+ )?counters? from target (?:creature|permanent)(?: you control)? onto (?:a second|another) target (?:creature|permanent)/i.test(raw);
}

export function isTriggerStepRuntimeWired(step: OracleEffectStep): boolean {
  if (step.kind === 'unknown') return true;

  if (TRIGGER_CHOICE_STEP_KINDS.has(String(step.kind))) {
    return true;
  }

  if (ORACLE_IR_EFFECT_PROGRAM_STEP_KINDS.has(String(step.kind))) {
    return true;
  }

  if (step.kind === 'copy_permanent') {
    return isSupportedCopyPermanentTriggerPattern(step);
  }

  // "When this creature dies, put its counters on target creature you control" (Spiteful Squad):
  // the executor moves the source's last-known counters (CR 608.2h). Other move_counters shapes
  // (graft, Forgotten Ancient upkeep spreads) stay on their legacy handlers.
  if (
    step.kind === 'move_counters'
    && !isOptionalTriggerStep(step)
    && (isSelfToTargetMoveCountersStep(step) || isTwoTargetMoveCountersStep(step))
  ) {
    return true;
  }

  if (isOptionalTriggerStep(step)) {
    return (
      TRIGGER_OPTIONAL_RUNTIME_STEP_KINDS.has(step.kind)
      || ORACLE_IR_FALLBACK_STEP_KINDS.has(step.kind)
    );
  }

  return ORACLE_IR_FALLBACK_STEP_KINDS.has(step.kind);
}

// Pure in (effect text, card name); resolution, routing and audits all re-parse the same
// effect, so a stack of 100 identical triggers parsed it hundreds of times. Callers get a
// deep copy so step mutation during execution never leaks into the cache.
const TRIGGER_EFFECT_STEPS_CACHE = new Map<string, OracleEffectStep[]>();
const TRIGGER_EFFECT_STEPS_CACHE_MAX = 2048;

export function parseTriggerEffectSteps(effectText: string, cardName: string): OracleEffectStep[] {
  const key = `${cardName}\u0000${effectText}`;
  let cached = TRIGGER_EFFECT_STEPS_CACHE.get(key);
  if (!cached) {
    cached = parseTriggerEffectStepsUncached(effectText, cardName);
    if (TRIGGER_EFFECT_STEPS_CACHE.size >= TRIGGER_EFFECT_STEPS_CACHE_MAX) TRIGGER_EFFECT_STEPS_CACHE.clear();
    TRIGGER_EFFECT_STEPS_CACHE.set(key, cached);
  }
  return structuredClone(cached);
}

function bareFragmentLeavesProcessTailUnknown(steps: readonly OracleEffectStep[]): boolean {
  for (const step of steps) {
    const raw = String((step as { raw?: string }).raw || '');
    if (
      step.kind === 'unknown'
      && /repeat this process|if you search(?:ed)? your library this way/i.test(raw)
    ) {
      return true;
    }
    if (step.kind === 'conditional') {
      const conditional = step as Extract<OracleEffectStep, { kind: 'conditional' }>;
      if (bareFragmentLeavesProcessTailUnknown(conditional.steps || [])) return true;
      if (bareFragmentLeavesProcessTailUnknown(conditional.elseSteps || [])) return true;
    }
  }
  return false;
}

function isReminderParentheticalUnknown(step: OracleEffectStep): boolean {
  if (step.kind !== 'unknown') return false;
  const raw = String((step as { raw?: string }).raw || '').trim();
  const inner = raw.replace(/^\(+/, '').replace(/\)+$/, '').trim();
  if (!inner) return false;
  // Token-type reminders: "(It's an artifact with indestructible and "{T}: …")".
  // The bare-fragment trim can eat the closing quote, so match the lead directly.
  if (/^(?:it['\u2019]?s|they['\u2019]?re)\s+(?:an\s+)?(?:artifacts?|enchantments?|creatures?)(?:\s+with)\b/i.test(inner)) {
    return true;
  }
  // A lift that landed after the sentence period ("token. with indestructible and "{T}: …"").
  if (/^with\s+\S/i.test(inner) && /\{t\}:/i.test(inner)) {
    return true;
  }
  const balanced = (inner.match(/"/g) || []).length % 2 === 1 ? `${inner}"` : inner;
  const stripped = stripReminderParentheticals(`Noted. (${balanced})`);
  return !stripped.toLowerCase().includes(balanced.slice(0, 48).toLowerCase());
}

function dropReminderParentheticalUnknownSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  for (const step of steps) {
    if (isReminderParentheticalUnknown(step)) continue;
    if (step.kind === 'conditional') {
      const conditional = step as Extract<OracleEffectStep, { kind: 'conditional' }>;
      const inner = dropReminderParentheticalUnknownSteps(conditional.steps || []);
      const elseSteps = conditional.elseSteps
        ? dropReminderParentheticalUnknownSteps(conditional.elseSteps)
        : undefined;
      if (inner.length === 0 && (!elseSteps || elseSteps.length === 0)) continue;
      const stepsUnchanged = inner.length === (conditional.steps || []).length
        && inner.every((entry, index) => entry === (conditional.steps || [])[index]);
      const elseUnchanged = !conditional.elseSteps
        ? !elseSteps
        : elseSteps?.length === conditional.elseSteps.length
          && elseSteps.every((entry, index) => entry === conditional.elseSteps?.[index]);
      out.push(stepsUnchanged && elseUnchanged ? step : {
        ...conditional,
        steps: inner,
        ...(conditional.elseSteps ? { elseSteps } : {}),
      });
      continue;
    }
    out.push(step);
  }
  return out;
}

function parseTriggerEffectStepsUncached(effectText: string, cardName: string): OracleEffectStep[] {
  const rawText = String(effectText || '').trim();
  if (!rawText) return [];

  const parsedBare = parseBareTriggerEffectFragmentSteps(rawText);
  // "... a copy of it at the beginning of the next end step. The token enters with half that many ..." (Ochre Jelly).
  const bareFragment = parsedBare ? dropReminderParentheticalUnknownSteps(foldCopySpellRidersInSteps(foldTokenEntersWithCountersRidersInSteps(parsedBare))) : null;
  // Random-or-choose modal triggers keep the discarded-this-turn instead clause on the full parse.
  if (/choose one at random/i.test(rawText) && /if you discarded a card this turn/i.test(rawText)) {
    const parsed = parseOracleTextToIR(normalizeTriggerEffectForIrAudit(effectText), cardName);
    // Saga-mode repair rebuilds a top-level choose_mode and drops the discarded-this-turn instead.
    const repairedAbilities = repairGapClosureAbilitySteps(parsed.abilities || []);
    return flattenOracleResolutionSteps(repairedAbilities);
  }
  // Random modal triggers keep every bullet on one at-random choose_mode.
  // Bare fragments flatten the first bullet into unconditional follow-up steps.
  if (/choose one at random/i.test(rawText) && /[•·\u2022]/.test(rawText)) {
    const parsed = parseOracleTextToIR(normalizeTriggerEffectForIrAudit(effectText), cardName);
    const repairedAbilities = repairGapClosureAbilitySteps(parsed.abilities || []);
    return flattenOracleResolutionSteps(repairedAbilities);
  }
  // A leading "if" on the whole effect keeps "repeat this process" and
  // "if you search your library this way, shuffle" as unknown steps. The full
  // parse expands that process and the shuffle.
  const countUnknownSteps = (steps: readonly OracleEffectStep[]): number => {
    let count = 0;
    for (const s of steps) {
      if (s.kind === 'unknown') count += 1;
      const nested = (s as { steps?: readonly OracleEffectStep[] }).steps;
      if (Array.isArray(nested)) count += countUnknownSteps(nested);
    }
    return count;
  };
  const bareUnknowns = bareFragment && bareFragment.length > 0 ? countUnknownSteps(bareFragment) : Infinity;
  const bareDropsSecondConditional = Boolean(
    bareFragment && bareFragment.length === 1 && /\.\s+if\b/i.test(rawText)
  );
  if (bareFragment && bareFragment.length > 0 && bareUnknowns === 0 && !bareDropsSecondConditional && !bareFragmentLeavesProcessTailUnknown(bareFragment)) {
    return splitDrawAndLoseLifeSteps(bareFragment);
  }

  if (isExternallyHandledOracleFragmentText(rawText)) return [];

  const runFullParse = (textToParse: string): OracleEffectStep[] => {
    const parsed = parseOracleTextToIR(textToParse, cardName);
    const repairedAbilities = repairRandomChooseModeSagaAbilities(
      repairGapClosureAbilitySteps(parsed.abilities || []),
    );
    return flattenOracleResolutionSteps(repairedAbilities);
  };

  let fullSteps: OracleEffectStep[] = [];
  if (/^if\s+/i.test(rawText)) {
    const framed = parseOracleTextToIR(`When this permanent enters, ${rawText}`, cardName);
    const framedAbilities = repairRandomChooseModeSagaAbilities(
      repairGapClosureAbilitySteps(framed.abilities || []),
    );
    fullSteps = framedAbilities.flatMap((ability) => (Array.isArray(ability?.steps) ? ability.steps : []));
  }
  if (fullSteps.length === 0) {
    fullSteps = runFullParse(normalizeTriggerEffectForIrAudit(effectText));
  }
  if (
    fullSteps.length > 0
    && (bareUnknowns === Infinity || countUnknownSteps(fullSteps) < bareUnknowns || (countUnknownSteps(fullSteps) <= bareUnknowns && (bareDropsSecondConditional || fullSteps.length >= (bareFragment?.length || 0))))
  ) {
    return splitDrawAndLoseLifeSteps(fullSteps);
  }
  if (bareFragment && bareFragment.length > 0 && !bareFragmentLeavesProcessTailUnknown(bareFragment)) {
    return splitDrawAndLoseLifeSteps(bareFragment);
  }
  return fullSteps;
}

/**
 * Parse oracle/trigger effect text to IR steps. Trigger-fragment normalization
 * (bare upkeep/ETB clauses) wins over spell-style full-card IR so effects like
 * Cryptoplasm upkeep copy resolve to copy_permanent steps.
 */
export function collectOracleEffectSteps(
  oracleText: string,
  sourceName: string,
  options?: CollectOracleEffectStepsOptions,
): OracleEffectStep[] {
  const mergedOptions: CollectOracleEffectStepsOptions = {
    ...options,
    cardName: options?.cardName || sourceName,
  };
  const overlay = resolveCompiledOverlayForCard(mergedOptions);
  if (overlay) {
    return collectOracleEffectStepsWithOverlay(
      oracleText,
      sourceName,
      overlay,
      options?.overlayOptions,
    );
  }

  const text = String(oracleText || '').trim();
  if (!text) return [];

  const triggerSteps = parseTriggerEffectSteps(text, sourceName);
  if (triggerSteps.length > 0) {
    return triggerSteps;
  }

  const ir = parseOracleTextToIR(text, sourceName);
  const fromAbilities = flattenOracleResolutionSteps(ir.abilities || []);
  if (fromAbilities.length > 0) {
    return fromAbilities as OracleEffectStep[];
  }

  return [];
}

function normalizeSpellResolutionStepRaw(step: OracleEffectStep): string {
  return String((step as { raw?: string }).raw || '')
    .replace(/[\u2019]/g, "'")
    .replace(/^[()\s]+/, '')
    .replace(/[.)\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isPrintedGraveyardKeywordGrantStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'grant_graveyard_permission' && step.kind !== 'modify_graveyard_permissions') {
    return false;
  }
  const raw = normalizeSpellResolutionStepRaw(step);
  return (
    /(?:flashback|escape|retrace|jump-start|harmonize) cost/.test(raw)
    || /^you may cast this card from your graveyard for its (?:flashback|escape|retrace|jump-start|harmonize) cost/.test(raw)
    || /^cast from your graveyard for \{/.test(raw)
  );
}

function isPrintedGraveyardKeywordThenExileStep(step: OracleEffectStep): boolean {
  const raw = normalizeSpellResolutionStepRaw(step);
  return (step.kind === 'exile' || step.kind === 'move_zone') && /^then exile it$/.test(raw);
}

/** Flashback/escape/retrace/jump-start/harmonize reminder steps are not spell effects. */
function omitPrintedGraveyardKeywordReminderSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const hasGrant = steps.some(isPrintedGraveyardKeywordGrantStep);
  return steps.filter((step) => {
    if (isPrintedGraveyardKeywordGrantStep(step)) return false;
    if (hasGrant && isPrintedGraveyardKeywordThenExileStep(step)) return false;
    return true;
  });
}

/**
 * Steps for resolving a spell on the stack only.
 * Excludes activated/triggered/static abilities printed on the same card
 * (e.g. Summon the School's "Tap four Merfolk: return this from your graveyard").
 */
export function collectSpellResolutionEffectSteps(
  oracleText: string,
  sourceName: string,
  options?: CollectOracleEffectStepsOptions,
): OracleEffectStep[] {
  const mergedOptions: CollectOracleEffectStepsOptions = {
    ...options,
    cardName: options?.cardName || sourceName,
  };
  const overlay = resolveCompiledOverlayForCard(mergedOptions);
  const text = String(oracleText || '').trim();
  if (!text) return [];

  if (overlay) {
    return omitPrintedGraveyardKeywordReminderSteps(
      collectSpellResolutionEffectStepsWithOverlay(
        text,
        sourceName,
        overlay,
        options?.overlayOptions,
      ),
    );
  }

  const spellSteps = collectSpellResolutionEffectStepsWithOverlay(text, sourceName, null, options?.overlayOptions);
  if (spellSteps.length > 0) return omitPrintedGraveyardKeywordReminderSteps(spellSteps);

  // Fragment-only text (no ability framing) — keep trigger-fragment fallback.
  return omitPrintedGraveyardKeywordReminderSteps(parseTriggerEffectSteps(text, sourceName));
}

function collectUnwiredTriggerStepGaps(steps: readonly OracleEffectStep[]): string[] {
  const gaps: string[] = [];
  for (const step of steps) {
    if (isTriggerStepRuntimeWired(step)) continue;
    const optionalSuffix = isOptionalTriggerStep(step) ? ' (optional)' : '';
    gaps.push(`${step.kind}${optionalSuffix}`);
  }
  return gaps;
}

/**
 * Returns trigger effects where parsed Oracle IR steps would rely on the runtime
 * Oracle IR fallback path but are not wired there. Ignores effects that only parse
 * to step kinds handled elsewhere in executeTriggerEffect.
 */
export function getTriggerRuntimeWiringGaps(effectText: string, cardName: string): string[] {
  const rawText = String(effectText || '').trim();
  if (!rawText || isExternallyHandledOracleFragmentText(rawText)) return [];

  const steps = parseTriggerEffectSteps(effectText, cardName);
  if (steps.length === 0) return [];

  const hasUnknown = steps.some(step => step.kind === 'unknown');
  if (hasUnknown) return [];

  const gaps = collectUnwiredTriggerStepGaps(steps);
  if (gaps.length === 0) return [];

  const copyGaps = gaps.filter(gap => gap.startsWith('copy_permanent'));
  if (copyGaps.length > 0) return copyGaps;

  if (!wouldOracleIRFallbackPrefilterMatch(effectText)) return [];

  return gaps.filter(gap => {
    const kind = gap.replace(/ \(optional\)$/, '');
    return ORACLE_IR_FALLBACK_STEP_KINDS.has(kind) || TRIGGER_OPTIONAL_RUNTIME_STEP_KINDS.has(kind);
  });
}
