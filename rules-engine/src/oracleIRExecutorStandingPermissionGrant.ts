// rules-engine/src/oracleIRExecutorStandingPermissionGrant.ts
// Origin parent: oracleIRExecutorMainLoop.ts (optional-step gate).
//
// "You may play that card for as long as it remains exiled" (Praetor's Grasp, Hoarding Broodlord),
// "Until end of turn, you may cast creature spells from among them" (Feral Encounter): the "may" is the
// permission itself, used later at the player's discretion. Granting it involves no choice during
// resolution, so the executor applies it rather than deferring it as an optional step. Permissions that
// only last during resolution ("you may cast that card now") stay optional so a cast prompt is queued.
//
// Public entry symbols: isStandingPermissionGrantStep

import type { OracleEffectStep } from './oracleIR';

export function isStandingPermissionGrantStep(step: OracleEffectStep): boolean {
  const kind = String((step as any)?.kind || '');
  if (kind !== 'grant_exile_permission' && kind !== 'grant_graveyard_permission') return false;
  const duration = String((step as any)?.duration || '').trim();
  const objectText = String((step as any)?.what?.text || (step as any)?.what?.raw || '').trim().toLowerCase();
  if (duration === 'during_resolution' && /\b(?:this turn|until end of turn)$/.test(objectText)) return true;
  return duration.length > 0 && duration !== 'during_resolution';
}
