/**
 * CR 701.55: the named player faces the villainous choice.
 * "For each of them, that creature's controller faces a villainous choice"
 * is one choice per bound creature, made by that creature's controller.
 */

export type VillainousChoiceWho = 'that_creatures_controller' | 'you';

export interface VillainousChoiceChooserMeta {
  readonly perTarget?: true;
  readonly who?: VillainousChoiceWho;
}

export function villainousChoiceChooserMeta(chooserText: string): VillainousChoiceChooserMeta {
  const text = String(chooserText || '').trim();
  if (!text) return {};
  const perTargetPhrase = /\bfor each of them\b/i.test(text);
  const controllerFaces = /\b(?:that creature's|its) controller\b/i.test(text);
  if (controllerFaces) {
    return { who: 'that_creatures_controller', perTarget: true };
  }
  if (perTargetPhrase) {
    return { perTarget: true };
  }
  return {};
}
