// AM-33: card images for the unless-action-cost object picker.
// The server follow-up OPTION_CHOICE (unlessActionCostSelection: true, see
// server/src/socket/resolution-handlers/unlessActionCostChoiceHandler.ts queueSelection) sends options
// { id, label: name, description: name } with no image. Look the object up in the client view
// (battlefield permanents, or hand / graveyard / exile cards) and attach the existing thumbnail fields
// that OptionChoiceModal already renders (imageUrl / previewCard).

import type { OptionChoiceOption } from '../components/OptionChoiceModal';

type Found = { obj: any; zone: 'battlefield' | 'hand' | 'graveyard' | 'exile' };

const ZONE_LABEL: Record<Found['zone'], string> = {
  battlefield: 'On the battlefield',
  hand: 'In your hand',
  graveyard: 'In your graveyard',
  exile: 'In exile',
};

function findObject(view: any, id: string): Found | undefined {
  if (!view || !id) return undefined;
  const battlefield: any[] = Array.isArray(view.battlefield) ? view.battlefield : [];
  const perm = battlefield.find((p) => String(p?.id || '') === id);
  if (perm) return { obj: perm, zone: 'battlefield' };
  const zones = view.zones && typeof view.zones === 'object' ? view.zones : {};
  for (const ownerId of Object.keys(zones)) {
    for (const zone of ['hand', 'graveyard', 'exile'] as const) {
      const list = zones[ownerId]?.[zone];
      if (!Array.isArray(list)) continue;
      const card = list.find((c: any) => String(c?.id || '') === id);
      if (card) return { obj: card, zone };
    }
  }
  return undefined;
}

function cardOf(obj: any): any {
  return obj?.card && typeof obj.card === 'object' ? obj.card : obj;
}

function imageOf(obj: any): string | undefined {
  const card = cardOf(obj);
  const faces = card?.card_faces || obj?.card_faces;
  const faceImg = Array.isArray(faces) ? faces.find((f: any) => f?.image_uris?.normal || f?.image_uris?.small)?.image_uris : undefined;
  const url = obj?.imageUrl || card?.imageUrl || card?.image_uris?.normal || card?.image_uris?.small
    || faceImg?.normal || faceImg?.small;
  return url ? String(url) : undefined;
}

/** Adds thumbnails (and a zone note) to unless-cost selection options; other OPTION_CHOICE steps unchanged. */
export function decorateUnlessActionCostSelectionOptions(
  step: Record<string, unknown>,
  options: OptionChoiceOption[],
  view: any,
): OptionChoiceOption[] {
  if (!step || (step as any).unlessActionCostSelection !== true || !Array.isArray(options)) return options;
  return options.map((option) => {
    if (!option || option.imageUrl || option.previewCard) return option;
    const found = findObject(view, String(option.id || ''));
    if (!found) return option;
    const card = cardOf(found.obj);
    const imageUrl = imageOf(found.obj);
    const name = String(card?.name || found.obj?.name || option.cardName || option.label || '');
    const zoneNote = ZONE_LABEL[found.zone];
    const description = !option.description || option.description === option.label ? zoneNote : option.description;
    return {
      ...option,
      ...(imageUrl ? { imageUrl } : {}),
      cardName: option.cardName || name,
      description,
      previewCard: {
        name,
        type_line: card?.type_line,
        layout: card?.layout,
        image_uris: card?.image_uris || (imageUrl ? { small: imageUrl, normal: imageUrl } : undefined),
        card_faces: card?.card_faces,
      },
    };
  });
}
