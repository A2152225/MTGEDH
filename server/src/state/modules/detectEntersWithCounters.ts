/**
 * Detect "enters with counters" patterns from a card's oracle text.
 */
export function detectEntersWithCounters(card: any, wasKicked?: boolean): Record<string, number> {
  const counters: Record<string, number> = {};
  if (!card) return counters;

  const rawName = String(card.name || '').trim().toLowerCase();
  let oracleText = (card.oracle_text || '').toLowerCase();
  // Normalize self-references by name ("Polukranos enters with...") to ~ (CR 201.5).
  for (const nm of [rawName, rawName.split(',')[0].trim()]) {
    if (nm.length >= 3) oracleText = oracleText.split(nm).join('~');
  }
  const typeLine = (card.type_line || '').toLowerCase();
  const castWithAbility = String((card as any)?.castWithAbility || '').trim().toLowerCase();

  const counterPattern = /(?:~|this (?:creature|land|artifact|enchantment|permanent|vehicle|planeswalker))\s+(?:enters|comes into play)(?: the battlefield)? with (\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s*([+\-\d\/]+|\w+)\s*counters?\s*(?:on it)?/gi;

  const matchedRanges = new Set<string>();
  let match;
  counterPattern.lastIndex = 0;
  while ((match = counterPattern.exec(oracleText)) !== null) {
    // A cast-trigger outcome supplies the entire amount, including zero.
    if (/^\s*for each\b[^.\n]*\bthis way\b/.test(oracleText.slice(counterPattern.lastIndex))) continue;
    const matchKey = `${match.index}-${match[0].length}`;
    if (matchedRanges.has(matchKey)) continue;
    matchedRanges.add(matchKey);

    const countStr = match[1].toLowerCase();
    const counterType = match[2].trim();

    const wordToNum: Record<string, number> = {
      a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
      six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
        thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
    };
    const count = wordToNum[countStr] !== undefined ? wordToNum[countStr] : parseInt(countStr, 10);

    if (!isNaN(count) && count > 0) {
      counters[counterType] = (counters[counterType] || 0) + count;
    }
  }

  if (castWithAbility === 'escape') {
    const escapeCounterPattern = /(?:~|this creature|it)\s+escapes?\s+with\s+(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s*([+\-\d\/]+|\w+)\s*counters?\s*(?:on it)?/gi;
    escapeCounterPattern.lastIndex = 0;
    // CR 702.138c: "escapes with ... instead" replaces the normal entry counters.
    if (/escapes?\s+with[^.]*\binstead\b/i.test(oracleText)) {
      for (const k of Object.keys(counters)) delete counters[k];
    }
    while ((match = escapeCounterPattern.exec(oracleText)) !== null) {
      const countStr = match[1].toLowerCase();
      const counterType = match[2].trim();

      const wordToNum: Record<string, number> = {
        a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
        six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
        thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
      };
      const count = wordToNum[countStr] !== undefined ? wordToNum[countStr] : parseInt(countStr, 10);

      if (!isNaN(count) && count > 0) {
        counters[counterType] = (counters[counterType] || 0) + count;
      }
    }
  }

  if (typeLine.includes('saga') && !/\bread ahead\b/i.test(oracleText)) {
    counters.lore = (counters.lore || 0) + 1;
  }

  const fadeMatch = oracleText.match(/\bfading\s+(\d+)/i);
  if (fadeMatch) counters.fade = Number(fadeMatch[1]);
  const vanishingMatch = oracleText.match(/\bvanishing\s+(\d+)/i);
  if (vanishingMatch) counters.time = Number(vanishingMatch[1]);
  if (/\bravenous\b/i.test(oracleText)) {
    const x = Number((card as any).xValue ?? (card as any).x ?? 0);
    if (x > 0) counters['+1/+1'] = (counters['+1/+1'] || 0) + x;
  }

  const modularMatch = oracleText.match(/modular\s+(\d+)/i);
  if (modularMatch) {
    const n = parseInt(modularMatch[1], 10);
    if (!isNaN(n) && n > 0) {
      counters['+1/+1'] = (counters['+1/+1'] || 0) + n;
    }
  }

  // Fabricate (CR 702.123) is a triggered ETB choice, not an enters-with-counters effect.
  // Counters are applied only if the player chooses that mode via FABRICATE_CHOICE.

  if (oracleText.includes('unleash')) {
    counters['+1/+1'] = (counters['+1/+1'] || 0) + 1;
  }

  if (wasKicked) {
    const kickedPattern = /was kicked[^.]*enters(?: the battlefield)? with (\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s*([+\-\d\/]+|\w+)\s*counters?/i;
    const kickedMatch = oracleText.match(kickedPattern);
    if (kickedMatch) {
      const wordToNum: Record<string, number> = {
        a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
        six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
      };
      const countStr = kickedMatch[1].toLowerCase();
      const count = wordToNum[countStr] !== undefined ? wordToNum[countStr] : parseInt(countStr, 10);
      if (!isNaN(count) && count > 0) {
        const counterType = kickedMatch[2].trim();
        counters[counterType] = (counters[counterType] || 0) + count;
      }
    }
  }

  return counters;
}
