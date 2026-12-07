/**
 * "Choose exactly two creatures you control" and similar mid-resolution
 * picks (not on-cast targeting). Used by Effect Program and the server
 * prompt queue so the same count/filter is applied in both modes.
 */

export type ChooseExactlyNPermanentChoice = {
  readonly count: number;
  readonly permanentKind: 'creature' | 'permanent';
  readonly youControl: boolean;
};

const COUNT_WORDS: Readonly<Record<string, number>> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

export function parseChooseExactlyNPermanentChoice(raw: string): ChooseExactlyNPermanentChoice | null {
  const normalized = String(raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  const match = normalized.match(
    /^choose exactly (two|three|four|five|six|seven|eight|nine|ten|\d+) (?:target )?(creatures|creature cards|permanents)( you control)?$/,
  );
  if (!match) return null;
  const count = COUNT_WORDS[String(match[1] || '')] ?? Number(match[1]);
  if (!Number.isFinite(count) || count < 1) return null;
  return {
    count,
    permanentKind: /^creature/i.test(String(match[2] || '')) ? 'creature' : 'permanent',
    youControl: Boolean(match[3]),
  };
}

export function listChooseExactlyNPermanentOptions(
  state: { readonly battlefield?: readonly any[] },
  controllerId: string,
  choice: ChooseExactlyNPermanentChoice,
): readonly { id: string; label: string; description: string }[] {
  return (((state as any).battlefield || []) as any[])
    .filter((permanent) => {
      const permanentId = String(permanent?.id || '').trim();
      if (!permanentId) return false;
      if (choice.youControl && String(permanent?.controller || '').trim() !== controllerId) return false;
      if (choice.permanentKind === 'creature') {
        const typeLine = String(permanent?.card?.type_line || permanent?.type_line || '').toLowerCase();
        if (!typeLine.includes('creature')) return false;
      }
      return true;
    })
    .map((permanent) => {
      const id = String(permanent?.id || '').trim();
      const name = String(permanent?.card?.name || permanent?.name || id);
      return {
        id,
        label: name,
        description: String(permanent?.card?.type_line || permanent?.type_line || 'Permanent'),
      };
    });
}
