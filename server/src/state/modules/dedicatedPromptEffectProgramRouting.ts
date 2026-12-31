// server/src/state/modules/dedicatedPromptEffectProgramRouting.ts
//
// Some spells resolve through dedicated ResolutionQueue prompts that own their whole
// interactive loop (Lim-Dul's Vault: reorder the top five / pay 1 life; Dance with
// Calamity: exile the top card or stop, then cast from among the exiled cards).
// Under IR primary the Effect Program claimed their "As many times as you choose, you
// may ..." clause and queued a generic Yes/No option_choice instead:
//   - Lim-Dul's Vault showed Yes/No with no cards to reorder (no LIM_DULS_VAULT step).
//   - Dance with Calamity showed the generic Yes/No *and* its dedicated prompt.
// Route these spells to their dedicated prompts instead of the Effect Program.

import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { ResolutionStepType } from '../resolution/index.js';
import { uid } from '../utils.js';
import { debug } from '../../utils/debug.js';
import { queueResolveTopOfStackPrompt } from './resolutionPromptEvents.js';
import { tryQueueRecordedRevealKindPrompt } from './recordedRevealKindChoice.js';
import { isDanceWithCalamitySpell, isLimDulsVaultSpell } from './oracleIrSpellLegacySpellShapeUtils.js';

export interface DedicatedPromptSpellParams {
  readonly controller: PlayerID;
  readonly spellName: string;
  readonly oracleText: string;
  readonly effectiveCard?: any;
  readonly card?: any;
  readonly sourceImage?: string;
  readonly sourceItem?: any;
}

/**
 * Returns true when the spell was routed to its dedicated prompt (caller reports handled).
 * Dance with Calamity: the legacy resolution path queues its dedicated prompt (and shuffles)
 * once IR reports handled, so only the Effect Program Yes/No is suppressed here.
 * Lim-Dul's Vault: its dedicated prompt is queued here, because the legacy library-top
 * handler is skipped once IR owns the spell.
 */
export function tryRouteDedicatedPromptSpellBeforeEffectProgram(
  ctx: GameContext,
  params: DedicatedPromptSpellParams,
): boolean {
  const name = String(params.spellName || '');
  const oracleTextLower = String(params.oracleText || '').toLowerCase();

  if (isDanceWithCalamitySpell(name, oracleTextLower)) {
    debug(2, '[oracleIR] ' + name + ': dedicated Dance with Calamity prompt owns the exile loop; skipping Effect Program');
    return true;
  }

  // A land/nonland choice recorded at cast time is honored rather than asked again.
  if (tryQueueRecordedRevealKindPrompt(ctx, params)) return true;

  if (!isLimDulsVaultSpell(name, oracleTextLower)) return false;

  const controller = params.controller;
  const state = (ctx as any).state || {};
  const effectiveCard = params.effectiveCard || params.card || {};
  const currentLife = Number(state.life?.[controller] ?? state.startingLife ?? 40);
  const effectId = uid('lim_duls_vault');
  const lib = (ctx as any).libraries?.get?.(controller) || state.zones?.[controller]?.library || [];
  const actualCount = Math.min(5, Array.isArray(lib) ? lib.length : 0);
  if (actualCount > 0) {
    const cards = lib.slice(0, actualCount).map((card: any) => ({
      id: card.id,
      name: card.name,
      type_line: card.type_line,
      oracle_text: card.oracle_text,
      image_uris: card.image_uris,
      imageUrl: card.image_uris?.normal || card.image_uris?.small,
      mana_cost: card.mana_cost,
      cmc: card.cmc,
    }));
    queueResolveTopOfStackPrompt(ctx, {
      type: ResolutionStepType.LIM_DULS_VAULT,
      playerId: controller as PlayerID,
      description: "Lim-Dul's Vault: Reorder these cards, then either pay 1 life to put them on the bottom or keep them as your final five.",
      mandatory: true,
      sourceId: effectId,
      sourceName: effectiveCard.name || name || "Lim-Dul's Vault",
      sourceImage: effectiveCard.image_uris?.normal || effectiveCard.image_uris?.small || params.sourceImage,
      cards,
      effectId,
      currentLife,
      totalLifePaid: 0,
    } as any);
    debug(2, '[oracleIR] ' + name + " queued dedicated Lim-Dul's Vault prompt instead of Effect Program");
  }
  return true;
}
