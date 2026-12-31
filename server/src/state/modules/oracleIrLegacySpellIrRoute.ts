// Fully IR-wired spell families that legacy mode (ORACLE_IR_SPELL_PRIMARY=0) drops in whole or part,
// resolved through the same IR path production uses:
//  - effects scaled by the {S} spent to cast the spell (the legacy modal path also loses the
//    instruction that follows the modes of Blood on the Snow);
//  - "Regenerate ..." spells, which the uncategorized fallback prefilter does not admit.
//  - "Destroy target <permanent>. ... deals N damage to each ...": the single legacy opcode keeps
//    only one half and can take its target filter from the untargeted damage clause.
// Public: isLegacySpellRoutedToOracleIr, isDestroyThenMassDamageSpell.
import { isOracleIrSpellPrimaryEnabled } from './oracleIrFeatureFlags.js';
import { isSpellEffectFullyIrWired } from './oracleIrSpellLegacyRouting.js';

const DESTROY_THEN_MASS_DAMAGE_RE = /^destroy target (?:nonbasic )?(?:land|artifact|enchantment|creature|planeswalker)\.\s+[^.\n]+? deals? (?:\d+|x) damage to each [^.\n]+\.?$/i;

export function isDestroyThenMassDamageSpell(oracleText: string): boolean {
  return DESTROY_THEN_MASS_DAMAGE_RE.test(String(oracleText || '').replace(/\([^)]*\)/g, ' ').trim());
}

export function isLegacySpellRoutedToOracleIr(oracleText: string, spellName: string): boolean {
  if (isOracleIrSpellPrimaryEnabled()) return false;
  const text = String(oracleText || '').trim();
  if (!/(?:\{s\}|snow mana) spent to cast this spell/i.test(text) && !/^regenerate (?:each|all|every)\b/i.test(text)
    && !isDestroyThenMassDamageSpell(text)
    && !/^target (?:player|opponent) untaps\b/i.test(text)
    && !/\bif (?:this spell|it) was kicked,\s*(?:instead )?exile target (?:player|opponent)['’]s graveyard/i.test(text)
    && !/\bprevent the next \d+ damage that would be dealt this turn to any number of targets,\s*divided as you choose\b/i.test(text)
    && !/\bsimultaneously untap all tapped (?:creatures|lands|artifacts|permanents)/i.test(text)
    && !/\bchoose up to x\b[\s\S]*\bphase out\b/i.test(text)
    && !/\bif (?:this spell|it) was(?:n't| not)? kicked\b/i.test(text)
    && !/\bif\b[^\n]*?,\s*instead\b[^\n]*?\bdeals?\s+(?:\d+|x)\s+damage\s+to\s+that\s+(?:permanent or player|player or permanent)\b/i.test(text)
    && !/\bif\b[^\n]*?,\s*choose a colou?r\b[\s\S]*\bchosen colou?r\b/i.test(text)
    && !/^attach target (?:aura|equipment)\b/i.test(text)) return false;
  return isSpellEffectFullyIrWired(text, spellName);
}
