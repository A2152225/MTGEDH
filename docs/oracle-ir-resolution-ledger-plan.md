# Resolution ledger: from step snapshots to typed bindings

Baseline: `full_1211` at `7c33b589` (32,643 cards; 30,227 ok). The sweep found
747 distinct failing cards with target/selector, choice, amount or condition gaps.
These are overlapping candidates, not projected fixes. See
[the sweep process](bug-hunting-process.md) and [the snapshot migration](oracle-ir-step-ledger-migration.md).

## Current handoff

Phases 1–2 are live for mandatory, unqualified multi-count and X sacrifices.
`oracleIRResolutionSlots.ts` holds JSON-safe inputs; snapshot consumers share
`readStepSubjects`. `oracleIrSacrificeChoiceFrame.ts` collects one player's
answer at a time. The final answer resumes the original step and its tail
in one IR pass. Single fixed picks, optional and qualified selectors, and
defending-player prompts retain their existing paths.

`resolveTopOfStackPrompt` stores the frame, pending slots and ledger.
`oracleIrObjectChoiceResolve` clears exactly one prompt. Only committed
objects emit `effectProgramZoneMove`; `moveResolvedInstantOrSorcery` records
the spell's destination. Undo keeps the answer and its automatic events
together. See `oracle-ir-sacrifice-frame.replay.integration.test.ts` for
four-seat reload, invalid responses, undo/re-answer and exile replacement.

December 12 comparison: all 13 reproduced sacrifice loops went from `stuck`
to `ok`. The fixed 500-card control was unchanged (477 ok, 21 noop, 2 skipped).
These are harness outcomes, not a new corpus baseline or proof of every clause.
At that checkpoint Gluttonous Hellkite used the announced X, but the sweep
still recorded an `add_counter` gap: two sacrifices produced two counters instead of four.

Phase 3: `oracleIrStackAnnouncement.ts` binds the selected positions, controller
groups, zones, available battlefield entry timestamps and damage assignments.
Spell resolution checks legality before effects; a missing position does not
donate its share. Copies have their own frame and keep shares by position when
retargeted. Spell and activation contexts bind paid X, mana, counter removal,
sacrifices and discards from existing stack evidence. A self-cast trigger keeps
the originating `castStackItemId` and paid inputs but not the spell's targets.

`castSpell`, `activateBattlefieldAbility` and copy retarget answers restore
announcement evidence. For additional spell costs `castSpellContinuation`
debits counters; the final `castSpell` only records the amount. For battlefield
activations `activateBattlefieldAbility` debits them. Do not emit a second
`updateCounters` for either payment. The separate tutor path still uses
`updateCounters`. `battlefieldPermanentPatch` saves marked damage and
source attribution. Undo of `moveResolvedInstantOrSorcery` also rolls back the
preceding tagged IR mutations. See `oracle-ir-announcement.replay.integration.test.ts`
and `divided-damage-pay-x-life.request-cast.integration.test.ts` for partial and
total illegality, copies, re-entry, reload, undo and resolving again.
`slots_phase3_final500` matched the phase 2 control (477 ok, 21 noop, 2 skipped;
no changed verdicts). These checks exercise correctness within existing verdicts.

Scope: controller groups and divided damage, not a full per-clause target
compiler. Re-entry detection uses a permanent's real entry stamp when available;
unstamped and nonbattlefield objects still depend on their IDs and zones.

Phase 4, first outcome family: `sacrificeStepResult` snapshots each candidate
before the batch moves and writes `sacrificed` subjects only for objects that
left. A redirected destination counts; a deferred object still on the field
does not. The committed list replaces proposed subjects, including for `[]`.
An absent or mismatched bound result is not a zero or a paid cost.
`oracleIROutcomeQuantity.ts` resolves counts, totals, greatest/least traits
and multipliers from the bound step for life, damage, draws, tokens and counters.
The existing owner/controller filters refer to the object before the move.

Self-cast entry instructions write `setStackEntryCounters` with the resulting
counter map on the exact originating spell, not on a card or a matching copy.
If the spell has gone, the sacrifices still happen. Final entry uses the saved
stack item on `resolveTopOfStack`; modifiers run at entry, not at the trigger.
The frame owns its tail exclusively. Neither priority passing nor replay may
run it as a second compound continuation. A prompt is not evidence of entry
or an obsolete pre-cast target. See `oracleIROutcomeQuantity.test.ts` and
`oracle-ir-sacrifice-frame.replay.integration.test.ts` for zero, partial
commit, redirected deaths, same-name spells, reload, undo and re-answering.

`slots_phase4_cohort` retained 13/13 ok. Gluttonous Hellkite now has four
counters for two sacrifices with no `add_counter` gap. The forced seven-object
test records 14 on the stack and 28 on entry with Doubling Season, including
after reload. `slots_phase4_final500` matched all 500 phase 3 verdicts (477 ok,
21 noop, 2 skipped). This is a correctness gain within an existing `ok`.

Phase 4b: ordinary destroy and mill steps now publish `destroyed` and `milled`
subjects. Destruction uses pre-move characteristics, counting tokens but not
indestructible, regenerated or still-present objects. Mill records actual cards
per owner. "Milled" and "put into a graveyard" differ when exile replaces entry.
`effectProgramZoneMove` records committed removals; `mill` carries the actual
count and card IDs when available. Do not use a discard alias as proof of mill.

`scalarOutcomes` is a JSON-safe record keyed by step index on execution context
and result, not a game-wide "last amount". Damage uses the handler's dealt
amount after prevention; life uses the signed `adjustLife` changes per player.
A reversed gain contributes zero gain. An explicitly bound missing outcome
is a gap, not zero. Counted sacrifice prompts save these records across answers.
`setDamagePreventionEffects` snapshots changed shields in direct IR and Effect
Program runs; removing the event restores spent shields on reload. Player
selections in IR Effect Programs use `oracleIrObjectChoiceResolve` before
automatic mutations so a completed prompt does not reappear on reload.
See `oracleIRCommittedOutcomes.test.ts`, `oracle-ir-sacrifice-frame.replay.integration.test.ts`
and `player-counters-life.replay.integration.test.ts`.

`slots_phase4b_final12` retained 12/12 ok against `slots_phase4b_before`.
`slots_phase4b_final500` matched all 500 phase 4a verdicts (477 ok, 21 noop,
2 skipped). The ten initial failing engine cases distinguish behaviors the
sweep missed, e.g. two opponents taking two damage apiece after prevention
produce a gain of four even after an intervening loss of one. These are
correctness fixes, not an increase in measured corpus coverage.

Phase 5a: `full_1211` had 121 cards with phase text matching the selected
mill, destruction, sacrifice, life and damage "this way" phrases. Of these,
32 contained an `if` before a reference, 22 recorded prompts and 10 had a
non-ok matching phase. These sets overlap; a match isn't a diagnosed failure.

Effect Program now carries earlier committed subjects and scalar results in
`oracleIR:committedOutcomes`. A cursor identifies the producing command; the
original clause and branch ordinals decide which results a later command can
read. A child sees its parent prefix, not a completed sibling's results.
`flattenOracleResolutionSteps` offsets local indices when joining parsed
fragments into a single resolution. The predicate and its consequence can
read different producers. Simple presence/absence predicates share direct IR's
type, pre-move controller, damage and life readers. Empty is not missing.

`resolveTopOfStackPrompt` saves the lowered program and private bindings
beside the public queue snapshot for outcome-bearing continuations. Restore
uses the replayed board and saved cursor, even when the trigger has left
the stack. No new event type. Player answers use `oracleIrObjectChoiceResolve`;
`mill` and `adjustLife` remain authoritative. See `effectProgramResolutionLedger.test.ts`
and `effect-program-outcomes.replay.integration.test.ts` for the command,
reload, negative saver and undo cases. Three broader `effectProgram.test.ts`
failures (static grant, deterministic draw and clash lowering) also reproduce
against `7c33b589`.

Verification: 65 engine and 69 server tests passed, plus workspace typechecks.
`slots_phase5a_scoped12` retained 12/12 ok against `slots_phase5a_before`.
`slots_phase5a_scoped500` matched every phase 4b verdict (477 ok, 21 noop,
2 skipped). The sweep missed wrong amounts and unresumable prompts; the
behavior tests are the evidence for these fixes, not a coverage increase.

Phase 5b (harness, not engine): the dies-trigger phase ignored the swept card
in the diff taken after the trigger started resolving. Its baseline already
has the card in the graveyard, so "return it to hand/battlefield" compared equal.
`runAction` now takes `resolveIgnoreCardIds`; the death phase passes `[]`.
Of the 165 cards whose death phase was `noop` in `full_1211`, 50 became `ok`,
none regressed (`harness_death_noop165`). Those 50 are measurement fixes, not engine changes.

Of the 113 still failing, about 70 are silent noops where the fixture has no
counters or kicker, so "if it had a counter" is correctly false. The rest is a
long tail. Across the whole baseline, `unsupported_condition_clause` is 97
card and shape pairs in 87 distinct shapes; the largest cluster has 3.
Last-known-information conditions on the dying object (Princess Yue, Nine-Lives
Familiar, Unstoppable Slasher, Otherworldly Escort, Wave of Rats) are real gaps,
about 25 cards. They need a predicate over the committed subject's
last-known types and counters, not new card handlers. Seeding fixture counters
and kicker in the sweep would convert the silent noops into real verdicts.

Phase 5c: the sweep's death phase now seeds the counters a dies line reads
(`sweepBoardDyingCounterSeeds.ts`; negative forms like "had no counters" stay
unseeded). That exposed real engine gaps, and two were fixed:

1. `oracleIRExecutorConditionalStepSourceLastKnown.ts` evaluates "if it had
   [no] <kind> counters" and "if it was/wasn't a <type>" against
   `ctx.sourceLastKnownPermanent`. It defers for a live source and for state
   the snapshot lacks (equipped, enchanted, attacking, token, colors).
   Gunner Conscript ("if it was equipped") is still open for that reason.
2. A reload lost "return it to the battlefield": the step text is only `it`, so
   `buildMoveZoneReplayMutations` found no source zone and saved nothing, while the
   sweep still reported ok. It now falls back to each moved card's pre-move `zone`
   when that differs from the destination, and saves `effectProgramZoneMove`.
   `dies-trigger-last-known-condition.replay.integration.test.ts` failed before
   this (stack and graveyard unchanged after replay) and passes now.

Of the 163 death-noop cards, 62 are ok (50 from 5b, 12 from 5c), none
regressed (`lki_death163`); the fixed 500 is unchanged at 477 ok, 21 noop,
2 skipped (`lki_final500`). The sweep doesn't reload, so the second fix is
evidenced by the replay test, not the verdicts. Other cards with
this move shape (hand, exile or library "return it") may have had the same
silent loss; they take the same fallback but are not individually tested.

Still open from this probe: "X is the number of counters on it" for token
amounts (Mister Gutsy, Unwilling Vessel), damage-dealt-this-turn LKI (Tangled
Colony), "each creature that has a +1/+1 counter" selectors (Slurrk) and
"each legendary creature" targets (Aerith). `tests/death-trigger.graveyard-return`
"Perigee Beckoner" fails with these two changes disabled, so they didn't cause it.

Phase 5d (reload audit): `OUTCOME_SWEEP_REPLAY=1` replays each phase's saved
events into a fresh game and diffs it against the live board (`sweepReplayAudit.ts`).
On the fixed 500 it first showed 116 of 760 phases diverging (`replay_sample500`).
Cause one, fixed: `exile`, bounce and `move_zone` steps removed permanents
without saving them, because their results name no permanent ids. The main
loop now compares the battlefield before and after a step and, only when the
collector produced nothing, saves each departed card's committed destination
as `effectProgramZoneMove` (`oracleIRReplayBattlefieldDepartures.ts`,
`committedRemoval: 'move'`; destroy/sacrifice use the same net). Wander Off,
Hoodwink, Void Snare and Caustic Rain moved from diverged to ok;
`oracle-ir-battlefield-departure.replay.integration.test.ts` fails for both
cases without it. The 500 audit then read 113 diverging (`replay_sample500b`).
Existing IR suite: 45 failures with these three engine changes disabled, 42
with them on; none new.

Still diverging on a reload, not fixed (counts are phases in the 500 sample):
- Attached Aura after its host leaves (about 34 phases). The creature now
  replays, but the sweep-seeded Aura stays; live moves it with a state-based
  action. Unverified whether play recovers at the next SBA pass.
- Look at the top N, put a card in hand (about 16), cycling (5) and "exile
  the top card" (4): the library-to-hand/exile result isn't rebuilt.
- Permanent patches: transform and "becomes" (about 18).
- Electric Eel's activated "deals 1 damage to you" (live 38, replay 39).
- Death phase (7) is harness noise: the kill itself writes no event.

Phase 5e (library / hand / graveyard / exile): three more reload losses,
found by the same audit, fixed and tested
(`oracle-ir-zone-departure.replay.integration.test.ts`, which fails with each
saver off):
- Cycling's draw shifted the library by hand when the ability resolved, so a
  reload lost the drawn card. It now goes through `drawCards`, which saves a
  `drawCards` event (and so also sees draw replacements and draw triggers).
- Look-at-top prompts ("Look at the top three, put one in hand, rest on the
  bottom": Oath of Nissa, Recruitment Officer) queued their prompt without
  `persistLibrarySearchResolve`, so the answer saved nothing. The look-choose
  and look-select steps now set it. The apply handler also skips a card
  already in hand, so a zone move saved first is not doubled.
- Steps that move cards between library, hand, graveyard and exile without
  naming them (Farsight Ritual's "put two into your hand, rest on the
  bottom", Mystic Forge's "exile the top card", Grisly Salvage) saved nothing.
  `oracleIRReplayZoneDepartures.ts` now diffs those zones around any step that
  reported no mutations and saves each moved card as `effectProgramZoneMove`
  plus the final library order when the rest was reordered. Step handlers
  rewrite zones in place, so the main loop copies the zones before each step
  (`snapshotZonesBeforeStep`); comparing the `before` GameState does not work.

The 500 audit went from 112 diverging phases (`replay_sample500b`) to 83
(`replay_sample500d`). Left: Aura after its host leaves (about 40 phases,
no state-based-action pass runs after replay; unverified in live play),
"becomes"/transform patches (about 18), graveyard and hand order that differs
only in position, Electric Eel's self-damage, and the death phase (the sweep
kills the card without an event). `OUTCOME_SWEEP_REPLAY_DETAIL=1` with
`OUTCOME_SWEEP_REPLAY_DETAIL_FILE=<path>` appends the live and replayed card ids of
each differing zone.

Phase 5f (Aura after its host leaves): confirmed real. Live play runs
`runSBA` after every stack resolution; replayed `resolveTopOfStack` only pops,
so a reload left the orphaned Aura on the battlefield until some later
resolution. `replayPostStateBasedActions.ts` now runs `runSBA` once at the
end of `replay` / `replayAsync` (still `isReplaying`, so it saves no events and
queues no prompts). Test: `replay-orphaned-aura.state-based.integration.test.ts`
(fails with the call off). The 500 audit: 83 -> 56 diverging phases
(`replay_sample500e`). Full server suite: 55 failing tests in 35 files, the
same 55 with this session's edits switched off, so none are from Phases 5e/5f.

Phase 5g (arrivals, becomes, direct ability writes, modal spells): new tokens and
cards put onto the battlefield from another zone are saved by the same net
(`oracleIRReplayZoneDepartures.ts`, `collectBattlefieldArrivals`). The patch whitelist
(`BATTLEFIELD_PERMANENT_REPLAY_PATCH_FIELDS`) now holds the "becomes" fields
(types, subtypes, colors, power/toughness, monstrous). Monstrosity, outlast and adapt wrote
counters and flags straight onto the permanent with no event;
`stackResolveAbilityDirectMutationPersistence.ts` wraps them in the same counter and patch diff the
IR pass uses. `choose_mode` ran the chosen mode in a nested run and dropped that run's replay
mutations, so every modal spell (Heliod's Intervention, Rith's Charm, Purphoros's Intervention)
lost its effect on reload; it now returns them and the main loop absorbs them. A move to the
library from the battlefield with no permanent id is found by card id on replay, and "top or
bottom" saves as top, the same as live. Tests: `ability-direct-mutation.replay.integration.test.ts`,
`oracleIRChooseModeReplayMutations.test.ts` (both fail with the fix off). The 500 audit: 56 -> 49
(`replay_sample500i`); server and rules-engine failures unchanged (3 in the replay filter, 45 in the
rules-engine IR filter).

Phase 5h (immediate target-selection actions): the modal ETB trigger was never the problem.
After the player picks the target, `tryHandleTargetSelectionImmediateBattlefieldAction`
(`targetSelectionImmediateBattlefieldActions.ts`) runs the legacy `step.action` branches
(`destroy_artifact_enchantment`, `destroy_target_creature_or_planeswalker`,
`sacrifice_selected_permanents`, `pw_lukka_exile_upgrade`, `champion_exile`) straight against the board with no event.
`persistingImmediateBattlefieldAction` (same module as the Phase 5g wrapper) snapshots the zones
before the action and saves the committed departures and arrivals after it, with the net the IR main loop
uses. Hivespine Wolverine, Aura Shards and Sinuous Vermin now replay clean; the 500 audit is at 43 diverging phases
(`replay_sample500j`). The same three replay-filter failures remain.

Phase 5i (state-based actions after abilities): the live game was the wrong side. `tryDispatchResolvedStackItem`
returned from activated and triggered abilities without a state-based action check (only spells ran
`finalizeResolveTopOfStackAfterEffects`), so a creature sacrificed or bounced by an ability left its Aura on
the battlefield until some later spell resolved, while a reload's end-of-replay SBA removed it. The dispatcher
now runs `runStateBasedActionsAfterAbilityResolution` (skipped while the effect's own choice is still queued).
That cleared Alexi, False Floor, High Market, Priest of Forgotten Gods, Razorfin Abolisher and Stadium Headliner
(41 diverging phases, `replay_sample500k`). It also exposed fixtures that relied on the missing check: equip-copy
creatures without printed power/toughness died, and Fervent Paincaster's 1/1 target died to its 1 damage;
the fixtures now use 2/2. The full server suite showed 59 failures with the change (55 baseline plus those four tests); after the
fixture fixes the four pass and the replay/undo/exert/equip filters show only the three known failures
(the full suite was not re-run). Test:
`ability-direct-mutation.replay.integration.test.ts` (fails with the call off).

Phase 5j (zone-move cluster): the departure net now also saves cards that land in a library (placement `bottom`,
or `top` for "top or bottom"; a shuffle event for each library entered), and `readZone` reads a player's own zone
array first because `readPlayerZoneCards` falls back to stale `state.zones` when that array is empty. Owners come from
the player actually holding the card (Withered Wretch, unstamped graveyard cards). Battlefield-source removal falls
back from the permanent id to the card id (Guidance Failure, Rebel Informer), and a library-search arrival is not
applied twice (Monster Manual). The sweep's detail log now includes the saved event payloads. 500 audit: 31 cards
diverging (`replay_sample500m`); replay/undo/exert/equip filters still show only the three known failures.
Tests: two new cases in `oracle-ir-zone-departure.replay.integration.test.ts` (each fails with its fix off).

Phase 5k (entered-with state): a permanent put onto the battlefield by a zone move was rebuilt from its card alone, so
lands "returned tapped", a manifested (face-down 2/2) card and printed-stat overrides came back untapped, face-up or
unset after a reload. `oracleIRReplayArrivalState.ts` saves the arrived permanent's `tapped`, face-down flags and card
stub, base/printed P/T and attach target as `arrivalPermanent` on the `effectProgramZoneMove` (both the generic
move-zone collector and the arrival net use it); `putCardFromHandOntoBattlefield` and `createToken` carry `tapped`.
The permanent patch whitelist gained `attachedTo`, `isAura`, `enchantTarget`, and replaying a `type_line` patch
writes the card's type line too (type checks read the card; Aquitect's Will, Cloudform). The sweep detail log now prints each permanent's signature parts when it differs.
500 audit: 23 cards diverging (`replay_sample500n`, was 31); the three known replay-filter failures are unchanged and
rules-engine `oracleIR`+`effectProgram` is still at its 45-failure baseline. Tests:
`oracle-ir-arrival-state.replay.integration.test.ts` (4 tests, each fails with its saver off).

Phase 5l (mana paid from available sources): `payManaCostWithAvailableSources` taps lands (or sacrifices self-sacrifice
sources) directly and saved nothing; of its ~15 callers only a few wrote their own `tappedPermanents`, so "unless
pays", cumulative upkeep, attack costs, plot/turn-face-up variants and the like came back with untapped lands after a
reload. The helper itself now appends `manaSourcePaymentTap` (`manaSourcePaymentPersistence.ts`, finds the game by state
identity; appendEvent is already a no-op while replaying) and `refundGenericManaPayment` saves the untaps, so every
caller is covered. Replay applies it in `applyEventPermanentKeywordEvents.ts`; undo treats it as a mutation tail.
Callers that also save their own tap list (sacrificeUnlessPayChoice, plot) now tap twice, which is idempotent.
Test: `mana-source-payment.replay.integration.test.ts` (tap and refund; each fails with its saver off). Pool mana a
payment leaves over is still not saved (pools empty at end of step).

Phase 5m (keyword spell copies): the audit's duplicate graveyard card was a live rules bug. `addCopy` in
`keywordSituation/keywordAbilityGapRules.ts` (storm, replicate, gravestorm) pushed copies with `isCopy` but the same card
object, so resolution (which keys off `card.ceaseOnResolution`) moved each copy into the graveyard as a second copy of the
card id. The copy now carries its own card with `ceaseOnResolution` / `ceaseOnCounter` and no cast-from zone (CR 707.10);
Pyromatics and Leap of Flame replay clean. Test: `spell-copy-keyword-cease.replay.integration.test.ts` (fails without the
fix; expects graveyard once plus `ceased`).

Phase 5n (triage of the 55 failing server tests): a clean `git worktree` of `HEAD` (junctioned `node_modules`, copied
`card-lookup.sqlite*`, hard-linked `oracle-cards.jsonl` / `AtomicCards.json`) shows 49 of the 55 already fail at `HEAD`.
Only one was ours (a source-grep guardrail still naming `shouldFizzleStackSpellForMissingTargets`; the preface now calls
`legalStackSpellTargets`). Fixed along the way:
- Counter distribution: `queueNoDeterministicTargetSelectionPromptsFromOracleIRResult` treated the "distribute N counters
  among up to two target creatures" gap as a missing target and replaced the distribution prompt with a target prompt. Gaps
  that carry `distributionTargetIds` already have their targets and are now skipped (4 tests).
- Storm / replicate / gravestorm copies were lost on reload: `applyOnCastKeywordsAfterSpellStacked` is live-only, and
  `addCopy` only pushed to the in-memory stack. Each copy now appends `onCastKeywordCopy` (reason `Keyword`, existing replay
  handler) and queues the per-copy retarget prompt through the now-exported `queueSpellCopyRetargetChoice`.
  `shattering-spree-replicate.integration.test.ts` replays the saved log and expects both copies and both open prompts.
- `trigger-tap-untap-ir`: "Tap target creature" now goes through the generic IR target prompt; the test asserts that.
- Our own regressions found by the HEAD comparison on the rules-engine filter: a simple sacrifice result must not set
  `count` (it hijacked "that much" in Captain Rex Nebula); only the counted-choice path does. The main loop's ledger flush
  stays the single place that tracks applied kinds and honors `skipLedgerFlush`.
- Graveyard-target triggers (Emeria, Mirko, Keeper of the Dead, mutate return, death-trigger returns) were not stale tests.
  When the intervening-if subject was the trigger's own source (or the text had its own "target ..." with no pronoun for the
  entering creature), `resolveTriggerTargetBinding` bound that source as a chosen object / `targetPermanentId`. The move-zone
  step then saw a declared target that was not in the graveyard and silently skipped. `shouldBindEnteringCreatureAsChosenObject`
  and the binding now leave the source unbound while the effect still declares an unchosen target. Also deduped
  `targetFilterRequiredTypeWords`.
- Tymna: accepting "you may pay X life" now pays and draws in one step (X is already known), so the test no longer expects
  a second pay-life prompt.
- Perigee Beckoner: `parseBareTriggerEffectFragmentSteps` trims the closing quote and period, so a granted quoted trigger
  (`gains "When this creature dies, ...."`) reached the residual-grant parsers unterminated and became a plain
  `grant_temporary_ability` with a stray quote. Those texts now skip the bare fragment and use the full parse
  (`grant_temporary_dies_trigger`).
- Second sweep of the pre-existing failures (server suite went from 40 failing to 0 failing in the files listed below; the
  rules-engine filter went from 44 to 32 failing, 0 regressions):
  - Mindskinner prevent-and-mill: the mill ran against the executor's state copy and was overwritten by the post-IR zone
    sync. `drainPendingOpponentDamageMills` (`oracleIrTransitionPipeline.ts`) now runs the mills after the state swap,
    mirrors library/graveyard into the executor player rows, and appends a `mill` event (`oracleIrReplayMutation`) per
    player with the milled card ids. `millSpecifiedPlayers` reports `cardIds`. Replay test:
    `mindskinner-damage-replacement.replay.integration.test.ts` (failed before the saver existed).
  - Where-X: `shareSentenceWhereXDefinitions` is sentence-aware and the late pass only copies a donor's definition into
    steps from the same sentence (`stripWhereXDuration`, `sentencesOf`, `sentenceIndexOf`).
  - Self-reference aliases: keyword-action openers (`fateseal`, `scry`, `mill`, ...) are stop words; the lowercase guard no
    longer applies to the head of a comma name, because the engine lowercases trigger text ("on grakmaw", "narset's power").
  - Win-if-cast-same-name (`expandWinIfCastSameNameThisGameAbilities`) absorbs the trailing gain-life into the else branch.
  - Printed ripple (`printedRippleOnCastDescriptions`), Harmless Offering (player + permanent target binding), venture
    double advance (`venturedByTriggerBridge`), chosen-type draw ran twice (legacy block removed), firebending mana added
    twice (`redManaInPool` delta), Moment's Peace / Triskelion test expectations.
  - Deepfathom Echo: an Effect Program never queued the "become a copy of another creature you control" selection because
    the executor only records the temporary effect. `queueSelfCopyFromControlledCreatureChoicePromptsFromOracleIRResult`
    queues it (called from `applyOracleIRStepsOnServer` and from `bridgeOracleIrEffectProgramRunEvents`). The phase-2 test
    now answers the explore and the may prompts, which is the real order.
  - Corpus canary: the audit fixture now stacks a creature spell for "Counter target creature spell" so Essence Backlash
    executes instead of reporting `owned_unexecuted`.

- Third sweep (rules-engine filter 32 to 0 failing; full rules-engine and server suites exit 0):
  - Self-reference aliases: more keyword-action stop words (`clash`, `vote`, `learn`, ...); a printed short name after a
    determiner (`a Food`, `this Equipment`) is a type word, never this object; comma-head exemption from the lowercase
    guard; `token(s)` guard.
  - `normalizeClauseForParse` drops an unbalanced trailing quote left by splitting a quoted ability
    (`... you gain 2 life."` no longer yields an unknown amount `2 life."`).
  - `stripReminderParentheticals` no longer lifts a token-type reminder into a create that sits inside a granted quoted
    ability (`createTokenStemIsInsideQuote`), which produced nested quotes and broke the dies-trigger grant.
  - `splitConservativeGainLifeCommaListClause` splits `Gain 3 life, draw three cards, and ~ deals ...`.
  - Executor: discard of a bound pronoun target (`that card`) matches any chosen hand card; `Searched card put` ignores a
    card still in the library (Animal Magnetism); `any number of` sacrifice from bound ids reports its count so
    `that many` resolves; declared-but-illegal graveyard targets are skipped (`impossible_action`) instead of reported as
    applied; `x is the number of creatures attacking you` reads the `attacking` player id; `named <printed name>` in the
    Dragon's Approach cost; `Destroy any number of target planeswalkers` now uses the generic destroy path (the special
    handler exiled them, so the destroyed-this-way count never existed).
  - Audit fixture: look-select-top corridors choose the first K looked-at cards.

The rules-engine filter has no remaining failures at the end of this sweep.

Still open from the audit: seven death-phase
cards where the harness kills a permanent without an event, order-only graveyard/hand diffs (Improvised Club, Grisly
Salvage, Vessel of Nascency), Amphin Mutineer, Censor, Electric Eel; transform
(`transformed` plus the face swap), Licid, readAhead fields, Cloudform, Electric Eel
self-damage, order-only graveyard/hand diffs, the death-phase harness noise.

Next: pick one of the remaining families above and the 40 pre-existing failing server tests (Phase 5n); then
re-measure the remaining death/etb noops and the LKI amount family above. Keep per-object iterations distinct from aggregate quantities. This
slice does not replace all `last*` readers or implement missing `else`
lowering, repetitions or unrelated optional prompt paths.

Separate parser control: `oracle-ir-trigger-compound-effect-program.integration.test.ts`
has three failures reproduced with `7c33b589` sources. Color → mana parses
as `player_choice, unknown` (the live mana case passes); `Fateseal 2.` parses
as `grant_static_ability`, so its opponent prompt never opens. Resolve parser
classification before attributing these to continuation or ledger failures.

## Contract

- One frame per resolving stack object or independent triggered effect, not one per
  card name, source permanent or game. Copies inherit announced inputs as required
  but own their subsequent answers and results. Give nested branches/repetitions
  distinct paths; resume the original frame and absolute step, not local index 0.
- Separate **targets** (announced groups, checked again for legality), **costs**
  (paid inputs and last-known information), **choices** (step, group, choosing
  player), and **results** (what actually happened after prevention/replacement).
  Object identity must distinguish an object leaving and returning. Never infer
  that something happened merely because it was selected.
- Missing, pending, answered with `[]`, and answered with objects are distinct.
  Validate against the specific prompt before binding. An identical retry must
  not apply the action twice. Preserve selection order and group boundaries.
- Use the existing `StepLedger` for snapshots; do not make a second object store.
  Observations (look/scry/reveal) are not committed zone changes. A missing result
  is not evidence of zero. Preserve legacy reader defaults during migration.
- Events remain authoritative. Persist the scoped continuation with its existing
  prompt/answer events, not a shared global map. Verify new replay and undo;
  pre-migration saves are out of scope. No backfill or old-save adapter required.
  Never rerun committed effects on replay or leak hidden choices into public views.

## Delivery sequence and gates

1. **Typed slot foundation.** Add scoped, serializable input bindings with explicit
   answer state, and a typed view of existing step snapshots. Route current
   "this way" reads through that view. Test isolation, multiple groups and players,
   empty answers, retries, filtered aggregates, and fresh ledger round trips.
   No game-state, verdict or event format change in this phase.
2. **First vertical slice: multi-sacrifice.** Reproduce the 13 `target_selection`
   loops in `full_1211`. Inspect `oracleIRExecutorBattlefieldSacrificeWhat.ts`
   (pooled candidates), `oracleIrServerResumeAndChoiceApply.ts` (first chooser)
   and `oracleIRExecutorBattlefieldSacrificeSteps.ts` (multi-pick returns choice
   even after selection). Scope the frame to the prompt chain. In active-player
   order collect each affected player's legal choices, bounded by availability.
   Keep the board intact until all required answers arrive, then commit
   simultaneously and resume the tail once. Test 0/1/many candidates, multiple
   players, protection, stale answers, replacements, and sacrifice counts.
   Persist pending answers and resulting zone changes; prove live/replayed state
   and open prompts match both mid-choice and at completion, including a negative
   check with the saver disabled.
3. **Targets and paid costs.** Bind grouped targets at announcement, preserve
   distribution and object identity, and recheck legality at resolution. Bind
   paid X, mana, removed counters and sacrificed/discarded cost snapshots.
   Test partial/all illegal targets, copies with retargeting, and a zone round trip.
4. **Outcome and quantity references.** Extend existing `ThisWayReference`
   bindings and evaluator with explicit output roles, actual amounts, per-player
   filters and arithmetic. Migrate counts and traits across damage, life, draw
   and tokens. Test a replacement, an intervening unrelated step and a zero result.
5. **Continuation and condition migration.** Share bindings across direct IR and
   Effect Program. Move choice bridges and predicates in measured families.
   Keep mandatory-step checks; retire `last*` and `chosenObjectIds` readers only
   after equivalence tests and fresh replay/undo checks.

For every behavior change: probe the failing family first, assert outcomes on
the IR-primary live path, replay saved events into a fresh seeded game, run
workspace typechecks and the fixed 500-card sample comparison. Investigate
every newly broken card. Before promoting a new baseline, run self-play and
a full comparison against `full_1211` in a new directory. Report improvements
to the harness separately from improvements to card behavior.
