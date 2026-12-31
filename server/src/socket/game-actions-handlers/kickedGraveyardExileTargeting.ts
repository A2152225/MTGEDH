// CR 601.2b-c: kicker is announced before targets. Only the active branch of a replacing
// graveyard-exile instruction chooses targets.
export function kickedGraveyardExileTargetingText(oracleText: string, kicked: boolean): string {
  const text = String(oracleText || '');
  const pattern = /([^.!?\n]+\.)\s*if (?:this spell|it) was kicked,\s*(?:instead exile target (player|opponent)['’]s graveyard|exile target (player|opponent)['’]s graveyard instead)\./i;
  return text.replace(pattern, (_all, base: string, a: string, b: string) =>
    kicked ? "Exile target " + (a || b).toLowerCase() + "'s graveyard." : base);
}
