// Optional prompts that come up while a spell or ability is resolving follow the rules and get no
// Cancel button (only "Choose none" and Confirm). Cast-time and activation-time prompts keep Cancel.
// Public: isResolutionTimeOptionalStep.

export function isResolutionTimeOptionalStep(step: Record<string, unknown> | null | undefined): boolean {
  if (!step || typeof step !== 'object') return false;
  // Server resolutionTimeOptionalChoice.ts: min-0 target_selection steps raised while resolving.
  if (step.resolutionTimeChoice === true) return true;
  // Keeper prompts ("Choose up to one creature. Destroy the rest.", Duneblast):
  // server oracleIrServerKeeperChoicePrompts.ts sets oracleIrKeeperChoice: true.
  if (step.oracleIrKeeperChoice === true) return true;
  // cancellable: false is sent with resolutionTimeChoice; as a fallback only honour it on min-0
  // target_selection steps so mandatory prompts keep their current Cancel behaviour.
  if (step.cancellable === false && String(step.type || '') === 'target_selection' && Number(step.minTargets) === 0) return true;
  return false;
}
