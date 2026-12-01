# Behavioral engine

Man-Typer transcribes supplied text. It uses synthetic timing parameters, stores configuration locally, and requires no network, participant data, or external runtime packages.

## Original implementation

The planner at `bbfe8ca` drew each base delay independently from an integer uniform distribution, including a wait after the final character. Human-like mode added a fixed cost after whitespace and selected punctuation. A selected word was typed with a mistake, erased in full, and retyped. The planner walked words with a Unicode letter/number regex and emitted code points one at a time. Its unit tests replayed those actions successfully, but code-point insertion could split visible graphemes and the word matcher could split decomposed forms.

The Chromium service worker materialized the full plan and drove it using debugger commands. Stop interrupted the action loop only after the current wait and did not guard every step of a multi-key correction. A replacement run could attach while the previous run was still attaching or detaching. The original four Node tests passed before the change.

## Research and design choices

- Crump and Logan found that word information facilitated constituent keystrokes in controlled experiments. Yamaguchi and colleagues found distinct contributions of within-word processing and word preparation to speed and accuracy. The planner uses text boundaries as a coarse cue for preparation and a continuous tempo state for the intervals between insertions. The experiments did not measure the particular pause values used here. [Crump and Logan (2010)](https://pubmed.ncbi.nlm.nih.gov/20919783/), [Yamaguchi et al. (2013)](https://doi.org/10.1037/a0030512)
- Dhakal and colleagues found right-skewed inter-key intervals and wide performance variation in an online transcription task. Their reported mean IKI was about 239 ms, with fast typists averaging about 120 ms. These values provide order-of-magnitude context for the presets. Aggregated physical key intervals, which may involve overlapping keypresses, differ from synthetic intervals between browser text insertions. [Dhakal et al. (2018)](https://userinterfaces.aalto.fi/136Mkeystrokes/)
- Feit and colleagues observed diverse finger-to-key strategies and proactive movement during transcription. In student copy-typing and picture-naming tasks, Pinet and colleagues found effects of letter-pair frequency and finger or hand transitions that varied with proficiency. Man-Typer uses layout-independent timing across scripts because browser inserts provide no physical key or finger assignment. The legacy neighboring-key table still supplies optional ASCII substitutions. [Feit et al. (2016)](https://userinterfaces.aalto.fi/how-we-type/), [Pinet et al. (2022)](https://doi.org/10.1186/s41235-022-00424-3)
- Rønneberg and colleagues studied how typing fluency and spelling relate to interruptions during written composition. The composition task includes planning and formulation, so its longer interruption patterns are a poor calibration target for clipboard transcription. [Rønneberg et al. (2022)](https://pmc.ncbi.nlm.nih.gov/articles/PMC9470714/)

## Model and implementation

`src/text-analysis.js` preserves grapheme segments with `Intl.Segmenter`, including combining sequences, emoji, and CRLF. A boundary tracker adds a cost before the next visible unit after whitespace, clause or sentence punctuation, and line or paragraph breaks. Consecutive whitespace accumulates one strongest cost. ASCII punctuation generally needs following whitespace, which avoids sentence pauses within decimals or abbreviations with internal periods. Selected unspaced sentence marks have immediate boundary semantics.

`src/typing-rhythm.js` keeps one tempo state across insertions. With persistence \(\rho\), the next state is `rho * previous + sqrt(1 - rho²) * normalNoise`. The initial state is a standard normal sample. A shifted logistic transform maps the state into the configured base-interval range, with more room for longer intervals than shorter ones at the expressive presets. Boundary costs scale with pause intensity and sit outside that range. The bounded transform avoids extreme waits and a spike caused by clipping a long-tailed distribution. The offline shuffle experiment below tests temporal dependence while holding the interval distribution fixed. A hidden Markov model would introduce discrete states and transition parameters without a fitting target for this utility.

`src/typing-plan.js` exposes `createTypingPlan(text, settings?, random?)` and the lazy `iterateTypingPlan` with the same arguments. Plans use the existing insert, pause, and backspace actions. An explicit random function returning values in `[0, 1)` takes precedence over the seed. A nonempty seed initializes a local PRNG per run, and a blank seed uses `Math.random`. With the same engine and Unicode segmentation, identical input and settings produce the same action sequence. Browser wall-clock timing also includes scheduling and editor work.

Optional corrections apply to ASCII letter words of at least three letters. A generated mistake keeps the first letter. The plan preserves the common prefix and erases only the incorrect suffix before inserting the correct remainder. The planner emits text exactly as supplied and uses code-unit equality in regression and benchmark replay. It avoids normalization, and the requested delay ends at the last insertion.

`src/playback.js` executes the portable action stream via an insert/backspace adapter. Chromium focus, debugger commands, and tab lifecycle are handled in `background.js`. Stop wakes the current timer immediately, and a restart waits for prior commands and debugger cleanup on the same tab. A Backspace already sent gets its matching key-up before cleanup. Neither the planner nor playback imports browser APIs.

## Configuration

| Popup control | Behavior |
| --- | --- |
| Balanced | Correlated rhythm, 70–245 ms default base bounds, persistence 0.78. |
| Deliberate | Slower correlated rhythm, 125–420 ms default base bounds, persistence 0.85. |
| Steady | Fixed interval at the rounded midpoint of the bounds, 120 ms by default. It omits structural pauses and corrections. |
| Expressive timing and corrections | With this off in Balanced or Deliberate, base intervals are independent and uniform within the configured bounds. |
| Typing speed | Base interval bounds from 5 to 1,000 ms. Reversed bounds are sorted. Selecting a profile fills in its default bounds, which you can edit before saving. |
| Pause intensity | Multiplier from 0 to 3. At 1, modeled costs are 20 ms for a word gap, 65 ms for a clause, 160 ms for a sentence, 175 ms for one line break, and 300 ms for multiple line breaks. |
| Occasional long sentence pauses | Off by default. Adds 900–2,100 ms at 35% of recognized sentence boundaries when expressive timing and a nonzero pause intensity are enabled. The wait comes before the next visible unit. |
| Word preview rate | From 0% to 100% of all word tokens, rounded to the nearest whole word. Defaults to 0% and carries over the old enabled setting as 18%. With expressive timing enabled, the planner samples that many candidates without replacement, up to the number of words that match the bundled, context-independent table of 2,051 English substitutions, including separately listed inflected forms. It holds the substitute for 450–1,100 ms, erases it, then waits another 150–300 ms before restoring the original letters. Candidates must follow an ordinary space and be lowercase or initial-capital words. |
| Typo rate | Probability from 0 to 40% per eligible word. The default is 0% for new settings. The effective rate can be lower because some generated variants need no correction. |
| Correction delay | Wait before erasing a mistake, 450 ms by default. API range 50–3,000 ms. |
| Repeatable timing seed | Optional text. It also controls correction choices. |

Existing saved speed bounds, expressive-mode toggles, typo rates, and pause/correction settings carry over. Older settings use Balanced when no profile is stored. With expressive mode on, the same saved bounds produce a different distribution and may change overall playback time.

## Offline comparison

Run `npm run bench` from a Git checkout containing `bbfe8ca`. The runner reads the original planner from that revision. `npm run bench -- --baseline` measures the original alone. The corpus is four synthetic samples containing prose, lists, code, and multilingual text with emoji, decomposed accents, and whitespace. The benchmark runs each sample with 32 fixed random streams. Durations are scheduled pauses, averaged across seeds for the entire four-sample batch. Legacy includes its trailing waits. Percentiles are from scheduled insert-to-insert intervals, which can include correction delays. Lag-1 is measured separately on 1,000 identical letters with corrections disabled.

| Engine | Batch seconds | Mean ms | P50 ms | P95 ms | P99 ms | Lag-1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original defaults | 18.39 | 71.5 | 63 | 132 | 291 | -0.012 |
| Balanced defaults | 32.14 | 137.9 | 128 | 212 | 321 | 0.755 |
| Balanced with original saved bounds and typo rate | 14.24 | 60.6 | 51 | 112 | 230 | 0.753 |
| Deliberate | 58.13 | 249.5 | 241 | 357 | 449 | 0.825 |
| Steady | 27.96 | 120.0 | 120 | 120 | 120 | Undefined |

Each row passed exact replay and reproducibility in all 128 runs. Shuffling the Balanced intervals reduced lag-1 from 0.755 to -0.019 without changing any interval values. The standard deviation of mean intervals across non-overlapping 20-interval windows fell from 16.96 ms to 7.49 ms. This demonstrates sustained tempo changes beyond the marginal delay distribution. The benchmark measures simulation properties using synthetic input. It provides no perceptual validation.

## Verification and limits

`npm test` covers normalization, grapheme boundaries, exact replay, seeding, steady timing, boundary costs, abortable waits, and command failure. `npm run test:chromium` uses Node 22+ and a local Chromium binary, configurable through `CHROMIUM_BIN`. It runs the actual service worker against a loopback textarea and checks saved settings, Unicode, correction, cancellation, rapid restarts, browser newline normalization, missing focus, and an editor inside a focused iframe. Its temporary manifest grants loopback scripting permission so the harness can send extension messages without the browser toolbar gesture.

Exact replay applies to the plan. A destination can rewrite, truncate, or reject edits. A plain Chromium textarea, for example, canonicalizes CRLF to LF. Corrections depend on the editor accepting insertions and interpreting Backspace as expected. Stopping or losing the destination midway can leave partial text, a transient correction, or a substitute word. A preview also generates visible edit events and can appear in editor history. The extension does not read back page contents to validate edits. The timing model does not account for keyboard layouts, IME composition, key overlap, language-specific word frequencies, or a destination’s autoformatting.
