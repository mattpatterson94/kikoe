# Changelog

All notable changes to Kikoe are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- iOS and Mac apps: English wrong answers and voice commands are acted on about a third of a second sooner.
- iOS and Mac apps: the listening bar says which language it is listening in, and shows when that language is still loading.

### Fixed

- iOS and Mac apps: an answer started just as the card switched between Japanese and English was often lost.
- iOS and Mac apps: short or softly spoken one-syllable Japanese answers often needed saying twice.
- iOS and Mac apps: starting to listen with no microphone connected crashed the app.

## [0.23.0] - 2026-12-05

### Added

- BunPro: saying a near miss (an answer BunPro replies to with a hint rather than a grade) now sends it, so BunPro shows its hint, and the transcript bubble repeats it. The card stays open for another try and no ippatsu shot is used.

### Changed

- "Strict kanji readings" is now "Strict mode" (your setting carries over). Besides single-kanji readings, it rejects speech that says more than the answer, and it waits a moment before submitting early in the iOS and Mac apps so it can tell.
- Strict mode finds more evidence for a single-kanji reading: kana heard in the live transcript, or a carrier word (屋上の上). Evidence of a wrong reading is now a miss rather than a retry.

### Fixed

- The transcript bubble keeps the accepted answer instead of being replaced by later speech or the recognizer's raw guess.
- iOS app: voice commands such as "incorrect" and "pause" now work on English cards on devices that can't hold the Japanese and English recognizers at once. There, switching card language rebuilds the recognizer.
- iOS app: the SFSpeechRecognizer engine now sends the last live result as final when none arrives, so commands aren't lost.

## [0.22.1] - 2026-11-27

### Fixed

- iOS app: a live result the transcriber keeps re-reporting unchanged no longer postpones its 1.2 s promotion to final, so "incorrect" and "next" on English cards run sooner in noisy rooms.
- BunPro: the "See Answer" button (iPad wording) is now clicked after a wrong answer, and "next" falls back to the graded card's submit button when the next button has no "next question" title.

## [0.22.0] - 2026-11-24

### Added

- A native macOS app (Kikoe for Mac) built from
  the same SwiftUI code as the iOS app: WaniKani and BunPro in their own
  windows, Apple's on-device transcribers (SpeechTranscriber, SpeechAnalyzer,
  SFSpeechRecognizer), the native overlays, and a Review menu with keyboard
  shortcuts (⌘R reload, ⇧⌘L Listen In, ⌘/ voice commands, ⌘1/⌘2 switch app).
  Background noise reduction stays iOS-only: Apple's voice processing
  stopped recognition working on the Mac.
- The extension options page now matches the app's Settings: general
  settings, an Apps section that turns WaniKani or BunPro off, and a card per
  app. Turbo, show item info, strict kanji readings, Ippatsu and the live
  transcript are set separately for each app, stored the same way as the iOS
  app (`<app>:<key>`, falling back to the shared value), so a setting saved
  on either side means the same thing.
- Chrome: an on-device recognizer option with a model download button,
  contextual hints (the card's expected answers sent as recognition phrases)
  and noise reduction. Each is hidden where the browser doesn't support it.

### Notes

- Firefox is still unsupported: release Firefox ships without
  SpeechRecognition enabled.

### Changed

- Chrome: the extension no longer asks for the `unlimitedStorage`
  permission. It only keeps small settings in extension storage, and the
  dictionary ships inside the package.
- The extension options page is split into pages (General, WaniKani,
  BunPro, Advanced) picked from a sidebar, or a tab strip in narrow windows,
  instead of one long scroll. Settings save as you change them, so the Save
  button is gone, and a missing WaniKani token shows as a banner with a link
  to fix it.
- iOS app: Settings is reorganised into sub pages. The top level keeps what
  applies to everything (keep screen awake, background noise, custom
  corrections, advanced and developer options) and an Enabled apps page where
  you tick which of WaniKani and BunPro Kikoe loads. Each enabled app gets a
  row below it that opens its own page: Turbo, show item info on wrong
  answer, strict kanji readings, Ippatsu, the live transcript (on/off, theme,
  position, help button) and the recognizer, all set separately per app. The
  WaniKani API token moved onto the WaniKani page, and its row shows a
  warning while no token is set. Until you change one, both apps keep using
  the setting they already had. The extension is unchanged.
- iOS app: the recognizer is chosen per site (Settings → the app's page), and a
  new Automatic choice is the default. On WaniKani it uses
  DictationTranscriber for readings and SpeechTranscriber for meanings; on
  BunPro, SpeechTranscriber. Switching between them costs nothing per card,
  since each language keeps its own warm recognizer. An earlier single
  recognizer choice is reset to Automatic.

### Fixed

- Extension: the answering fixes from the iOS app now apply to Web Speech
  too. A live result that stands unchanged for 1.2 s without a final (a
  noisy room can stop Chrome from finalizing) is sent as final and the
  session is cut, so commands like "incorrect" no longer show live and then
  do nothing. A final that loses the word the live result had still offers
  the live text as its last alternative, and punctuation-only results are
  dropped.
- iOS app: English answers with SpeechTranscriber no longer stall or miss.
  Its English finals often lose the word the live result had right ("Water."
  finalizes as "." or "to."), so a correct answer either never finished or
  was graded wrong. The final now keeps the live result as an alternative.
  A live result that never gets a final at all is sent as final once it has
  stood still for 1.2 s, so voice commands like "incorrect" work on English
  cards too (they only run from finals).
- Once a card has been graded, speech is only checked for voice commands
  until the next card. Saying the answer while reading the item info used to
  press the button that had become "next" and skip past it, and "wrong" did
  the same. A grade only locks the card it belongs to: on BunPro a new card
  that still carried the previous card's "answered" flag could be locked
  before you'd answered it.
- iOS app: the More button opens on the first tap. The nav bar no longer
  redraws on every transcript, mic-level and page update, which used to
  rebuild the menu mid-tap and drop the press.

## [0.21.0] - 2026-11-08

### Added

- iOS app: Dictation assist (Settings → Advanced, on by default). On Japanese
  cards the app also runs Apple's dictation model next to SpeechTranscriber
  and adds its guesses. It follows the card's kana hints, so it helps strict
  kanji readings, at some extra battery use.

### Changed

- iOS app: answers register much sooner. Kikoe now ends an utterance itself
  after a short silence instead of waiting for SpeechTranscriber, which ran
  separate answers together and finished seconds late. Each language's
  recognizer stays loaded, so switching between meaning and reading cards no
  longer drops the start of an answer, and audio no longer waits on the main
  thread, which made words arrive in a burst after a pause.
- Strict kanji readings accept a homophone kanji that can only be the
  accepted reading: hearing 城 on a 上 card means you said じょう. The prompt
  kanji itself, or one that shares another of the prompt's readings, still
  asks you to say it again.

### Fixed

- iOS app: results that were only a full stop (from a breath or silence) no
  longer show up as a transcript, and an answer split in two by the
  recognizer keeps all of its alternatives.

## [0.20.0] - 2026-10-12

### Added

- A native iOS and iPadOS app replaces the Safari extension on iPhone and
  iPad. It opens WaniKani and BunPro reviews in its own browser and runs
  Kikoe's matching there, but listens with Apple's on-device speech
  recognition (SpeechAnalyzer, falling back to SFSpeechRecognizer) instead of
  Safari, which has never given extensions reliable speech recognition. It
  adds first-launch setup (apps, microphone permission, WaniKani API token),
  native settings, a floating transcript bubble with a live mic level, a
  "Listen In" override for a single card's language, and background noise
  reduction using iOS voice processing. The WaniKani token is kept in the
  Keychain. The macOS app is still the Safari extension.

### Changed

- Strict kanji readings are now on by default and cover one-kanji vocabulary
  (上, 人, 日) as well as kanji cards. Speech recognition writes a spoken
  reading back as the kanji, which the dictionary expands into every reading,
  so a kun'yomi card used to pass on the on'yomi and vice versa. Existing
  settings are migrated once to turn it on.
- Japanese live transcripts now show on reading cards while you speak, as
  long as they're kana or kanji. Romaji and English interims stay hidden.
- The transcript no longer shows "→ answer" when the accepted answer only
  differs from what was heard in case or end punctuation.
- Kikoe no longer types into a BunPro card it has already answered. Once BunPro
  grades, it shows its own answer reveal in the input, and writing there
  replaces that reveal with whatever Kikoe submitted — so a speech result
  arriving late, after the card was graded, could put the wrong answer back over
  the correct one. Only the card Kikoe itself answered is affected: a new card
  that hasn't yet cleared the previous one's state still accepts an answer, so a
  fast reply is never dropped.
- On BunPro, "Show item info on wrong answer" now also switches the card to the
  correct answer, by pressing BunPro's ✓ Answer button once the info panel is
  open, and the panel no longer scrolls the page down to itself. Opening the
  panel used to re-render the card over BunPro's reveal and jump the page away
  from it, so on a phone or tablet the answer ended up off screen and hidden.
  WaniKani is unchanged.

### Fixed

- Answers with a trailing full stop (大人。, "Brothers.") now match.
  Recognizers end many results with punctuation, which made the dictionary
  lookup miss. Speech corrections are saved and matched without it too, so
  older corrections that ended in a full stop match again.
- BunPro particles match the way recognizers spell them (は as わ, へ as え,
  を as お) when the answer is unambiguously a particle, and numbers written
  with digit-group commas ("600,000.") match an answer written without them.
- Counted words that recognizers write with digits (30代) now reach the
  dictionary as kanji and match their reading.
- The "incorrect", "wrong" and "mistake" commands work in Japanese mode, where
  the recognizer writes them in katakana (インコレクト, ロング, ミステイク).
- A matched live transcript is no longer cancelled by trailing speech that
  doesn't match.
- "Show item info on wrong answer" now works on BunPro. It looked for a button
  by a title attribute that no card renders, so it silently matched nothing and
  the setting did nothing there — the button a graded card shows is labelled
  "Show Info". It's now matched by label, the way the Reveal & Grade buttons
  already are, since BunPro's markup changes from time to time. Opening the
  panel a second time can't close it again, and the old title selector is kept
  as a fallback.
- Dismissing the on-screen keyboard on iPad still paused recognition, which
  the fix in 0.11.0 only delayed rather than resolved. That fix assumed the
  blur cleared itself within a grace window; it doesn't — dismissing the
  keyboard drops focus out of the document and leaves it there until the user
  taps something, which on a hands-free review never happens. Because page
  activity is re-read on every update and not just on blur, the stale value
  also re-paused long after the keyboard was gone. Touch devices now use the
  grace window to establish *why* focus went away — the visual viewport
  growing back identifies the keyboard retracting — and only treat a blur as
  "left the page" when the keyboard wasn't the cause. iPad Split View still
  pauses as before. ([#79](https://github.com/mattpatterson94/kikoe/issues/79))

## [0.11.0] - 2026-08-11

### Added

- A "Can't read this page" indicator state. WaniKani and BunPro are read
  through site markup that changes from time to time, and when it did, Kikoe
  would quietly do nothing while still showing "Listening". It now checks that
  it can still see the question, its type, and somewhere to put the answer,
  and says so when it can't. Brief gaps during a normal card change are
  ignored, and the state clears itself as soon as the page can be read again.
- A watchdog for a recognizer that has gone silent. The speech engine can
  leave a session open while its audio has actually stopped — after a device
  switch, waking from sleep, or a Bluetooth headset handing over — producing
  no speech, no error, and nothing to react to. Previously the only fix was
  reloading the page; now recognition restarts itself.
- Keep screen awake while listening (on by default, toggle in settings): uses
  the Screen Wake Lock API to stop the display from dimming or auto-locking
  during a hands-free review, since there's no touch or mouse input to reset
  the device's idle timer.

### Changed

- Answers submit once the speech engine's in-progress guess holds still,
  instead of always waiting out its end-of-speech detection. Meaning and name
  questions now get this too — previously only reading questions could submit
  from an in-progress result, and only after a fixed 900 ms wait. A guess has
  to hold steady briefly before it counts, so a pause in the middle of a
  phrase doesn't cut the rest of it off, and anything that reads as a voice
  command still routes to the command rather than being submitted as an
  answer.
- Switching recognition between English and Japanese on a card change aborts
  the old session instead of waiting for it to drain buffered audio from the
  previous card, so the mic is live again sooner.
- Upcoming WaniKani subjects are prefetched alongside the current card's fetch
  rather than after it, so a card that misses the cache no longer delays the
  cards behind it.
- Cached WaniKani answers now expire after a week and are dropped when their
  stored format changes, so edits made on WaniKani — a new user synonym, for
  instance — are picked up instead of being masked indefinitely by a cache
  entry that never went stale.
- Recognition backs off before restarting after any failed session, not only
  after a network error. Ordinary silence is unaffected: the engine ending a
  session it has been running for a while is normal and still restarts
  immediately.
- Firefox is documented as unsupported. It was listed as a supported browser
  with install instructions, but Firefox has no Web Speech recognition, so the
  extension could never work there — following those instructions produced a
  dead extension. The build still assembles a `firefox/` directory.
  ([#20](https://github.com/mattpatterson94/kikoe/issues/20))

### Fixed

- A WaniKani card could lose its answers because of a *storage* problem rather
  than a network one: once the browser's storage limit was reached, subjects
  that had been fetched successfully were thrown away and the card reported
  "Subjects failed to load". Caching is now best-effort and never costs an
  answer that has already been fetched. Kikoe also asks for unlimited storage
  and keeps its cache trimmed, so the limit is far less likely to be reached
  at all.
- Prefetching could stop working permanently part-way through a session. A
  failed cache write left the affected upcoming items marked as already
  requested without ever storing them, so they were never fetched again and
  those cards always started cold.
- Muting, blurring the tab, or opening the help panel no longer lets a
  matched in-progress answer submit itself a moment later with the mic
  already off.
- Dismissing the on-screen keyboard on iPad no longer pauses recognition.
  Touch-primary devices now give a window blur a brief grace window before
  treating it as "left the page," since keyboard dismissal clears itself
  almost immediately, while a real case like iPad Split View (the page stays
  visible but focus moves to the app alongside it) still pauses once the
  grace window elapses. ([#79](https://github.com/mattpatterson94/kikoe/issues/79))

## [0.10.0] - 2026-07-16

### Changed

- The settings page is more compact on desktop and mobile, uses the canonical
  Kikoe logo, and clearly confirms when a discovered WaniKani API token has
  already been saved.

### Fixed

- BunPro reading answers now match regardless of whether the accepted answer
  or speech result uses hiragana or katakana, while still submitting BunPro's
  canonical spelling.
- WaniKani reading cards now switch recognition to Japanese before subject
  data finishes loading, and successful reading feedback shows the canonical
  Japanese answer instead of a raw English or romaji recognition guess.
- Late final speech results from an already-submitted BunPro answer no longer
  get treated as a mismatch on the next card.
- Consecutive WaniKani and BunPro cards can accept the same spoken answer
  without confusing it with a duplicate result from the previous card.
- Answers and voice commands spoken during the brief transition between cards
  are replayed once the new card context is ready instead of being dropped.

## [0.9.1] - 2026-07-08

### Changed

- The WaniKani API token controls now sit on their own row on the settings
  page, keeping the desktop layout compact and easier to scan.
- Microphone setup copy is shorter and no longer implies settings must be
  saved before the browser can request microphone access.

### Fixed

- Clicking Kikoe from the browser extensions menu now opens the Kikoe settings
  page.

## [0.9.0] - 2026-07-08

### Added

- Safari Web Extension packaging for iOS, iPadOS, and macOS, including
  Safari-specific manifest output, high-resolution app icons, and documentation
  for converting the generated `safari/` bundle into an Xcode project.
- A customizable Safari containing-app onboarding page with setup guidance,
  an Open Settings button on iOS, and microphone-access instructions.

### Changed

- The options page now has an explicit "Find token" button that opens
  WaniKani's `/settings/personal_access_tokens` page and can populate the API
  token field from the rendered page. Kikoe no longer fetches that page
  silently during review startup.
- Mobile settings layout now stacks token controls cleanly on narrow Safari
  viewports.
- Safari app and extension icons now use transparent PNG backgrounds so the
  logo renders crisply in the app, splash screen, and extension settings.

### Fixed

- After Kikoe finds and saves a WaniKani API token, it now tries to reopen the
  Kikoe settings page so users can save and continue setup.
- WaniKani token discovery now reads the rendered token page instead of relying
  on a background fetch that may not include the signed-in token UI.
- Interim reading answers no longer stall when the first useful recognition
  result arrives before the final transcript event.

## [0.8.0] - 2026-07-07

### Added

- One-click corrections from the live transcript: when Kikoe hears an answer
  that does not match, the no-match bubble can offer a click-to-confirm
  correction from what speech recognition heard to the current accepted
  answer. Confirming saves the correction and immediately submits the
  intended answer, so recurring recognition misses can be fixed without
  leaving the review session. ([#61](https://github.com/mattpatterson94/kikoe/pull/61))

## [0.7.0] - 2026-07-03

### Added

- In-page help: a `?` chip next to the listening indicator (hideable via a
  new "Show help button" options toggle) opens a context-aware cheat sheet
  of the voice commands available on the current card, in the current
  recognition language. Also reachable by saying "help" / "commands" /
  「ヘルプ」; the mic pauses while the sheet is open and the sheet says so.
  ([#57](https://github.com/mattpatterson94/kikoe/pull/57))
- User-editable custom corrections: a new options-page card maps recurring
  speech-recognition mishearings ("heard") to the intended answer, for both
  reading and meaning questions. User entries take precedence over the
  built-in homonym/meaning tables and apply on the next utterance without
  reloading the review page.
  ([#21](https://github.com/mattpatterson94/kikoe/issues/21))
- BunPro support via per-site adapters — voice-driven answering on BunPro
  reviews alongside WaniKani, selected at runtime by hostname. Cloze cards map
  to reading/ja-JP, Translate cards to meaning/en-US; no API token is needed
  since BunPro exposes accepted answers in the DOM.
  ([#12](https://github.com/mattpatterson94/kikoe/pull/12))
- Fuzzy meaning matching (always on for WaniKani, where it mirrors the
  site's own server-side typo tolerance — edit distance scaled by answer
  length), so a spoken answer WaniKani would accept is no longer rejected
  locally. The canonical accepted meaning is submitted, not the misheard
  candidate. ([#31](https://github.com/mattpatterson94/kikoe/pull/31))
- Mic mute/pause control: a "pause" / "stop listening" / 「ストップ」 voice
  command plus a click-to-toggle affordance on the idle indicator with a new
  "Muted" visual state. An explicit mute is tracked separately from page
  activity, so blurring/focusing the tab no longer silently un-mutes.
  ([#33](https://github.com/mattpatterson94/kikoe/pull/33))
- The live transcript now shows why an utterance didn't match — subjects still
  loading, wrong answer type (e.g. spoke the meaning on a reading question),
  or no match. ([#34](https://github.com/mattpatterson94/kikoe/pull/34))
- Subject prefetching for upcoming cards in the review/lesson queue, closing
  the race where a fast reviewer speaks before accepted answers have loaded.
  ([#26](https://github.com/mattpatterson94/kikoe/pull/26))
- All speech recognition alternatives (up to 5 per result) are now checked
  against the answer, not just the top guess — the correct reading of short
  utterances and common on'yomi is often present in the recognizer's
  lower-ranked guesses. ([#10](https://github.com/mattpatterson94/kikoe/pull/10))
- Privacy policy for the Chrome Web Store listing
  ([PRIVACY.md](PRIVACY.md)).

### Changed

- Rebranded to Kikoe（聞こえ）with a new logo and a redesigned options page
  (card layout, toggle switches, sticky save bar, dark mode). Existing user
  settings are untouched. ([#13](https://github.com/mattpatterson94/kikoe/pull/13))
- Startup no longer blocks on the dictionary download — recognition starts
  listening immediately and dictionary entries populate in place once the
  fetch resolves. A build-time trim step also cuts the dictionary payload
  from ~12.3 MB to ~7.7 MB.
  ([#32](https://github.com/mattpatterson94/kikoe/pull/32))

### Removed

- API token auto-discovery, replaced by a clickable indicator: the
  "⚠ No API token" chip now opens the extension options page when clicked,
  via a new background script (content scripts can't open the options page
  themselves). The fallback scraped `/settings/account`, but
  WaniKani only shows tokens on `/settings/personal_access_tokens`, so it
  never found one — every setup already used the documented manual paste on
  the options page. The extension no longer fetches any WaniKani settings
  page, matching the behavior described in [PRIVACY.md](PRIVACY.md).
  ([#55](https://github.com/mattpatterson94/kikoe/issues/55))

### Fixed

- Reading recognition gaps across the candidate pipeline: rendaku/sokuon
  variants for kanji compounds (南国 → なんごく, 一本気 → いっぽんぎ),
  katakana chōonpu preserved when matching readings (ビール → びーる),
  splitting on all kana/kanji run boundaries (お客さん, 気を付けて), 々
  iteration marks (人々 → ひとびと), and ateji like 烏龍茶.
  ([#11](https://github.com/mattpatterson94/kikoe/pull/11))
- Comma-grouped numbers convert fully ("10,000" → "Ten Thousand" instead of
  stopping at the comma), and digit-form day counters resolve their irregular
  readings (6日 → むいか, 20日 → はつか).
  ([#7](https://github.com/mattpatterson94/kikoe/pull/7))
- Spelling out a short word letter-by-letter ("e a r") now submits the
  compact form WaniKani accepts, not the space-separated transcript.
  ([#8](https://github.com/mattpatterson94/kikoe/pull/8))
- Homonym correction for 自立 misheard as 事実.
  ([#9](https://github.com/mattpatterson94/kikoe/pull/9))
- Recognition failures are surfaced instead of crashing or going silent:
  unsupported browsers, denied mic permission, and missing audio devices get
  distinct indicator states, and repeated network errors back off
  geometrically instead of hot-looping.
  ([#27](https://github.com/mattpatterson94/kikoe/pull/27))
- An utterance spoken while the initial subjects fetch is still in flight is
  retried once subjects arrive, instead of being dropped.
  ([#28](https://github.com/mattpatterson94/kikoe/pull/28))
- Voice commands are normalized (lowercased, trailing punctuation stripped)
  and checked across all recognizer alternatives, so finals like "Next." are
  recognized. ([#29](https://github.com/mattpatterson94/kikoe/pull/29))
- WaniKani page detection is anchored to the URL pathname instead of bare
  substring matches against the full URL, so lookalike paths and query
  params no longer false-positive.
  ([#30](https://github.com/mattpatterson94/kikoe/pull/30))
- Image-only radicals (e.g. "Rib Cage") no longer strand the card on
  "loading answers…": the card watcher now reads the prompt from the
  aria-label like `getPrompt` does (so card changes are detected and
  subjects are fetched), and the subject matcher bridges the on-screen
  space-separated name to the API's hyphenated slug (so the fetched
  radical is no longer filtered out of the context).
  ([#46](https://github.com/mattpatterson94/kikoe/pull/46))
- Saving a custom correction containing Japanese (or any non-Latin1 text) no
  longer kills the extension on every page: the config handoff between the
  content script and the page bundle used `btoa()`, which throws on
  non-Latin1 input; it now passes plain JSON through the data attribute.
  Found in pre-release browser testing.
- Lesson pages are detected under WaniKani's current URL scheme
  (`/subject-lessons/<session>` and `/subject-lessons/<session>/quiz`) in
  addition to the older `/subjects/lesson` paths — voice answering on lesson
  quizzes was completely inert after WaniKani's URL revamp. Found in
  pre-release browser testing.
- Subject prefetching now slides past the first 50 queue items: each card
  change warms the next batch of upcoming subjects instead of re-deriving the
  same head of the queue, so sessions longer than 50 items no longer race the
  live per-card fetch (and its transient "loading answers…" state) from
  position 51 onward. Failed batches are retried on the next card change.
  ([#47](https://github.com/mattpatterson94/kikoe/pull/47))

## [0.6.0] - 2026-07-02

### Added

- `CompoundDictionary` builds readings for kanji compounds JMdict omits
  (何月 → なんがつ) from per-character readings.
  ([#4](https://github.com/mattpatterson94/kikoe/pull/4))
- Development watch/reload harness (`dev.js`) and expanded test coverage,
  including recognition tests.

### Fixed

- Subject fetch failures are surfaced on the idle indicator instead of
  silently returning nothing; transient errors retry with backoff and honor
  `RateLimit-Reset` on 429s. ([#4](https://github.com/mattpatterson94/kikoe/pull/4))
- Radical lookups never matched because the API's slugs are English names,
  not characters — the pruned radical set is now fetched once and matched
  locally, and cached empty results self-heal.
  ([#4](https://github.com/mattpatterson94/kikoe/pull/4))
- Answers were never submitted: `clickNext()` used a button selector that no
  longer exists in WaniKani's Stimulus-based quiz UI.
  ([#3](https://github.com/mattpatterson94/kikoe/pull/3))
- Silent live-transcript failures when the container was removed from the DOM
  or the page context was null after SPA navigation.
  ([#2](https://github.com/mattpatterson94/kikoe/pull/2))

## [0.5.0] - 2026-06-21

### Added

- Initial release: the WaniKani voice-input Tampermonkey userscript converted
  to a browser extension (Manifest V3 for Chrome, MV2 for Firefox).
  ([#1](https://github.com/mattpatterson94/kikoe/pull/1))
- Options page for API token, lightning mode, and live transcript settings,
  backed by `chrome.storage.sync` instead of wkof.
- Subject data fetched from the WaniKani API v2.
- Integrated WaniKani Speed userscript behaviour: auto-advance on correct
  answers (lightning mode) and auto-open item info on wrong answers.
- esbuild pipeline (`build.sh`) bundling the MAIN-world page script and
  ISOLATED content script.
- Vitest test suite: 118 tests covering candidates, flashcards, settings,
  the content script, WaniKani helpers, and the speed enhancer.

[Unreleased]: https://github.com/mattpatterson94/kikoe/compare/v0.23.0...HEAD
[0.23.0]: https://github.com/mattpatterson94/kikoe/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/mattpatterson94/kikoe/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/mattpatterson94/kikoe/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/mattpatterson94/kikoe/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/mattpatterson94/kikoe/compare/v0.11.0...v0.20.0
[0.11.0]: https://github.com/mattpatterson94/kikoe/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/mattpatterson94/kikoe/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/mattpatterson94/kikoe/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/mattpatterson94/kikoe/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/mattpatterson94/kikoe/compare/0b34b21...3d90bb9
[0.7.0]: https://github.com/mattpatterson94/kikoe/compare/6553948...0b34b21
[0.6.0]: https://github.com/mattpatterson94/kikoe/compare/9e4218f...6553948
[0.5.0]: https://github.com/mattpatterson94/kikoe/commit/9e4218f
