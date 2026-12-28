/**
 * Shared as-enters choice derivation.
 *
 * Oracle IR choose_* steps are the sole source of truth (land play + permanent spell ETB).
 */

import { parseOracleTextToIR } from '../../../../rules-engine/src/oracleIRParser.js';
import { mergeOptionalEntersAsCopyFallback } from './asEntersOptionalCopyFallback.js';
import { getBattleProtectorAsEntersRequirement } from './battleSiegeEntry.js';

export type MagicColorName = 'white' | 'blue' | 'black' | 'red' | 'green';

export type AsEntersChoiceKind =
  | 'color'
  | 'creature_type'
  | 'basic_land_type'
  | 'card_name'
  | 'player'
  | 'opponent'
  | 'copy_permanent';

export type AsEntersCopyType = 'land' | 'creature' | 'permanent' | 'artifact' | 'enchantment' | 'artifact-or-enchantment';

export interface AsEntersChoiceRequirement {
  kind: AsEntersChoiceKind;
  mandatory: boolean;
  reason: string;
  colors?: MagicColorName[];
  excludedColors?: MagicColorName[];
  excludedCreatureTypes?: string[];
  copyType?: AsEntersCopyType;
  copyTypes?: string[];
  controllerOnly?: boolean;
  enterTappedIfCopied?: boolean;
  /** Body Double / Voq: copy a creature card from a graveyard rather than a battlefield permanent. */
  copyFromGraveyard?: boolean;
  /** Permanent enters under the chosen opponent's control (Xantcha-style replacement). */
  appliesControlChange?: boolean;
  /** Opponent chooses (Callous Oppressor), not the permanent's controller. */
  chosenByOpponent?: boolean;
}

const ALL_COLORS: readonly MagicColorName[] = ['white', 'blue', 'black', 'red', 'green'];

const MANA_TO_COLOR: Record<string, MagicColorName> = {
  '{W}': 'white',
  W: 'white',
  '{U}': 'blue',
  U: 'blue',
  '{B}': 'black',
  B: 'black',
  '{R}': 'red',
  R: 'red',
  '{G}': 'green',
  G: 'green',
};

function manaOptionsToColors(manaOptions: readonly string[] | undefined): MagicColorName[] {
  if (!Array.isArray(manaOptions) || manaOptions.length === 0) return [...ALL_COLORS];
  const colors: MagicColorName[] = [];
  for (const option of manaOptions) {
    const key = String(option || '').trim().toUpperCase();
    const normalized = key.startsWith('{') ? key : `{${key}}`;
    const color = MANA_TO_COLOR[normalized] || MANA_TO_COLOR[key];
    if (color && !colors.includes(color)) colors.push(color);
  }
  return colors.length > 0 ? colors : [...ALL_COLORS];
}

function collectIrAsEntersChoices(oracleText: string, cardName: string): AsEntersChoiceRequirement[] {
  let ir: ReturnType<typeof parseOracleTextToIR>;
  try {
    ir = parseOracleTextToIR(oracleText, cardName || 'Card');
  } catch {
    return [];
  }

  const requirements: AsEntersChoiceRequirement[] = [];
  for (const ability of ir.abilities || []) {
    for (const step of ability.steps || []) {
      const kind = String((step as any).kind || '');
      const raw = String((step as any).raw || '');
      const optional = Boolean((step as any).optional);
      const looksAsEnters = /\bas\s+.+\s+enters\b/i.test(raw)
        || /enter(?:s)?(?:\s+tapped)?\s+as\s+a\s+copy\b/i.test(raw)
        || requirements.length > 0;

      if (kind === 'grant_static_ability') {
        const effectText = Array.isArray((step as any).effectText)
          ? (step as any).effectText.map((entry: unknown) => String(entry || '')).join(' ')
          : '';
        const copySource = `${effectText} ${raw}`;
        const copyMatch = copySource.match(
          /may enter(?:\s+tapped)? as a copy of any (land|creature|permanent) on the battlefield/i,
        );
        if (copyMatch) {
          const copyType = String(copyMatch[1] || 'permanent').toLowerCase() as 'land' | 'creature' | 'permanent';
          const enterTappedIfCopied = /enter(?:s)?\s+tapped\s+as\s+a\s+copy/i.test(copySource);
          requirements.push({
            kind: 'copy_permanent',
            mandatory: false,
            reason: enterTappedIfCopied
              ? `You may have this ${copyType} enter tapped as a copy of any ${copyType} on the battlefield`
              : `You may have this ${copyType} enter as a copy of any ${copyType} on the battlefield`,
            copyType,
            enterTappedIfCopied,
          });
        }
        continue;
      }

      // Accept standalone choose_* from as-enters abilities and compound follow-ups.
      if (kind === 'choose_color') {
        if (!looksAsEnters && !/\bchoose\s+a\s+colou?r\b/i.test(raw)) continue;
        // Skip activated-ability color choices, including ability-word prefixes
        // ("Battlefront — {T}: Choose a color").
        const abilityText = String(ability.text || ability.effectText || '');
        if (String(ability.type || '') === 'activated') continue;
        if (/^\s*\{/.test(abilityText) || /\{[^}]+\}[^:\n]*:/.test(abilityText)) continue;
        const colors = manaOptionsToColors((step as any).manaOptions);
        const excludedColors = ALL_COLORS.filter((c) => !colors.includes(c));
        const isColorWord = /\bcolou?r\s+word\b/i.test(raw);
        requirements.push({
          kind: 'color',
          mandatory: !optional,
          reason: isColorWord
            ? 'Choose a color word'
            : excludedColors.length === 1
              ? `Choose a color other than ${excludedColors[0]}`
              : 'Choose a color',
          colors,
          ...(excludedColors.length > 0 ? { excludedColors } : {}),
        });
        continue;
      }

      if (kind === 'choose_creature_type') {
        const excluded = Array.isArray((step as any).excludedTypes)
          ? ((step as any).excludedTypes as string[]).map((t) => String(t).trim()).filter(Boolean)
          : undefined;
        const whoKind = String((step as any).who?.kind || '');
        requirements.push({
          kind: 'creature_type',
          mandatory: !optional,
          reason: excluded?.length
            ? `Choose a creature type other than ${excluded.join(', ')}`
            : 'Choose a creature type',
          ...(excluded?.length ? { excludedCreatureTypes: excluded } : {}),
          ...(whoKind === 'target_opponent' || whoKind === 'opponent' || whoKind === 'each_opponent'
            ? { chosenByOpponent: true }
            : {}),
        });
        continue;
      }

      if (kind === 'choose_basic_land_type') {
        requirements.push({
          kind: 'basic_land_type',
          mandatory: !optional,
          reason: 'Choose a basic land type',
        });
        continue;
      }

      if (kind === 'choose_card_name') {
        if (!looksAsEnters && !/\bas\s+.+\s+enters\b/i.test(String(ability.text || ''))) continue;
        requirements.push({
          kind: 'card_name',
          mandatory: !optional,
          reason: 'Choose a card name',
        });
        continue;
      }

      if (kind === 'choose_opponent') {
        if (String((ability as any).type || '') === 'activated' || /\btarget opponent\b/i.test(raw)) continue;
        requirements.push({
          kind: 'opponent',
          mandatory: !optional,
          reason: 'Choose an opponent',
        });
        continue;
      }

      if (
        kind === 'gain_control'
        && (
          /enters(?: the battlefield)? under the control of an opponent/i.test(raw)
          || /under the control of an opponent of your choice/i.test(raw)
        )
      ) {
        requirements.push({
          kind: 'opponent',
          mandatory: !optional,
          reason: 'Choose an opponent to control this permanent',
          appliesControlChange: true,
        });
        continue;
      }

      if (kind === 'player_choice' && /choose\s+a\s+player/i.test(raw)) {
        requirements.push({
          kind: 'player',
          mandatory: !optional,
          reason: 'Choose a player',
        });
      }
    }
  }

  if (!requirements.some((req) => req.kind === 'player') && /as\s+.+\s+enters,\s*choose a player/i.test(oracleText)) {
    requirements.push({ kind: 'player', mandatory: true, reason: 'Choose a player' });
  }

  return requirements;
}

/**
 * Derive all as-enters choice requirements for a card.
 */
export function getAsEntersChoiceRequirements(card: any): AsEntersChoiceRequirement[] {
  if (!card) return [];
  const faces = Array.isArray(card?.card_faces) ? card.card_faces : [];
  const faceOracle = faces
    .map((face: any) => String(face?.oracle_text || face?.oracleText || ''))
    .filter(Boolean)
    .join('\n');
  const oracleText = String(card.oracle_text || faceOracle || '');
  const cardName = String(card.name || 'Card');
  const battleProtector = getBattleProtectorAsEntersRequirement(card);

  // IR is the sole source of truth for as-enters choice derivation (Phase 8),
  // except Battle/Siege protector which lives in reminder text and is injected.
  // The IR result is a pure function of (oracle text, name). Entry-prompt scans call this
  // for every permanent after each Oracle IR resolution, so re-parsing made mass token
  // turns (Cathars' Crusade + 100 Mites) quadratic. Memoize and hand out copies.
  let requirements: AsEntersChoiceRequirement[] = [];
  if (oracleText.trim()) {
    const key = `${cardName}\u0000${oracleText}`;
    let cached = AS_ENTERS_CHOICE_CACHE.get(key);
    if (!cached) {
      cached = mergeOptionalEntersAsCopyFallback(oracleText, collectIrAsEntersChoices(oracleText, cardName));
      if (AS_ENTERS_CHOICE_CACHE.size >= AS_ENTERS_CHOICE_CACHE_MAX) AS_ENTERS_CHOICE_CACHE.clear();
      AS_ENTERS_CHOICE_CACHE.set(key, cached);
    }
    requirements = cached.map(cloneRequirement);
  }

  if (battleProtector && !requirements.some((req) => req.kind === 'opponent')) {
    requirements.push({
      kind: battleProtector.kind,
      mandatory: battleProtector.mandatory,
      reason: battleProtector.reason,
    });
  }

  return requirements;
}

const AS_ENTERS_CHOICE_CACHE_MAX = 4096;
const AS_ENTERS_CHOICE_CACHE = new Map<string, AsEntersChoiceRequirement[]>();

function cloneRequirement(req: AsEntersChoiceRequirement): AsEntersChoiceRequirement {
  return {
    ...req,
    ...(req.colors ? { colors: [...req.colors] } : {}),
    ...(req.excludedColors ? { excludedColors: [...req.excludedColors] } : {}),
    ...(req.excludedCreatureTypes ? { excludedCreatureTypes: [...req.excludedCreatureTypes] } : {}),
    ...(req.copyTypes ? { copyTypes: [...req.copyTypes] } : {}),
  };
}

/**
 * Color-choice convenience wrapper (land/spell ETB).
 */
export function requiresColorChoice(card: any): {
  required: boolean;
  reason: string;
  colors?: MagicColorName[];
  excludedColors?: MagicColorName[];
  mandatory?: boolean;
} {
  const colorReq = getAsEntersChoiceRequirements(card).find((req) => req.kind === 'color');
  if (!colorReq) return { required: false, reason: '' };
  return {
    required: true,
    reason: colorReq.reason,
    colors: colorReq.colors || [...ALL_COLORS],
    ...(colorReq.excludedColors ? { excludedColors: colorReq.excludedColors } : {}),
    mandatory: colorReq.mandatory,
  };
}
