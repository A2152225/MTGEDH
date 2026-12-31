# Bug-hunting process

This is the current loop for finding and fixing *runtime* Magic rules bugs in MTGEDH, now that the Oracle IR census is at 100% coverage. It is written for humans and for future agents. Update this page when the process changes.

Official code lives in the repo. Scratch probes, triage helpers, and patch checkers currently live under `D:\tmp\mtgpatch\` on the Windows dev machine and can be promoted into `server/scripts/` later. Robert commits; agents should not.

All commands below are from `server/` unless noted. The workspace name is `@mtgedh/server`, so the same scripts also run from the repo root as `npm --workspace @mtgedh/server run <script> -- …`.

## 1. Why 100% census coverage is not “correct”

The census answers “does a parser or registry *claim* this line?” It does not answer “does the card do the right thing in a game?”

- Statics and replacements: `npm run census:statics` (`server/scripts/static-replacement-census.ts`). It writes `docs/static-replacement-census.md` and `server/scripts/out/static-replacement-census.json`. A line is declarative-handled when `parseStaticEffectSpecsFromOraclePermanent` or `collectReplacementEffectSpecsFromState` returns a spec. Lines owned by another subsystem (cost modifiers, ETB-tapped, and so on) are “elsewhere,” not gaps. Remaining lines are `owned_but_unhandled`.
- Triggers: `npm run census:triggers` (`server/scripts/trigger-ir-census.ts`). It writes `docs/trigger-ir-census.md` and `server/scripts/out/trigger-ir-census.json`. A clause counts as IR when `parseTriggerClause` returns a condition and an effect; otherwise it is a legacy fallback.
- Both use `server/scripts/census-card-filter.ts`: Commander-legal cards by default. Pass `--include-upcoming` to also count unreleased paper cards (writes `*-upcoming.json` and leaves `docs/` alone).

As of the last documented census run (16 Nov 2026, UTC), statics/replacements were `10828` candidate lines, `3237` handled, `7591` elsewhere, `0` unhandled (`0` static | `0` replacement). Triggers were `14359 / 14359` IR (`0` legacy fallback). Console shape: `lines=10828 handled=3237 elsewhere=7591 unhandled=0 (static=0 replacement=0)`.

Runtime failures still happen because:

- Execution paths are different from parse coverage (wrong targets, costs paid in the wrong order, last-known information, X, modes, divided damage).
- Hook and handler `catch` blocks used to swallow errors (empty, log-only, or return-a-fallback), so a throw looked like a no-op. That is what the hook-failure tripwire is for.
- This repo’s server, rules-engine, and shared packages are ESM. A `require()` / `createRequire()` call throws at runtime and was easy to hide inside a swallowed catch (the 15 Nov 2026 breakage). `npm run lint` at the repo root runs `lint:require` (`node tools/ban-cjs-require.mjs`) and fails on those calls. Use static `import` only.

## 2. Hook-failure tripwire

Implementation: `shared/src/hookFailureReporter.ts`. Server code and tests should import the re-export `server/src/utils/hookFailureReporter.ts`. Rules-engine hooks import the shared module directly so they stay free of a server dependency; both share the same in-memory ring (capacity 200).

Public API: `reportHookFailure(tag, err, ctx?)`, `getHookFailures`, `getHookFailureCounts`, `resetHookFailures`, `formatHookFailuresForAssert`, `isStrictHooksEnabled`, `STRICT_HOOKS_ENV` (`MTGEDH_STRICT_HOOKS`).

When a catch used to swallow, call the reporter *before* the existing fallback, then keep the fallback:

```ts
} catch (err) {
  reportHookFailure('cast.modalModeTargetAvailability', err, {
    source: 'castModalModeTargetAvailability',
    cardName,
  });
  return modalSpellInfo;
}
```

Production gameplay is unchanged when `MTGEDH_STRICT_HOOKS` is unset: the failure is logged as `[hook-failure] tag=…` and recorded. Set `MTGEDH_STRICT_HOOKS` to `1`, `true`, `yes`, or `on` to rethrow after recording.

Checks already wired:

- Vitest: `server/tests/vitest.setup.ts` resets the ring in `beforeEach` and, in `afterEach`, fails the test if any failures were recorded. Bypass with `MTGEDH_SKIP_HOOK_FAILURE_CHECK=1` (the outcome-sweep integration test does this because the sweep classifies hook failures itself as `throw`).
- AI self-play (`npm run ai:selfplay`, `server/tests/ai-selfplay.harness.test.ts`): each game row includes `hookFailures`, and the harness asserts that list is empty.
- Oracle IR smoke (`npm run oracle-ir:smoke`, `server/scripts/soak/oracleIrSmokeCore.ts`): writes `hookFailures` into the report and sets `process.exitCode = 1` if any were recorded.
- Outcome sweep: a hook failure on a card is a `throw` with detail `hook_failure:<tag>`.

Finding sites still to convert: the scratch scanner `D:\tmp\mtgpatch\inventory_swallowed_catches.cjs` walks `server/src` and `rules-engine/src` and writes `D:\tmp\mtgpatch\swallowed_catches.txt`. A 25 Nov 2026 1:35 PM America/New_York run reported `2493` catches scanned and `2159` swallowed (empty / log-only / return-only / log-and-return / small-fallback / commented-ignore). That file is a snapshot; regenerate it after a conversion pass. Convert live hook paths first, keep the fallback, use a stable dotted tag, and add a test that goes through the live hook, not only a helper.

## 2a. Keyword situation boards

A keyword can parse and still miss its outcome. Incubate created the Incubator and dropped the +1/+1 counter. These boards check the outcome, one keyword at a time, and are safe to re-run while fixing.

From `server/`:

```powershell
npm run keyword:situations
npx vitest run tests/keyword-action-situations.unit.test.ts --pool=threads --maxWorkers=1
npx vitest run tests/keyword-ability-situations.unit.test.ts --pool=threads --maxWorkers=1
npx vitest run tests/keyword-situation-boards.unit.test.ts --pool=threads --maxWorkers=1
npx vitest run tests/keyword-combat-declaration.integration.test.ts --pool=threads --maxWorkers=1
```

`npm run keyword:situations` prints every keyword action and every keyword ability that missed its outcome. Exit code 1 means a miss. The vitest files fail if a new miss appears, or if a listed miss starts passing and is still named in `KNOWN_KEYWORD_ACTION_DEFECTS` or `KNOWN_KEYWORD_ABILITY_DEFECTS`. Remove the name when the outcome is real.

- Keyword actions (CR 701): `server/src/keywordSituation/runKeywordActionSituations.ts`, one shared board, one expected outcome per action.
- Keyword abilities (CR 702): `server/src/keywordSituation/runKeywordAbilitySituations.ts`. Abilities that already had a combat, damage, or targeting board stay on that board (`server/src/keywordSituation/keywordAbilityBoards.ts`, `server/tests/keyword-situation-boards.unit.test.ts`, `server/tests/keyword-combat-declaration.integration.test.ts`). Every other ability has a situation in `server/src/keywordSituation/keywordAbilitySituationSpecs.ts`.

`npm run executor:keyword-audit` is still the parse census. It does not answer whether the keyword did the thing.

## 2b. Oracle IR corpus canary (post-set-import & pre-sweep gate)

Code: `server/scripts/oracle-ir-corpus-canary.ts`. npm script: `oracle-ir:corpus-canary`. Output: `server/scripts/out/oracle-ir-corpus-canary.json`.

Run this as a fast **Step 0 gate** right after importing a new set or refreshing card data, and as a quick pre-flight check before starting a multi-hour outcome sweep:

```bash
# From server/ (clear any ORACLE_IR_*_PRIMARY and CARD_LOOKUP_* overrides first)
npm run oracle-ir:corpus-canary
```

It scans the full Commander corpus (~31k cards) in seconds to minutes and classifies every spell and trigger item into:

- `covered` — parsed, wired, and executed by the Oracle IR.
- `parse-unknown` — unrecognized oracle phrasing (new set mechanics or wording templates).
- `unwired` — parsed, but not routed into an active executor path.
- `owned-but-unexecuted` — claimed by an IR lane, but did not execute on the canary board.
- `wiring-mismatches` — parser/registry ownership disagrees with execution.

**Gate target:** `0` parse-unknown, `0` unwired, `0` wiring mismatches, `0` owned-but-unexecuted regressions, and all must-cover cards passing. Diff `server/scripts/out/oracle-ir-corpus-canary.json` against the previous run to turn any newly introduced patterns directly into generic oracle-pattern fix lanes before spending hours on a full outcome sweep.

**Blind spot:** The canary proves *parse, wiring, and IR execution ownership*, not live socket validation, multi-card board interactions, or client UI behavior. Keep it ahead of—never instead of—the outcome sweep and live integration tests.

## 3. Per-card outcome sweep

Code: `server/scripts/outcome-sweep/`. npm script: `sweep:outcomes`.

The sweep drives each selected Commander-legal oracle card through the real socket paths on a **minimal 2-player main-phase board** (mana, a legal target of common kinds, cards in hand / library / graveyard). For each card it attempts:

- Cast or play (lands use `playLand`; faced cards such as MDFC/split/adventure send `faceIndex: 0`).
- ETB trigger, if the text has one.
- Up to six battlefield activated abilities.
- Dies trigger, if present.
- Zone abilities from the correct zone (cycling via `activateCycling`; unearth / embalm / eternalize / scavenge / encore and some graveyard-activated lines via `activateGraveyardAbility`). Channel, ninjutsu, transmute, and similar hand abilities are recorded as skipped.

Harness seeding for planeswalkers: the sweep activates every loyalty ability of a planeswalker in printed order on the same permanent, so a later minus ability or ultimate can lack the loyalty to pay for it. Before activating a minus loyalty ability (`-N` / `-X`, accepting an ASCII hyphen, Unicode minus, en dash, or em dash), `sweepDriver.ts` calls `topUpLoyaltyForMinusAbility` in `sweepLoyaltyTopUp.ts`. If the current loyalty is below the cost plus one, it sets both `perm.counters.loyalty` and `perm.loyalty` to `|N| + 1` (or `2` for `-X`, where the sweep answers X = 1) and adds a `loyalty_topped_up:<before>-><after>` phase note. The planeswalker stays on the battlefield. Loyalty already at or above that amount is not lowered, and `+N`, `+X`, and `0` abilities are left alone. This is sweep-only setup; production gameplay is unchanged.

Harness seeding for counterspells (approved Dec 29): `sweepCounterspellLists.ts` also seeds a suitable target spell when a counterspell targets a comma-separated list of spell types, including "and/or" lists, such as Swan Song ("Counter target enchantment, instant, or sorcery spell") or Strix Serenade ("Counter target artifact, creature, or planeswalker spell"). It prefers a creature or sorcery from the list. Other target families are unchanged.

Harness seeding for subtype and graveyard effects (approved Dec 29): `sweepPatternBoardSeeds.ts` seeds additional permanents for subtype lords and grants, leaving enough creatures to observe the effect after any sacrifice cost; seeds another permanent of the named subtype for "another target <Subtype> you control" (such as a Vehicle); and seeds graveyard cards for effects referring to cards put there this turn. Those graveyard cards are moved from the battlefield through the engine's `movePermanentToGraveyard`, so the engine records their origin. These seeds are added before the action's snapshot and recorded as `pattern_seeded:` notes.

Sweep snapshot exception (approved Dec 30): `sweepSnapshot.ts` records a change to `state.additionalLandsThisTurn` as a weak `state:additionalLandsThisTurn` signal, exempting only that key from the ignored per-turn trackers.

Standing approval for sweep harness updates (Dec 30, 3:39 AM): whenever a card works in live tests but the outcome sweep cannot observe its effect, the sweep harness (`server/scripts/outcome-sweep/`) may be updated so that card and future cards with the same oracle pattern are tested properly instead of reported as false positives. Guardrails: every seed, target preference and signal is generic (matched from oracle-text patterns, never card names), and each change is verified with a targeted sweep that includes control cards, including known real failures in the same families, so real failures are not turned into passes.

Harness updates under that standing approval (Dec 30):
- Mana additions: `sweepManaAdditionSignal.ts` counts mana the engine recorded as added while a phase ran (`addManaToPool` from spell and trigger resolution, `activateManaAbility` for mana abilities) as a mana gain, shown as `mana_added:` in the phase changes. This catches enters-the-battlefield mana that is hidden by the mana paid to cast the permanent (Priest of Gix, Akki Rockspeaker) and one-for-one mana filters whose cost equals the mana added (Agent of Stromgald, Bog Initiate). Variable amounts ("for each", "equal to", X) are otherwise excluded because they can legitimately be zero; see Counted mana below.
- Friendly re-attach: `seedFriendlyAttachTarget` in `sweepFilteredBoardSeeds.ts` makes sure the actor controls two creatures when the oracle attaches an Equipment or Aura to a creature its controller controls or has Equip. `preferSweepTargets` in `sweepTargetPreferences.ts` makes a re-attach target prompt choose a legal creature other than the one the source is already attached to, so the move is visible.
- Filtered mass removal: `seedFilteredMassRemoval` in `sweepFilteredBoardSeeds.ts` seeds a matching permanent for destroy/exile-all filters by power or toughness threshold, bare subtype plurals ("destroy all Goblins", "Djinns and Efreets"), subtypes an opponent controls, Curses attached to you, and creatures with a named counter. For "power greater/less than target creature's power", a 5-power creature is seeded when needed and `preferSweepTargets` picks a low-power target (greater than) or a high-power target (less than). Seeds are placed before the action snapshot and recorded as `filtered_seeded:` / `attach_seeded:` notes.
- Life, X and discard choices: `sweepResourceChoicePreferences.ts` makes the sweep responder choose a small positive legal amount for life-payment and X-choice prompts (normally 1, within available life). When the oracle text makes an effect scale with the mana value or number of discarded cards, it prefers an offered nonland card with mana value above 0 and seeds one before the action snapshot only if a hand lacks one. Random discards and effects that need discarded lands keep their previous choices.
- Counted mana: `sweepCountedManaBoardSeeds.ts` reads "add <mana> for each <type or subtype> [you control | on the battlefield | your opponents control]" from oracle text and seeds one matching permanent before the action snapshot when none exists (`counted_mana_seeded:`). `sweepManaAdditionSignal.ts` then accepts recorded mana for that pattern only if a matching permanent existed before the action. Other variable amounts remain excluded unless their own variable terms are resolved.
- Result append retry: `sweepResultAppend.ts` appends each worker result line and retries briefly on EBUSY / EPERM / EACCES (Windows reports these while another process reads `results.<worker>.jsonl`), so a progress read no longer crashes the worker and records the in-flight card as `worker_crash` (Pheres-Band Thunderhoof in `full_1230b`).
- Library destination: `sweepSnapshot.ts` ignores the swept card's own zone moves, except when the swept card is newly in a library after the action and is not on the battlefield. That counts as a strong change (`+swept_card_from_battlefield`), so Nulltread Gargantuan putting itself on top of its library is ok. The swept card going to the graveyard or hand stays ignored.
- Untap setup: `sweepUntapBoardSeeds.ts` taps the permanents an untap effect would untap (`untap_seeded:`): a self-untap activation ("untap this creature", or "untap <source name>", when the cost has no {T}) leaves the source tapped after `readyPermanent`; "untap enchanted creature" taps the Aura's host; "untap all / each [other] <type or subtype>" taps matching permanents in the stated scope. `preferSweepTargets` also moves an untap target choice (`target_selection`, or `tap_untap_target` with action untap) from an untapped permanent to a legal tapped one.
- Kicker: `sweepKickerCastOption.ts` casts cards whose oracle text has Kicker or Multikicker (outside reminder and quoted text) through `castSpellFromHand` with `alternateCostId: 'kicker'` and `timesKicked: 1`, plus `xValue: 1` when the kicker cost contains X. `requestCastSpell` now forwards the kicker fields too, but did not forward an announced X, so the sweep keeps the combined path. A kicked permanent's own gained keywords and changed power or toughness are compared with its printed characteristics, only when the engine recorded it as kicked and its kicked entry text names that effect.
- Requirement seeds: `sweepRequirementSeeds.ts` seeds single-target power/toughness filters, taps a creature for "target tapped creature", adds qualified graveyard targets (legendary, noncreature, mana value limits), fills the graveyard to seven for Threshold, adds a creature with power N or greater for "activate only if you control", and records an earlier spell for "if you've cast another spell this turn" (`requirement_seeded:`).
- Turn history and counters: `sweepHistoryCounterSeeds.ts` seeds, from oracle patterns and before the action snapshot, life lost or gained and cards discarded this turn, permanents that entered this turn, graveyards with N or more cards, counters needed to remove or move counters, and permanents matching "mana value X" (`history_seeded:`, `counter_seeded:`). `sweepCounterMovePreferences.ts` picks a legal counter-move origin that has the counters and a different legal destination. Classification is unchanged; covered by `server/tests/sweep-am101-history-counter-seeds.integration.test.ts`.
- Full_1230d harness seeds: `sweepAm109ConditionSeeds.ts` runs before the action snapshot in the cast, activation and death phases and records `am109_seeded:` notes. From oracle patterns only, it seeds: turn history for "if you attacked this turn" (Raid, and "attacked with N or more creatures"), "if a creature died this turn" (Morbid) and "if a permanent left the battlefield under your control this turn" (Revolt, Disappear); another creature of a subtype for "if you control another <Subtype>" and "each other <Subtype> you control"; lands for "if you control two or more <basic land type>s / Gates"; a tapped creature you control for "if you control a tapped creature"; a <color> permanent, an Equipment or a Desert for those "if you control" conditions; three poison counters on an opponent for Corrupted; counters on the source for "the number of <kind> counters on this / it" and on a target for "double the number of ... counters on target ..."; a matching card on top of your library for "look at / reveal the top card of your library. If it's a <type> card"; matching untapped permanents for "tap N untapped <type> you control" costs; and missing targets (snow lands, Vehicles, subtype cards in your graveyard, "<color> permanent", "<color> or <color> creature with flying"). Negative conditions ("if you didn't attack", "if it had no time counters") are never seeded. Covered by `server/tests/sweep-am109-harness-seeds.integration.test.ts`.
- Full_1230d second-batch harness seeds: `sweepAm109bSeeds.ts` runs right after `sweepAm109ConditionSeeds.ts` in the cast, activation and death phases and records `am109_seeded:` notes. From oracle patterns only, it marks your creatures attacking for "attacking creatures you control" and one of your creatures blocking for "target blocking creature you control"; puts counters on the source for "for each <kind> counter on this / it" and "the number of +1/+1 counters on it"; and supplies missing targets ("target creature or planeswalker that's <color>", "target multicolored permanent", "target Aura attached to a land", "Enchant Wall", "Enchant snow land you control", "target face-down creature you control", "three target creature cards in your graveyard", and typed graveyard cards such as sorcery, Aura or legendary creature). It also adds your creatures for "sacrifice a <color> creature" lists, a legendary creature for "sacrifice a legendary creature", an artifact token for "sacrifice an artifact token", and gives the seeded prior spell its color for "cast another <color> spell this turn". Covered by the second describe in `server/tests/sweep-am109-harness-seeds.integration.test.ts`.
- AM-110 follow-ups: `sweepAm109bSeeds.ts` also seeds an attacking creature of the named subtype for `Attacking <Type>s` (Blood Age General) and your creatures of a named subtype for `Sacrifice a <Type> creature`, one more than the number of such costs when a card has several (Starlit Sanctum). `sweepDriver.ts` marks a card that is otherwise ok as noop (`skipped_face_up_step`) when Oracle IR telemetry reports a skipped or unwired `turn_face_up` / `turn_face_down` step whose clause is about turning a card face up or face down (Skirk Alarmist); transform and convert steps share that label and are not affected. Covered by `server/tests/sweep-am110-followups.integration.test.ts`.
- AM-111 setup seeds: `server/scripts/outcome-sweep/tsconfig.outcome-sweep.json` extends the server tsconfig and includes `scripts/outcome-sweep/*.ts`, so `npx tsc -p scripts/outcome-sweep/tsconfig.outcome-sweep.json` typechecks the sweep (the server tsconfig only includes src). `sweepAm111SetupSeeds.ts` seeds, from oracle text only: saddle N power, station threshold charge counters ("N+ |"), hand-size conditions (no cards in hand, keeping the swept card in hand; an opponent with more cards in hand), a recorded chosen creature type plus a matching card, and cast-only timing windows (step, turn and attackers). Tests: `server/tests/sweep-am111-setup-seeds.integration.test.ts`.
- AM-115 setups: `sweepAm115SetupSeeds.ts` runs after the AM-111 seeds in the cast, activation and death phases and records `am115_seeded:` notes. From oracle text only, it puts an exiled instant with flashback you own into exile for "target [exiled] card with flashback you own" (Runic Repetition, Rootcoil Creeper), puts a commander permanent you own onto the battlefield for "target commander you own" (Sanctum of Eternity), attaches the source Equipment or Aura to a creature you control for "sacrifice this Equipment/Aura: ... equipped/enchanted creature" (Wings of Hubris), and puts a matching card on top of your library for "exile the top card of your library: if the exiled card is a <kind>" (Storm Elemental). Tests: `server/tests/sweep-am115-setups.integration.test.ts`.

It classifies every **phase**, then the card gets the worst phase class (`throw` > `stuck` > `noop` > `ok` > `skipped`):

| Class | Meaning |
| --- | --- |
| `ok` | Observable state change, or a resolution-time prompt appeared. |
| `noop` | The action finished with no meaningful change (`no_state_change`). |
| `throw` | Exception, error log, hook failure, or a socket error (for example `rejected:NO_VALID_TARGETS`). |
| `stuck` | A prompt or the stack could not be resolved, the card timed out, or a worker hung. |
| `skipped` | The minimal board cannot exercise it (reason in `detail`). |

`prompt_only` is **not** a top-level class. It is an `ok` *detail* when the only evidence is a resolution prompt. `ai_builder_rejected:<stepType>:…` is a *note*: the AI resolution builder’s answer was rejected and retried with a human-style answer. That is an AI-builder bug, not automatically a card failure; `summary.txt` lists these separately.

Harness artifacts to discount before treating a failure as an engine bug:

- The bare board is missing a resource (sacrifice fodder, counters, energy, a tribal or stack target, an Aura enchant target, something already tapped).
- Effects that scale with X can look like no-ops when X resolves as 0. Activated `{X}` costs are supposed to send `xValue: 1` (`activationXValue` in `sweepZoneAbilities.ts`); the 25 Nov 2026 `full_1125` run still had `122` `X_VALUE_REQUIRED` throws, triaged as the driver not sending X on those abilities, plus a smaller set of X spells stuck at `x_value_selection`.
- “Turned face up” lines misdetected as ETB; combat / upkeep triggers listed under untested kinds and not driven; stack-only targets skipped as `needs_stack_target`.

```bash
# Hash-mixed 500-card sample (typical pre-merge check)
npm run sweep:outcomes -- --sample 500 --out D:/tmp/mtgpatch/outcome-sweep/sample500

# Full run, resumable, four workers
npm run sweep:outcomes -- --chunk 200 --workers 4 --out D:/tmp/mtgpatch/outcome-sweep/full_1125
npm run sweep:outcomes -- --chunk 200 --workers 4 --resume --out D:/tmp/mtgpatch/outcome-sweep/full_1125

# Named cards. --name is a substring match unless --exact is set.
# Comma-separated, or `|` when a name itself contains a comma.
npm run sweep:outcomes -- --name "lightning bolt,llanowar elves" --exact
npm run sweep:outcomes -- --name "Kai Winn, Faithless Leader|Opt" --exact

# Rebuild reports from existing JSONL, optionally diff two runs
npm run sweep:outcomes -- --report-only --out D:/tmp/mtgpatch/outcome-sweep/full_1125
npm run sweep:outcomes -- --report-only --out D:/tmp/mtgpatch/outcome-sweep/new_run --compare D:/tmp/mtgpatch/outcome-sweep/full_1125
```

Flags (from `sweepSelect.ts` / the CLI header): `--limit N`, `--offset N`, `--set a,b`, `--name x,y` (`--exact`), `--sample N`, `--chunk N` (default 200), `--workers K` (default 1, max 8), `--timeout MS` (per card, default 20000), `--resume`, `--report-only`, `--out DIR`, `--verbose`, `--compare PREV_DIR`. `--include-upcoming` is honored the same way as the census (`process.argv`, via `includeCardInCensus`), even though it is not stored on the parsed `SweepArgs` object. Default `--out` is `server/scripts/out/outcome-sweep`, or `$env:OUTCOME_SWEEP_DIR`. The process uses an in-memory game DB (`sweepEnv.ts`); nothing is written except the output directory. Set `OUTCOME_SWEEP_RAW_WEAK=1` to keep unfiltered weak snapshot keys on each phase for debugging. Set `OUTCOME_SWEEP_EVENTS=1` to add an `events:` note (saved event types per phase), and `OUTCOME_SWEEP_REPLAY=1` to replay each phase's saved events into a fresh game seeded with the pre-phase board; the phase then carries `replay_ok` or `replay_diverged:<strong diff keys>` (live minus replayed). `OUTCOME_SWEEP_REPLAY_DETAIL=1` plus `OUTCOME_SWEEP_REPLAY_DETAIL_FILE=<path>` appends the live and replayed card ids of every differing zone (workers do not forward stderr). Verdicts are unchanged: the sweep itself never reloads, so only this audit shows state a reload would lose. Known noise: the death phase kills the card with a direct call (no event), and the sweep seeds an Aura on target creatures, so removal of that creature shows the Aura as `perm:+` / graveyard `-1` until a state-based-action pass runs.

Official outputs in `--out`:

- `results.<worker>.jsonl` — one JSON object per card
- `summary.txt` / `summary.json` — class counts, failure kinds, oracle-pattern families, telemetry on failures, weak-only oks, skipped reasons, untested trigger kinds, AI-builder rejections
- `failures.json` — cards whose class is `noop`, `throw`, or `stuck`
- `cards.json` — the selection; `run-meta.json` — argv, elapsed ms, finish time
- With `--compare`: `compare.txt` / `compare.json`

`triage.md` and `ai_builder_bugs.md` are **not** written by the official reporter. After `full_1125` they were produced under that output directory with the scratch helpers in §5, plus manual review.

`--compare` groups (failing means `noop` / `throw` / `stuck`):

- `newly_ok` — failing before, `ok` now
- `newly_broken` — `ok` or `skipped` before, failing now (treat as a regression)
- `changed_failure` — still failing, but class or detail changed
- `unchanged_failure` — same class and detail
- `newly_skipped` — failing before, `skipped` now (often a harness change, not a fix)
- `only_prev` / `only_cur` — card present in only one run

There is a unit/integration test at `server/tests/outcome-sweep.integration.test.ts`.

## 4. Single-card probes

For a faster before/after on a handful of names, scratch probes in `D:\tmp\mtgpatch\` call the same `sweepOneCard` driver. They are not in the repo yet and could be promoted next to the official sweep.

```bash
# From a directory where tsx resolves (repo root or server/)
node --import tsx/esm D:\tmp\mtgpatch\osweep_probe2.mts "Lightning Bolt,Llanowar Elves"
node --import tsx/esm D:\tmp\mtgpatch\osweep_probe3.mts "Kai Winn, Faithless Leader|Opt"
```

`osweep_probe2.mts` prints class, phase diffs, prompts, notes, errors, and telemetry. `osweep_probe3.mts` also prints emitted socket `error` payloads (`code: message`); set `PROBE_STEPS=1` to include resolution-step outlines. Later variants (`osweep_probe4.mts` … `osweep_probe7.mts`, `osweep_probe_list.mts`) dump a pending step, filter step JSON (`PROBE_DUMP`, `PROBE_FULL`, `PROBE_CHAT`), or probe a file of names using `|` as the `--name` separator.

The probes join leftover CLI args into one `--name` string and pass `--exact`, so they inherit the official comma-vs-`|` rule: use `|` whenever a card name contains a comma.

## 5. Triage

Do not fix failures one card at a time. Group by root cause, rank by card count, and separate engine bugs from AI-builder bugs and harness artifacts.

1. Read `summary.txt`: class totals, then “Failure kinds” and “Noop / Throw / Stuck families (phase:oracle family).”
2. Skim `failures.json` or the JSONL for a family. Oracle families come from `sweepFamilies.ts` (`damage`, `sacrifice`, `fight`, `search_library`, …).
3. Scratch helpers (promote later if they stay useful):
   - `node D:\tmp\mtgpatch\osweep_triage_extract.mjs <outDir>` — heuristic split (`engine:…` vs `artifact:…` vs `probe`).
   - `node D:\tmp\mtgpatch\osweep_triage_families.mjs <outDir>` — counts named engine-candidate families (self-sacrifice-then-target, LKI dies triggers, divided damage, fight noops, X stuck, and so on).
   - `node D:\tmp\mtgpatch\osweep_ai_rejects.mjs <outDir>` — groups `INVALID_SELECTION` / `STEP_MANDATORY` by step type (feeds `ai_builder_bugs.md`).
4. Spot-check about ten cards per top family with a probe and the oracle text before declaring the family “real.”

Typical splits:

- **Engine** — hook failures, exceptions, self-sacrifice paid before targets (`PERMANENT_NOT_FOUND`), LKI (“its power”) noops, silent noops that also record Oracle IR telemetry (`all_or_nothing` / `owned_but_unhandled`), wrong target filters, missing cost support.
- **AI builder** — `ai_builder_rejected` notes, or `INVALID_SELECTION` / `STEP_MANDATORY` after a bad builder answer (card names, tap targets, Phyrexian mana, split searches, counter distribution). These builders are shared with self-play.
- **Harness / board** — missing resources, Aura with no enchant target, conditional text (kicker, raid, metalcraft) on a board that does not meet the condition, X = 0, untested trigger kinds, zone abilities the board still cannot pay.

## 6. Fix workflow

Work in parallel lanes on **non-overlapping files**: cast / targeting, activation costs, IR effects, AI builder, and UI (UI reuses existing elements; give it its own worker). Prefer a generic oracle-pattern fix that covers the family, not a one-card special case (see `.cursor/rules/oracle-ir-no-bespoke-handlers.mdc`).

Constraints that have already bitten this repo:

- TypeScript logic files must stay under **40960 bytes** on disk. Split into a new module with a descriptive name rather than growing a large file. Measure with `node tools/ts-logic-file-sizes.mjs` from the repo root. See `.cursor/rules/typescript-max-40kb-split.mdc`.
- ESM only: static `import`, never `require()`. Run `npm run lint` from the repo root before claiming a hook change is done.
- Tests must exercise the **live** hook or socket path, not only a helper.
- On the Windows checkout, agent edits go through node `.cjs` patch scripts under `D:\tmp\mtgpatch\`, delivered byte-exact (for example `[IO.File]::WriteAllBytes` from base64). After each edit, re-read the changed lines plus neighbors (`.cursor/rules/verify-edited-lines.mdc`) and run `node D:\tmp\mtgpatch\b36_check.cjs <repo-relative path>…` (flags BOM, literal PowerShell newline escape text (a backtick followed by r and a backtick followed by n), mojibake, and files over 40KB).
- Typecheck the workspace you touched (`npm run typecheck --workspace=server`, plus `shared` / `rules-engine` / `client` when those change). Run targeted Vitest **one file at a time** (`npx vitest run tests/<file>.test.ts --pool=threads --maxWorkers=1` from `server/`). Concurrent Vitest runs have caused false failures.
- Never kill Robert’s `ai-selfplay` harness or the dev servers. The usual `npm run dev` server is `dev:noreload` on port 3001; it will not pick up fixes until that process is restarted.
- Patch scripts resolve their target root through `D:\tmp\mtgpatch\repo_guard.cjs`, not the shell's working directory. A scratch run must set `$env:MTG_ROOT='D:/tmp/<scratch>/'` (the scratch tree also carries a `.mtg_scratch_root` marker), and every script prints `[repo-guard] root=...` first: check that line before trusting the run. While `D:\tmp\mtgpatch\SWEEP.lock` exists, the guard refuses writes to `D:\Git\MTGEDH`; delete the lock only after the sweep log says it finished and no sweep processes remain. Lesson (6 Dec 2026): a scratch patch run without `MTG_ROOT` defaulted to the real repo mid-sweep (p322 at 17:46 ET), so `full_1206_post321` was discarded and rerun as `full_1206_post321b`.

## 7. Validation loop

For a family of fixes:

1. **Probe before and after** the named cards (`osweep_probe2` / `osweep_probe3`, or `npm run sweep:outcomes -- --name … --exact`).
2. **Sample of 500** and compare to the previous sample directory, for example:
   `npm run sweep:outcomes -- --sample 500 --out D:/tmp/mtgpatch/outcome-sweep/sample500_after --compare D:/tmp/mtgpatch/outcome-sweep/sample500_before`
   `newly_broken` must be `0`. Read `newly_ok`, `changed_failure`, and `unchanged_failure` in `compare.txt`.
3. **Two-game self-play** with the hook assertion on (do not set `MTGEDH_SKIP_HOOK_FAILURE_CHECK`). In PowerShell, from `server/`:

   ```powershell
   $env:AI_SELFPLAY_GAMES = '2'
   npm run ai:selfplay
   ```

   The harness is skipped unless `AI_SELFPLAY_GAMES` is set. It asserts `hookFailures: []` on every game. Useful env: `AI_SELFPLAY_SEED`, `AI_SELFPLAY_OUT`, `AI_SELFPLAY_MAX_TURNS` (default 60), `AI_SELFPLAY_CHALLENGER` / `AI_SELFPLAY_BASELINE` (default `v0`).
4. **Full sweep** into a new `--out` directory, `--compare` against the previous baseline (currently `D:\tmp\mtgpatch\outcome-sweep\full_1228b`; see section 8). Use `--resume` if a worker is interrupted.
5. **Robert commits** once the compare and self-play look good. Do not commit or push from an agent session unless he asks.

### Vitest exit crash (0xC0000005)

A Vitest run from `server/` (`npx vitest run tests/<file> --pool=threads --maxWorkers=1`) could pass every test and then exit with code 3221225477 (0xC0000005, access violation). Before the fix this hit 23 of 120 runs (19%) across the rupture-spire unless-pay, unless-pay socket, and chefs-kiss unit suites, in both IR modes.

- **Cause:** module-owned better-sqlite3 connections (decks, users, game DB, precon decklists, issue reports) and cached statement wrappers were still alive when the worker thread exited. Their `ObjectWrap` weak callbacks live in `better_sqlite3.node`, and when garbage collection ran them after the addon had been unloaded, the process crashed.
- **Teardown:** `server/tests/vitest.setup.ts` `afterAll` closes the overlay and card-lookup handles, then `closeRegisteredSqliteHandlesForTests()` closes every connection registered through `server/src/db/sqliteTestHandleRegistry.ts`, `releaseRegisteredSqliteStatementsForTests()` drops the cached lazy statements (`server/src/db/sqliteLazyStatement.ts`), and a forced GC (`global.gc`, obtained through `v8.setFlagsFromString("--expose-gc")` when the standard command does not expose it) collects the released wrappers while the addon is still loaded. If GC cannot be obtained, the step is skipped and never fails the run. Closing alone was not enough (5 crashes in about 21 runs); with the release and GC step, 0 of 90 runs crashed.
- **Rule:** a nonzero exit code after all tests pass is a real failure. Check the exit code, not only the `Tests` summary line, and do not dismiss an exit crash as noise.

## 8. Current baseline (`full_1228b`)

Directory: `D:\tmp\mtgpatch\outcome-sweep\full_1228b\`.

Command: `npm run sweep:outcomes -- --chunk 200 --workers 2 --timeout 20000 --out D:/tmp/mtgpatch/outcome-sweep/full_1228b --compare D:/tmp/mtgpatch/outcome-sweep/full_1228` (add `--resume` to continue an interrupted run into the same directory).

Finished 28 Dec 2026, 4:33 PM America/New_York (`run-meta.json` `finishedAt` `2026-12-28T21:33:09.988Z`, elapsed `5941790` ms, 5,942 s / about 99.0 minutes, 317 ms/card). Code under test: commit `0b74d967` (`Planeswalker fixes, and  some regressions`), working tree clean. **32,643** cards: **ok 30,968 · noop 1,453 · throw 152 · stuck 0 · skipped 70**.

| Compare against | `newly_ok` | `newly_broken` | `changed_failure` | `unchanged_failure` |
| --- | ---: | ---: | ---: | ---: |
| `full_1228` | 187 | 1 | 37 | 1,567 |
| `full_1227` | 148 | 5 | 9 | 1,591 |
| `full_1221` | 316 | 7 | 32 | 1,566 |
| `full_1212` | 781 | 112 | 107 | 1,386 |
| `full_1130b` | 3,995 | 111 | 196 | 1,298 |

All five comparisons have `newly_skipped=0`, `only_prev=0`, and `only_cur=0`. Details are in `compare.txt` and `compare.json` (against `full_1228`) and in `D:\tmp\mtgpatch\am75_compare.txt` (all five).

Against `full_1228`, the only newly broken card is Goblin Assassin (`ok` to `noop cast:permanent_not_on_battlefield`), an accepted result of unseeded coin-flip RNG; Wild Wurm flipped the other way and became `ok` in the same run. No real regressions against `full_1228`. Net versus `full_1228`: ok **+186**, noop **+28**, throw **−214**, stuck and skipped unchanged. Of the 187 newly ok cards, 176 were previously `throw activate:rejected:INSUFFICIENT_LOYALTY`.

All 9 regressions from `full_1228` are now `ok`: Emergent Ultimatum, Murmurs from Beyond, Turtles Forever, Extrapolate the Impossible, Aethersnatch, Commandeer, Spry and Mighty, Cosmium Confluence, and Mr. House, President and CEO.

`INSUFFICIENT_LOYALTY`: 0 phases, 0 cards. The loyalty top-up (section 3) recorded 228 `loyalty_topped_up` notes on 223 cards.

Against `full_1227`, the 5 newly broken cards are planeswalkers whose failures were exposed by loyalty enforcement and the loyalty top-up:
- Tyvar Kell and Wrenn and Realmbreaker: `throw activate:rejected:INVALID_ABILITY`. Each has a quoted granted ability at index 0, which shifts the sweep's ability index by one from the server's loyalty-line numbering.
- Ral, Caller of Storms and Samut, the Tested: `noop activate:no_state_change` on a middle ability.
- Domri, Chaos Bringer: `noop activate:automation_gap_partial` on its +1 ("if that mana is spent on a creature spell, it gains riot").

Against `full_1130b`, the 111 newly broken cards are mostly `noop activate:no_state_change` (55) and `noop cast:no_state_change` (25), plus 5 `throw cast:rejected:NO_VALID_TARGETS` and 5 `noop activate:automation_gap_partial`.

Previous baseline: `full_1211`.

Directory: `D:\tmp\mtgpatch\outcome-sweep\full_1211\`.

Command: `npm run sweep:outcomes -- --chunk 200 --workers 2 --timeout 20000 --out D:/tmp/mtgpatch/outcome-sweep/full_1211 --compare D:/tmp/mtgpatch/outcome-sweep/full_1210` (add `--resume` to continue an interrupted run into the same directory).

Finished 12 Dec 2026, 12:53 AM America/New_York (`run-meta.json` `finishedAt` `2026-12-12T05:53:01.613Z`, elapsed `5252642` ms, about 88 minutes). Code under test: commit `7c33b589` (`A lot of card fixes`), working tree clean, which also includes `30788541` (`More Fixes for misses and 2 abilities from board`). **32,643** cards: **ok 30,227 · noop 2,030 · throw 284 · stuck 32 · skipped 70**.

Compare against `full_1210`: `newly_ok=795`, `newly_broken=150`, `changed_failure=98`, `unchanged_failure=2098`. All 150 newly broken were ok before (112 ok to noop, 36 ok to throw, 2 ok to stuck). Largest newly-broken groups: activated abilities (76; 38 of them `no_state_change`, many planeswalker loyalty lines), cast `NO_VALID_TARGETS` (28, mostly Auras), and cast automation gaps or `no_state_change` (22). Net versus `full_1210`: ok **+645**, noop **−289**, throw **−349**, stuck **−7**, skipped unchanged. Names are in `compare.txt` and `compare.json`.

Previous baseline: `full_1210` (finished 10 Dec 2026, 8:50 PM America/New_York; `finishedAt` `2026-12-11T01:50:06.568Z`, elapsed `5304223` ms, about 88 minutes; commit `1040a98a`, working tree clean). **32,643** cards: **ok 29,582 · noop 2,319 · throw 633 · stuck 39 · skipped 70**. Compare against `full_1130b`: `newly_ok=2711`, `newly_broken=213`, `changed_failure=144`, `unchanged_failure=2634`. Of the 213 newly broken, 112 were ok before (76 ok to throw, 36 ok to noop) and 101 were skipped before (73 skipped to noop, 28 skipped to throw). Many of those skipped cards are stack-target spells the previous run did not cast (`needs_stack_target`); that run attempts them.

Previous baseline: `full_1130b` (finished 1 Dec 2026, 12:01 AM America/New_York; `finishedAt` `2026-12-01T05:01:16.233Z`, elapsed `2893662` ms, about 48 minutes; commit `2b05e929` plus the uncommitted working tree after AM-5, AM-6 and the round-5 re-validation fixes). **32,643** cards: **ok 26,793 · noop 4,636 · throw 805 · stuck 48 · skipped 361**. Command: `npm run sweep:outcomes -- --chunk 200 --workers 4 --out D:/tmp/mtgpatch/outcome-sweep/full_1130b --compare D:/tmp/mtgpatch/outcome-sweep/full_1130`. Notes: `rv_analysis.txt` in that directory.

The notes below belong to `full_1130b`. **The verdict rules changed in that run, so its ok count is not comparable with older runs.** An action that recorded an Oracle automation gap (`state:oracleAutomationGaps` changed) is no longer `ok`: it is `noop automation_gap_partial` when something else also changed, and `noop automation_gap` when nothing else did (`changeVerdict` in `sweepPhaseCore.ts`). Before this, the sweep counted those as ok even though part of the text was skipped (sweep false-ok).

Compare against `full_1130`: `newly_ok=34`, `newly_broken=2625`, `changed_failure=17`, `unchanged_failure=2847`. 2,623 of the newly broken cards are that reclassification (largest groups: cast partial 1,102, etb partial 581, activate partial 445, cast gap 175, etb gap 172, activate gap 74, death partial 40). The `noop ...:automation_gap*` families are now the list of cards whose text the engine only partly performs. Only 2 newly broken cards were real regressions, and both are fixed after the run (they re-probe ok):
- Lion Sash: the generic reconfigure ability offered Lion Sash itself as "target creature you control"; the AI picked it, and the new attach-legality check correctly refused to attach it to itself. The target list now leaves out the source for "attach [this] to target ..." text (CR 301.5c, 702.151a).
- Brokers Confluence: modal filtering kept "Counter target activated or triggered ability" with nothing on the stack, because fewer legal modes than picks was treated as "keep every mode" even though modes may repeat. Filtering and the AI mode choice now honor "you may choose the same mode more than once".

Same session: Codsworth's attach ability checks that the chosen Aura or Equipment can legally be attached to the target (Enchant restrictions, protection, Equipment/Fortification rules; an illegal attach does nothing, CR 701.3b). Wand of Denial: a land on top is correctly left alone; a nonland card is milled for 2 life. The untap-target cards (Voltaic Key, Galvanic Key, Clock of Omens, Seeker of Skybreak, Fyndhorn Brownie) get a tapped artifact or creature from the sweep board and are ok. Typechecks clean; full server suite after the fixes: 10,356 tests, 10,353 passed, 2 skipped (ai-selfplay harness, precon live e2e), 1 failed: a timing check in `per-instance-watcher-mass-token.perf.regression.test.ts` (221 ms against a 200 ms limit while the whole suite ran; the file passes 4/4 on its own). Rules-engine suite: 9,136/9,136.

Previous baseline: `full_1130` (finished 30 Nov 2026, 9:09 PM America/New_York; ok 29,384 · noop 2,044 · throw 805 · stuck 49 · skipped 361; compare against `full_1125b`: `newly_ok=477`, `newly_broken=15`, `changed_failure=36`). Before that: `full_1125b` (finished 25 Nov 2026, 6:51 PM America/New_York; code `a5021c8f`; ok 28,922 · noop 2,237 · throw 1,074 · stuck 50 · skipped 360).

When you finish a full rerun, point this section at the new directory and keep `full_1228b` as the previous `--compare` baseline until Robert says otherwise.
