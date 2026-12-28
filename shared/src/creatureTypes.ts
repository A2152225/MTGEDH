/**
 * creatureTypes.ts
 * 
 * Complete list of official Magic: The Gathering creature types.
 * Based on the Comprehensive Rules 205.3m.
 * 
 * Used for cards like Kindred Discovery, Coat of Arms, and other 
 * effects that require choosing a creature type.
 */

// Full list of creature types from CR 205.3m (2026-11-06), kept in alphabetical order
// so the type picker shows Klingon with the other K types. Extra printed types still
// on cards (Cephalid, Naga, Viashino) stay selectable.
export const CREATURE_TYPES = [
  'Advisor', 'Aenar', 'Aetherborn', 'Alien', 'Ally', 'Andorian', 'Android', 'Angel', 'Antelope', 'Ape', 'Archer', 'Archon', 'Armadillo', 'Army', 'Artificer', 'Assassin', 'Assembly-Worker', 'Astartes', 'Atog', 'Aurochs', 'Avatar', 'Azra',
  'Badger', 'Bajoran', 'Balloon', 'Barbarian', 'Bard', 'Basilisk', 'Bat', 'Bear', 'Beast', 'Beaver', 'Beeble', 'Beholder', 'Berserker', 'Betazoid', 'Bird', 'Bison', 'Blinkmoth', 'Boar', 'Bolian', 'Borg', 'Brikar', 'Bringer', 'Brushwagg',
  "C'tan", 'Caitian', 'Camarid', 'Camel', 'Capybara', 'Cardassian', 'Caribou', 'Carrier', 'Cat', 'Centaur', 'Cephalid', 'Child', 'Chimera', 'Citizen', 'Cleric', 'Clown', 'Cockatrice', 'Construct', 'Coward', 'Coyote', 'Crab', 'Crocodile', 'Custodes', 'Cyberman', 'Cyclops',
  'Dalek', 'Dauthi', 'Demigod', 'Demon', 'Denobulan', 'Deserter', 'Detective', 'Devil', 'Dinosaur', 'Djinn', 'Doctor', 'Dog', 'Dragon', 'Drake', 'Dreadnought', 'Drix', 'Drone', 'Druid', 'Dryad', 'Dwarf',
  'Echidna', 'Edosian', 'Efreet', 'Egg', 'El-Aurian', 'Elder', 'Eldrazi', 'Elemental', 'Elephant', 'Elf', 'Elk', 'Employee', 'Eternal', 'Excalbian', 'Eye',
  'Faerie', 'Ferengi', 'Ferret', 'Fish', 'Flagbearer', 'Fox', 'Fractal', 'Frog', 'Fungus',
  'Gamer', 'Gamma', 'Gargoyle', 'Germ', 'Giant', 'Giraffe', 'Gith', 'Glimmer', 'Gnoll', 'Gnome', 'Goat', 'Goblin', 'God', 'Golem', 'Gorgon', 'Gorn', 'Graveborn', 'Gremlin', 'Griffin', 'Guest',
  'Hag', 'Halfling', 'Hamster', 'Harpy', 'Hedgehog', 'Hellion', 'Hero', 'Hippo', 'Hippogriff', 'Hirogen', 'Homarid', 'Homunculus', 'Horror', 'Horse', 'Human', 'Hydra', 'Hyena',
  'Illusion', 'Illyrian', 'Imp', 'Incarnation', 'Inhuman', 'Inkling', 'Inquisitor', 'Insect',
  'Jackal', 'Jellyfish', "Jem'Hadar", 'Juggernaut',
  'Kangaroo', 'Kavu', 'Kelpien', 'Kirin', 'Kithkin', 'Klingon', 'Knight', 'Kobold', 'Kor', 'Kraken', 'Kree', 'Kwejian',
  'Lamia', 'Lammasu', 'Lanthanite', 'Leech', 'Lemur', 'Leviathan', 'Lhurgoyf', 'Licid', 'Lizard', 'Llama', 'Lobster',
  'Manticore', 'Masticore', 'Medusan', 'Melkotian', 'Mercenary', 'Merfolk', 'Metathran', 'Minion', 'Minotaur', 'Mite', 'Mole', 'Monger', 'Mongoose', 'Monk', 'Monkey', 'Moogle', 'Moonfolk', 'Mount', 'Mouse', 'Mutant', 'Myr', 'Mystic',
  "Na'kuhl", 'Naga', 'Nautilus', 'Necron', 'Nephilim', 'Nightmare', 'Nightstalker', 'Ninja', 'Noble', 'Noggle', 'Nomad', 'Nymph',
  'Ocampa', 'Octopus', 'Officer', 'Ogre', 'Ooze', 'Orb', 'Orc', 'Orgg', 'Orion', 'Otter', 'Ouphe', 'Ox', 'Oyster',
  'Pangolin', 'Peasant', 'Pegasus', 'Pentavite', 'Performer', 'Pest', 'Phelddagrif', 'Phoenix', 'Phyrexian', 'Pilot', 'Pincher', 'Pirate', 'Plant', 'Platypus', 'Porcupine', 'Possum', 'Praetor', 'Primarch', 'Prism', 'Processor',
  'Q', 'Qu',
  'Rabbit', 'Raccoon', 'Ranger', 'Rat', 'Rebel', 'Reflection', 'Rhino', 'Rigger', 'Robot', 'Rogue', 'Romulan',
  'Sable', 'Salamander', 'Samurai', 'Sand', 'Saproling', 'Satyr', 'Scarecrow', 'Scientist', 'Scion', 'Scorpion', 'Scout', 'Sculpture', 'Seal', 'Serf', 'Serpent', 'Servo', 'Shade', 'Shaman', 'Shapeshifter', 'Shark', 'Sheep', "Shi'ar", 'Siren', 'Skeleton', 'Skrull', 'Skunk', 'Slith', 'Sliver', 'Sloth', 'Slug', 'Snail', 'Snake', 'Soldier', 'Soltari', 'Sorcerer', 'Spawn', 'Specter', 'Spellshaper', 'Sphinx', 'Spider', 'Spike', 'Spirit', 'Splinter', 'Sponge', 'Spy', 'Squid', 'Squirrel', 'Starfish', 'Surrakar', 'Survivor', 'Symbiote', 'Synth',
  'Talaxian', 'Talosian', 'Tamarian', 'Tellarite', 'Tentacle', 'Tetravite', 'Thalakos', 'Tholian', 'Thopter', 'Thrull', 'Tiefling', 'Time Lord', 'Tosk', 'Toy', 'Treefolk', 'Tribble', 'Trill', 'Trilobite', 'Triskelavite', 'Troll', 'Turtle', 'Tyranid',
  'Unicorn', 'Utrom',
  'Vampire', 'Varmint', "Vau-N'Akat", 'Vedalken', 'Viashino', 'Villain', 'Volver', 'Vorta', 'Vulcan',
  'Wall', 'Walrus', 'Warlock', 'Warrior', 'Weasel', 'Weird', 'Werewolf', 'Whale', 'Wizard', 'Wolf', 'Wolverine', 'Wombat', 'Worm', 'Wraith', 'Wurm',
  'Xindi',
  'Yeti',
  'Zombie', 'Zubera',
] as const;

export type CreatureType = typeof CREATURE_TYPES[number];

/**
 * Check if a string is a valid creature type
 */
export function isValidCreatureType(type: string): type is CreatureType {
  return CREATURE_TYPES.includes(type as CreatureType);
}

/** Case-insensitive creature-type check (oracle text is usually lowercase). */
export function isCreatureTypeWord(word: string): boolean {
  const lower = String(word || '').trim().toLowerCase();
  if (!lower) return false;
  return CREATURE_TYPES.some((type) => type.toLowerCase() === lower);
}

/**
 * Lowercase creature type, singularized ("Goblins" → "goblin", "Elves" → "elf").
 * Leaves already-valid types that end in s (Pegasus) unchanged.
 */
const IRREGULAR_CREATURE_TYPE_PLURALS: Record<string, string> = {
  elves: 'elf',
  dwarves: 'dwarf',
  mice: 'mouse',
  wolves: 'wolf',
  oxen: 'ox',
  allies: 'ally',
  heroes: 'hero',
  // B56: Thurid / Princess Twilight Sparkle subtype-list lords.
  pegasi: 'pegasus',
};

export function normalizeCreatureTypeWord(word: string): string | null {
  const lower = String(word || '').trim().toLowerCase();
  if (!lower) return null;
  if (isCreatureTypeWord(lower)) return lower;
  const irregular = IRREGULAR_CREATURE_TYPE_PLURALS[lower];
  if (irregular && isCreatureTypeWord(irregular)) return irregular;
  if (lower.endsWith('ves') && lower.length > 4) {
    const fForm = `${lower.slice(0, -3)}f`;
    if (isCreatureTypeWord(fForm)) return fForm;
  }
  if (lower.endsWith('s') && lower.length > 2) {
    const singular = lower.slice(0, -1);
    if (isCreatureTypeWord(singular)) return singular;
  }
  return null;
}

/**
 * Search creature types by partial match
 */
export function searchCreatureTypes(query: string): CreatureType[] {
  if (!query || query.length === 0) {
    return [...CREATURE_TYPES];
  }
  
  const lowerQuery = query.toLowerCase();
  return CREATURE_TYPES.filter(type => 
    type.toLowerCase().includes(lowerQuery)
  );
}

/**
 * Get creature types that start with a letter
 */
export function getCreatureTypesByLetter(letter: string): CreatureType[] {
  const upperLetter = letter.toUpperCase();
  return CREATURE_TYPES.filter(type => type.startsWith(upperLetter));
}

/**
 * Check if a card/permanent has a specific creature type.
 * This correctly handles:
 * - Creatures with the type in their type line (e.g., "Creature — Merfolk Wizard")
 * - Tribal/Kindred cards with the type (e.g., "Tribal Enchantment — Merfolk", "Kindred Instant — Goblin")
 * - Changelings (have all creature types via oracle text or type line)
 * - Cards with "all creature types" or "is every creature type" effects
 * 
 * @param typeLine - The card's type line (e.g., "Creature — Merfolk Wizard")
 * @param oracleText - The card's oracle text (used to detect changeling)
 * @param creatureType - The creature type to check for (case-insensitive)
 * @returns true if the card has the specified creature type
 */
export function cardHasCreatureType(
  typeLine: string | undefined | null,
  oracleText: string | undefined | null,
  creatureType: string
): boolean {
  if (!typeLine) return false;
  
  const typeLineLower = typeLine.toLowerCase();
  const oracleTextLower = (oracleText || "").toLowerCase();
  const creatureTypeLower = creatureType.toLowerCase();
  
  // Check for changeling (has all creature types)
  // Rule 702.73: "Changeling" means "This object is every creature type."
  if (oracleTextLower.includes("changeling") || typeLineLower.includes("changeling")) {
    return true;
  }
  
  // Check for "all creature types" or "is every creature type" effects
  if (oracleTextLower.includes("all creature types") || 
      oracleTextLower.includes("is every creature type") ||
      oracleTextLower.includes("has all creature types")) {
    return true;
  }
  
  // Check if the type line contains the creature type after the em-dash
  // This works for:
  // - "Creature — Merfolk Wizard"
  // - "Tribal Enchantment — Merfolk"
  // - "Kindred Instant — Goblin"
  // - "Legendary Creature — Merfolk Wizard"
  
  // Find the dash separator (could be em-dash, en-dash, or hyphen)
  const dashIndex = findDashIndex(typeLineLower);
  
  if (dashIndex !== -1) {
    // Get the subtypes portion (after the dash)
    const subtypesPortion = typeLineLower.slice(dashIndex + 1).trim();
    // Split by spaces and check if any word matches the creature type
    const subtypes = subtypesPortion.split(/\s+/);
    if (subtypes.some(subtype => subtype === creatureTypeLower)) {
      return true;
    }
  }
  
  return false;
}

/**
 * Helper function to find the dash separator in a type line.
 * Checks for em-dash, en-dash, or hyphen.
 */
function findDashIndex(typeLine: string): number {
  const emDash = typeLine.indexOf("—");
  if (emDash !== -1) return emDash;
  
  const enDash = typeLine.indexOf("–");
  if (enDash !== -1) return enDash;
  
  return typeLine.indexOf("-");
}

/**
 * Extract all creature types from a card's type line.
 * Handles Tribal/Kindred cards and returns an empty array for non-creature cards
 * that don't have a tribal component.
 * 
 * @param typeLine - The card's type line
 * @param oracleText - The card's oracle text (for changeling detection)
 * @returns Array of creature types found on the card
 */
export function extractCreatureTypes(
  typeLine: string | undefined | null,
  oracleText?: string | undefined | null
): string[] {
  if (!typeLine) return [];
  
  const typeLineLower = typeLine.toLowerCase();
  const oracleTextLower = (oracleText || "").toLowerCase();
  
  // Check if this card could have creature types
  const hasCreatureTypes = typeLineLower.includes("creature") || 
                           typeLineLower.includes("tribal") ||
                           typeLineLower.includes("kindred");
  
  if (!hasCreatureTypes) return [];
  
  // For changelings, return all creature types
  if (oracleTextLower.includes("changeling") || 
      typeLineLower.includes("changeling") ||
      oracleTextLower.includes("all creature types") ||
      oracleTextLower.includes("is every creature type")) {
    return [...CREATURE_TYPES];
  }
  
  // Find the dash separator using the shared helper
  const dashIndex = findDashIndex(typeLine);
  
  if (dashIndex === -1) return [];
  
  // Get the subtypes portion and split by spaces
  const subtypesPortion = typeLine.slice(dashIndex + 1).trim();
  const words = subtypesPortion.split(/\s+/);

  // Filter to only valid creature types.
  const directMatches = words.filter(word =>
    CREATURE_TYPES.some(ct => ct.toLowerCase() === word.toLowerCase())
  );

  if (directMatches.length > 0) {
    return directMatches;
  }

  // Fallback for subtype-bearing noncreature type lines where punctuation or
  // unusual separators survive splitting poorly in upstream data.
  return CREATURE_TYPES.filter(creatureType => {
    const lowerType = creatureType.toLowerCase();
    return new RegExp(`(^|[^a-z])${lowerType.toLowerCase()}([^a-z]|$)`, 'i').test(typeLineLower);
  });
}

/**
 * Check if a permanent gains the chosen creature type as an intrinsic type
 * (Roaming Throne, Adaptive Automaton, etc.) — not cards like Cavern of Souls
 * that choose a type for other effects only.
 */
export function permanentAddsChosenCreatureTypeToSelf(
  permanent: { chosenCreatureType?: string; card?: { oracle_text?: string; chosenCreatureType?: string }; oracle_text?: string } | null | undefined,
): boolean {
  const chosen = String(
    permanent?.chosenCreatureType || permanent?.card?.chosenCreatureType || '',
  ).trim().toLowerCase();
  if (!chosen) return false;

  const oracle = String(permanent?.oracle_text || permanent?.card?.oracle_text || '').toLowerCase();
  return /\bis the chosen type\b/.test(oracle) || /\bbecomes the chosen type\b/.test(oracle);
}

/**
 * Check if a permanent (battlefield object) has a specific creature type.
 * Convenience wrapper for cardHasCreatureType that works with permanent objects.
 * 
 * Also checks for `chosenCreatureType` property on the permanent, which is set
 * by cards like Roaming Throne that let you choose a creature type on ETB
 * and become that type in addition to their other types.
 * 
 * @param permanent - A battlefield permanent with a card property
 * @param creatureType - The creature type to check for
 * @returns true if the permanent has the specified creature type
 */
export function permanentHasCreatureType(
  permanent: { card?: { type_line?: string; oracle_text?: string }; chosenCreatureType?: string } | null | undefined,
  creatureType: string
): boolean {
  if (!permanent?.card) return false;
  
  const permAny = permanent as any;

  // Roaming Throne-style: chosen type counts as an additional creature type.
  if (permanentAddsChosenCreatureTypeToSelf(permanent)) {
    const chosen = String(permAny.chosenCreatureType || permAny.card?.chosenCreatureType || '').trim();
    if (chosen && chosen.toLowerCase() === creatureType.toLowerCase()) {
      return true;
    }
  }
  
  // Also check for grantedCreatureTypes array (for other type-granting effects)
  if (Array.isArray(permAny.grantedCreatureTypes)) {
    if (permAny.grantedCreatureTypes.some((t: string) => 
      t.toLowerCase() === creatureType.toLowerCase()
    )) {
      return true;
    }
  }

  // Continuous and one-shot type grants (Angelic Destiny, amass, animation).
  const wanted = creatureType.toLowerCase();
  const extraTypeLists = [
    permAny.continuousTypeAdditions,
    permAny.typeAdditions,
    permAny.addedTypes,
  ];
  for (const list of extraTypeLists) {
    if (!Array.isArray(list)) continue;
    if (list.some((entry: unknown) => String(entry || '').trim().toLowerCase() === wanted)) {
      return true;
    }
  }
  
  return cardHasCreatureType(
    permanent.card.type_line,
    permanent.card.oracle_text,
    creatureType
  );
}

/**
 * Find all permanents controlled by a player that have a specific creature type.
 * Includes Tribal cards, Kindred cards, and Changelings.
 * 
 * @param battlefield - Array of battlefield permanents
 * @param playerId - The controller to filter by
 * @param creatureType - The creature type to filter by
 * @param untappedOnly - If true, only return untapped permanents (for cost payment)
 * @returns Array of permanents matching the criteria
 */
export function findPermanentsWithCreatureType(
  battlefield: any[],
  playerId: string,
  creatureType: string,
  untappedOnly: boolean = false
): any[] {
  return battlefield.filter((perm: any) => {
    if (!perm || perm.controller !== playerId) return false;
    if (untappedOnly && perm.tapped) return false;
    return permanentHasCreatureType(perm, creatureType);
  });
}

export default CREATURE_TYPES;
