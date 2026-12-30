import AVFoundation
import Speech

/// iOS 26 SpeechAnalyzer with either DictationTranscriber (the SFSpeech
/// dictation model behind the new API) or SpeechTranscriber (Apple's new
/// long-form model). Both take an AnalysisContext whose contextualStrings can
/// be changed mid-session with setContext — no request swap per card — and
/// both can report ranked alternative transcriptions.
///
/// Latency comes from three places, each handled here:
///
/// - **Model start-up.** WaniKani alternates meaning (en-US) and reading
///   (ja-JP) cards, and each language needs its own analyzer. Building one
///   (asset check, format lookup, model load) used to happen on nearly every
///   card, and speech during the rebuild was lost. Now each language keeps a
///   warm `Pipeline`; switching card only changes which one the mic feeds.
///   Speech that begins just before the switch is kept (see `activate`).
/// - **Finalization.** SpeechTranscriber is a long-form model: left alone it
///   runs separate answers together (上会) and finalizes seconds after the
///   speech ends. An energy endpointer (`EndpointDetector`) calls
///   `finalize(through:)` after a short silence instead, which on the macOS
///   probe brought finals in within ~30 ms of the call, with up to five
///   alternatives where a volatile result has one.
/// - **The main thread.** Audio is converted and fed from the audio thread
///   (`AudioFeed`), not via the main actor, so a busy web view can't hold it.
///
/// On Japanese, SpeechTranscriber can be paired with DictationTranscriber in
/// the same analyzer (`dictationAssist`). Dictation is less accurate on its
/// own, but it follows the card's kana hints and is a little quicker, so its
/// alternatives are appended to SpeechTranscriber's. On the probe's 20 short
/// on'yomi, strict-mode matches went from 14 to 16.
@available(iOS 26, *)
@MainActor
final class AnalyzerSpeechEngine: SpeechEngine {
    var onEvent: ((SpeechEvent) -> Void)?

    private let mic: MicCapture
    /// Per locale: DictationTranscriber (true) or SpeechTranscriber. Each
    /// language has its own pipeline, so Automatic can mix them without
    /// rebuilding anything when the card's language changes.
    private let usesDictation: @MainActor (String) -> Bool
    private let dictationAssist: Bool
    /// The feeds the mic tap writes to: every live pipeline's, while running.
    /// Only the active pipeline's results are used, but the others keep
    /// hearing the room so their models are already warm and in the middle
    /// of a stream when a card switches to their language; an analyzer that
    /// only starts receiving audio at the switch mishears the first answer.
    private let route = LockedValue<[AudioFeed]>([])
    private var pipelines: [String: Pipeline] = [:]
    private var building: [String: Task<Pipeline?, Never>] = [:]
    /// Bumped by shutdown(), so a pipeline that finishes building afterwards
    /// is closed rather than cached; cancelling the build is only a request.
    private var shutdownCount = 0
    private var active: Pipeline?
    /// The locale the page wants, whether or not its pipeline is ready yet.
    private var locale: String?
    private var hints: [String] = []
    private var running = false
    /// Bumped whenever results in flight should be ignored (switch, stop).
    private var generation = 0

    /// Both transcribers finalize in short segments, so one word can arrive
    /// as two finals: まちが then い. A finished segment is held here and the
    /// next one's text is appended to it; the joined utterance goes to the
    /// page as final only once no more speech follows (see utteranceGap).
    private var primary = Segments()
    private var helper = Segments()
    private var utteranceId: Double?
    private var flushTask: Task<Void, Never>?
    /// The text last sent to the page as live, so a repeat of it (the
    /// transcriber re-reporting an unchanged result) doesn't push the
    /// timer that sends it as final further out.
    private var lastLive: [String] = []
    /// Audio time (on the active pipeline's clock) up to which results have
    /// been delivered or discarded; anything ending before it is stale.
    private var consumedThrough: Double = 0
    private static let utteranceGap: Duration = .milliseconds(600)
    /// The wait after an English final while the mic hears nothing more; if it
    /// does, the rest of utteranceGap follows.
    private static let quietGap: Duration = .milliseconds(250)
    /// How long after its last sound speech heard before a language switch
    /// still counts as an answer to the new card.
    private static let catchUpAge: Double = 1.0
    /// For this long after a switch, nothing is delivered until the mic has
    /// heard speech: an inactive pipeline can still be working through old
    /// sound, and its "Yeah" for a cough must not answer the new card.
    private static let settleAfterSwitch: Double = 1.5
    /// When the active pipeline took over, on its clock.
    private var activatedAt: Double = 0
    /// SFSpeechErrorDomain's "Maximum number of recognizers reached".
    private static let tooManyRecognizers = 16
    /// Speech that started but never finalized shouldn't hold the utterance forever.
    private static let volatileTimeout: Duration = .seconds(2)
    /// How long a live result with no final at all may sit unchanged before
    /// it is sent as final itself. SpeechTranscriber alone (English cards)
    /// only finalizes when the endpointer calls it, which a room that never
    /// goes quiet can stop; the page then saw "Incorrect" live but never as a
    /// final, and voice commands only run from finals. Japanese cards rarely
    /// get here, since dictation assist finalizes often.
    private static let unfinalizedTimeout: Duration = .milliseconds(1200)

    init(mic: MicCapture, usesDictation: @escaping @MainActor (String) -> Bool, dictationAssist: Bool = false) {
        self.mic = mic
        self.usesDictation = usesDictation
        self.dictationAssist = dictationAssist
    }

    // MARK: - SpeechEngine

    func start(locale: String, hints: [String]) {
        self.hints = hints
        running = true
        let route = self.route
        do {
            try mic.start { buffer, rms in
                for feed in route.get() { feed.ingest(buffer, rms: rms) }
            }
        } catch {
            NSLog("[kikoe] mic start failed: \(error)")
            onEvent?(.error("audio-capture"))
            running = false
            return
        }
        syncRoute()
        if let active, active.locale == locale, active.alive {
            // Same language: a start is a reconfigure (new hints). A pause
            // already cut the audio before it.
            applyContext(active)
            return
        }
        switchTo(locale)
    }

    func updateHints(_ hints: [String]) {
        guard hints != self.hints else { return }
        self.hints = hints
        if let active { applyContext(active) }
    }

    /// The page is done with what has been said so far. That goes for every
    /// language: a later switch must not bring any of it back (see activate).
    func reset() {
        dropUtterance()
        for p in pipelines.values where p.alive { cut(p) }
    }

    func stop() {
        running = false
        generation += 1
        reset()
        active = nil
        locale = nil
        onEvent?(.preparing(false))
        route.set([])
        mic.stop()
    }

    func shutdown() {
        shutdownCount += 1
        stop()
        for task in building.values { task.cancel() }
        building = [:]
        for p in pipelines.values { p.close() }
        pipelines = [:]
    }

    // MARK: - Pipelines

    private func switchTo(_ locale: String) {
        generation += 1
        dropUtterance()
        if let old = active { cut(old) }
        active = nil
        self.locale = locale
        if let ready = pipelines[locale], ready.alive {
            activate(ready)
            return
        }
        let gen = generation
        onEvent?(.preparing(true))
        Task {
            guard let p = await pipeline(for: locale) else {
                if gen == generation { onEvent?(.preparing(false)) }
                if gen == generation { onEvent?(.error("language-not-supported")) }
                return
            }
            // The page may have moved on (or stopped) while this built.
            guard running, self.locale == locale, active == nil else { return }
            activate(p)
        }
    }

    private func activate(_ p: Pipeline) {
        active = p
        activatedAt = p.feed.fedSeconds
        applyContext(p)
        // People often start answering before the switch has happened. This
        // pipeline was listening all along, so if speech began since the last
        // utterance was dealt with, take what it has already made of it.
        if let onset = p.feed.recentOnset(maxAge: Self.catchUpAge), onset >= p.cutoff {
            dropUtterance()
            consumedThrough = onset
            let held = p.held
            p.held = []
            for h in held where p.isAfterCut(h.result) && h.result.end > onset {
                receive(h.result, into: h.isHelper ? \.helper : \.primary)
            }
        } else if p.held.last?.result.isFinal == false {
            // An unfinished segment is open. Close it (and drop what it
            // heard) before taking speech, or the next answer extends it.
            cut(p)
        } else {
            // Nothing to close. Don't finalize anyway: doing that just as
            // speech starts can leave the transcriber with no result at all.
            consumedThrough = p.feed.fedSeconds
        }
        onEvent?(.preparing(false))
        syncRoute()
        prewarmCounterpart(of: p.locale)
    }

    /// Point the mic at every live pipeline while running, none otherwise.
    private func syncRoute() {
        route.set(running ? pipelines.values.filter(\.alive).map(\.feed) : [])
    }

    /// WaniKani alternates languages card by card, so build the other one in
    /// the background once the first is listening.
    private func prewarmCounterpart(of locale: String) {
        let other: String
        if locale.hasPrefix("ja") { other = "en-US" } else if locale.hasPrefix("en") { other = "ja-JP" } else { return }
        guard pipelines[other]?.alive != true else { return }
        Task { _ = await pipeline(for: other) }
    }

    private func pipeline(for locale: String) async -> Pipeline? {
        if let p = pipelines[locale], p.alive { return p }
        let epoch = shutdownCount
        if let task = building[locale] {
            let p = await task.value
            return epoch == shutdownCount ? p : nil
        }
        let task = Task { () -> Pipeline? in
            do {
                return try await buildMakingRoom(locale: locale)
            } catch {
                NSLog("[kikoe] analyzer start failed for \(locale): \(error)")
                return nil
            }
        }
        building[locale] = task
        let p = await task.value
        guard epoch == shutdownCount else {
            // Shut down while this built: nothing owns it now.
            p?.close()
            return nil
        }
        building[locale] = nil
        if let p { pipelines[locale] = p }
        syncRoute()
        return p
    }

    /// iOS caps how many recognizers an app can hold at once. On some devices
    /// (an M1 iPad Air) Japanese with dictation assist fills it, so English
    /// can't be built alongside. When the language the page is waiting on
    /// doesn't fit, close the other one and try again; a background prewarm
    /// that doesn't fit just fails.
    private func buildMakingRoom(locale id: String) async throws -> Pipeline {
        do {
            return try await build(locale: id)
        } catch let error as NSError where error.domain == SFSpeechErrorDomain
            && error.code == Self.tooManyRecognizers && locale == id && !pipelines.isEmpty {
            NSLog("[kikoe] no room for a \(id) recognizer; closing the others")
            let others = pipelines.filter { $0.key != id }
            for key in others.keys { pipelines[key] = nil }
            syncRoute()
            for p in others.values { await p.close()?.value }
            return try await build(locale: id)
        }
    }

    private func build(locale id: String) async throws -> Pipeline {
        let locale = Locale(identifier: id)
        let primaryModule = makeModule(locale: id)
        try await prepare(primaryModule, locale: locale)
        var helperModule: DictationTranscriber?
        if dictationAssist, !usesDictation(id), id.hasPrefix("ja") {
            let m = DictationTranscriber(locale: locale, contentHints: [.shortForm], transcriptionOptions: [],
                                         reportingOptions: [.volatileResults, .alternativeTranscriptions, .frequentFinalization],
                                         attributeOptions: [])
            do {
                try await prepare(m, locale: locale)
                helperModule = m
            } catch {
                NSLog("[kikoe] dictation assist unavailable: \(error)")
            }
        }
        let modules: [any SpeechModule] = [primaryModule] + (helperModule.map { [$0] } ?? [])
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules) else {
            throw NSError(domain: "kikoe", code: 1, userInfo: [NSLocalizedDescriptionKey: "no audio format"])
        }
        let analyzer = SpeechAnalyzer(modules: modules,
                                      options: .init(priority: .userInitiated, modelRetention: .processLifetime))
        // Load the models now rather than on the first word.
        try await analyzer.prepareToAnalyze(in: format)
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        let feed = AudioFeed(input: continuation, format: format)
        let p = Pipeline(locale: id, analyzer: analyzer, feed: feed)
        feed.onEndpoint = { [weak self, weak p] seconds in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    // Inactive pipelines finalize too, so they never sit on
                    // an open segment across a language switch.
                    guard let self, let p, p.alive else { return }
                    Task { try? await p.analyzer.finalize(through: CMTime(seconds: seconds, preferredTimescale: 48_000)) }
                }
            }
        }
        p.tasks.append(listen(to: primaryModule, in: p, isHelper: false))
        if let helperModule { p.tasks.append(listen(to: helperModule, in: p, isHelper: true)) }
        try await analyzer.start(inputSequence: stream)
        NSLog("[kikoe] analyzer ready for \(id)\(helperModule == nil ? "" : " with dictation assist")")
        return p
    }

    private func listen(to module: any SpeechModule, in p: Pipeline, isHelper: Bool) -> Task<Void, Never> {
        Task { [weak self] in
            do {
                for try await r in Self.results(of: module) {
                    guard let self, p.isAfterCut(r) else { continue }
                    guard self.active === p else {
                        p.hold(r, isHelper: isHelper)
                        continue
                    }
                    if r.end <= self.consumedThrough { continue }
                    if p.feed.fedSeconds - self.activatedAt < Self.settleAfterSwitch,
                       !p.feed.heardSpeech(since: self.consumedThrough) { continue }
                    if isHelper {
                        self.receive(r, into: \.helper)
                    } else {
                        self.receive(r, into: \.primary)
                    }
                }
            } catch {
                NSLog("[kikoe] analyzer results ended for \(p.locale): \(error)")
            }
            // A pipeline whose results stopped is no use; rebuild on demand.
            guard let self, p.alive else { return }
            p.close()
            if self.pipelines[p.locale] === p { self.pipelines[p.locale] = nil }
            self.syncRoute()
            if self.active === p, self.running, let locale = self.locale {
                self.active = nil
                try? await Task.sleep(for: .milliseconds(500))
                if self.running, self.active == nil, self.locale == locale { self.switchTo(locale) }
            }
        }
    }

    /// Drop everything up to now on this pipeline's clock and close the
    /// segment in progress, so speech after the cut starts a new result
    /// instead of extending the dropped one.
    private func cut(_ p: Pipeline) {
        let now = p.feed.fedSeconds
        p.cutoff = now
        p.held = []
        if p === active { consumedThrough = now }
        p.feed.resetEndpointing()
        Task {
            do { try await p.analyzer.finalize(through: nil) } catch { NSLog("[kikoe] finalize failed: \(error)") }
        }
    }

    private func applyContext(_ p: Pipeline) {
        let hints = self.hints
        Task {
            let ctx = AnalysisContext()
            ctx.contextualStrings[.general] = hints
            do { try await p.analyzer.setContext(ctx) } catch { NSLog("[kikoe] setContext failed: \(error)") }
        }
    }

    // MARK: - Results

    /// Folds one result into its module's segments and tells the page.
    private func receive(_ r: TranscriberResult, into keyPath: ReferenceWritableKeyPath<AnalyzerSpeechEngine, Segments>) {
        let texts = dedupe([r.text] + r.alternatives).filter { !isPunctuationOnly($0) }
        let separator = (locale ?? "").hasPrefix("ja") ? "" : " "
        guard self[keyPath: keyPath].add(texts, isFinal: r.isFinal, end: r.end, separator: separator,
                                         emptyTop: isPunctuationOnly(r.text)) else { return }
        if utteranceId == nil { utteranceId = r.start }
        let transcripts = merged
        guard !transcripts.isEmpty else { return }
        onEvent?(.result(transcripts: transcripts, isFinal: false, resultId: resultId))

        // A non-final repeat of what is already pending keeps its original
        // deadline; otherwise noise that keeps re-reporting the same words
        // would postpone the final, and commands only run from finals.
        let repeated = !r.isFinal && flushTask != nil && transcripts == lastLive
        lastLive = transcripts
        if repeated { return }

        flushTask?.cancel()
        let hasFinal = primary.hasFinal || helper.hasFinal
        let wait = r.isFinal ? Self.utteranceGap : hasFinal ? Self.volatileTimeout : Self.unfinalizedTimeout
        let gen = generation
        let feed = active?.feed
        let heardAt = feed?.fedSeconds ?? 0
        let hurry = r.isFinal && (locale ?? "").hasPrefix("en")
        flushTask = Task { [weak self] in
            try? await Task.sleep(for: hurry ? Self.quietGap : wait)
            // Still talking: give the next words time to arrive.
            if hurry, !Task.isCancelled, feed?.heardSpeech(since: heardAt) == true {
                try? await Task.sleep(for: wait)
            }
            guard !Task.isCancelled, let self, gen == self.generation else { return }
            self.flush()
            // The transcriber still holds that audio as unfinished; cut it,
            // so its late final is dropped and the next answer doesn't start
            // with this one's words.
            if !r.isFinal, let active = self.active { self.cut(active) }
        }
    }

    /// SpeechTranscriber's alternatives first (the better model), then
    /// Dictation's.
    private var merged: [String] { dedupe(primary.transcripts + helper.transcripts) }
    private var resultId: String { "analyzer:\(generation):\(utteranceId ?? 0)" }

    private func flush() {
        let transcripts = merged
        let id = resultId
        let end = max(primary.end, helper.end)
        consumedThrough = max(consumedThrough, end)
        dropUtterance()
        // The page is about to get this utterance, so the other languages'
        // take on the same audio is spent too.
        if let active {
            let age = max(0, active.feed.fedSeconds - end)
            for p in pipelines.values where p !== active {
                p.cutoff = max(p.cutoff, p.feed.fedSeconds - age)
            }
        }
        guard !transcripts.isEmpty else { return }
        onEvent?(.result(transcripts: transcripts, isFinal: true, resultId: id))
    }

    private func dropUtterance() {
        flushTask?.cancel()
        flushTask = nil
        lastLive = []
        primary = Segments()
        helper = Segments()
        utteranceId = nil
    }

    // MARK: - Modules

    private func makeModule(locale id: String) -> any SpeechModule {
        let locale = Locale(identifier: id)
        if usesDictation(id) {
            return DictationTranscriber(locale: locale, contentHints: [.shortForm], transcriptionOptions: [],
                                        reportingOptions: [.volatileResults, .alternativeTranscriptions, .frequentFinalization],
                                        attributeOptions: [])
        }
        return SpeechTranscriber(locale: locale, transcriptionOptions: [],
                                 reportingOptions: [.volatileResults, .alternativeTranscriptions, .fastResults],
                                 attributeOptions: [])
    }

    private func prepare(_ module: any SpeechModule, locale: Locale) async throws {
        let isDictation = module is DictationTranscriber
        let supported = isDictation ? await DictationTranscriber.supportedLocales : await SpeechTranscriber.supportedLocales
        let installed = isDictation ? await DictationTranscriber.installedLocales : await SpeechTranscriber.installedLocales
        let id = locale.identifier(.bcp47)
        NSLog("[kikoe] \(isDictation ? "Dictation" : "Speech")Transcriber \(id): supported=\(supported.contains { $0.identifier(.bcp47) == id }) installed=\(installed.contains { $0.identifier(.bcp47) == id }) available=\(SpeechTranscriber.isAvailable)")
        // Assets are per-locale and must be reserved before they can be
        // checked or downloaded ("not subscribed to transcription.<locale>").
        if !(await AssetInventory.reservedLocales).contains(where: { $0.identifier(.bcp47) == id }) {
            _ = try? await AssetInventory.reserve(locale: locale)
        }
        let status = await AssetInventory.status(forModules: [module])
        NSLog("[kikoe] asset status \(status)")
        if let req = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
            NSLog("[kikoe] downloading assets…")
            try await req.downloadAndInstall()
            NSLog("[kikoe] assets installed")
        }
    }

    /// Flattens the two transcribers' (differently typed) result streams.
    private static func results(of module: any SpeechModule) -> AsyncThrowingStream<TranscriberResult, Error> {
        AsyncThrowingStream { cont in
            let task = Task {
                do {
                    if let m = module as? DictationTranscriber {
                        for try await r in m.results {
                            cont.yield(TranscriberResult(text: String(r.text.characters),
                                                         alternatives: r.alternatives.map { String($0.characters) },
                                                         isFinal: r.isFinal, start: r.range.start.seconds,
                                                         end: r.range.end.seconds))
                        }
                    } else if let m = module as? SpeechTranscriber {
                        for try await r in m.results {
                            cont.yield(TranscriberResult(text: String(r.text.characters),
                                                         alternatives: r.alternatives.map { String($0.characters) },
                                                         isFinal: r.isFinal, start: r.range.start.seconds,
                                                         end: r.range.end.seconds))
                        }
                    }
                    cont.finish()
                } catch {
                    cont.finish(throwing: error)
                }
            }
            cont.onTermination = { _ in task.cancel() }
        }
    }

    // MARK: - Probe

    func transcribe(buffers: [AVAudioPCMBuffer], locale: String, hints: [String]) async throws -> [String] {
        let module = makeModule(locale: locale)
        try await prepare(module, locale: Locale(identifier: locale))
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else { return [] }
        NSLog("[kikoe] analyzer format \(format)")
        let analyzer = SpeechAnalyzer(modules: [module])
        let ctx = AnalysisContext()
        ctx.contextualStrings[.general] = hints
        try await analyzer.setContext(ctx)
        let collector = Task { () -> [String] in
            var finals: [(String, [String])] = []
            for try await r in Self.results(of: module) {
                NSLog("[kikoe] analyzer result final=\(r.isFinal) \(r.text) \(r.alternatives)")
                if r.isFinal { finals.append((r.text, r.alternatives)) }
            }
            // A single short word should be a single final; if the model split
            // it, join the segments for the top pick.
            guard let first = finals.first else { return [] }
            if finals.count == 1 { return dedupe([first.0] + first.1) }
            return dedupe([finals.map(\.0).joined()] + first.1)
        }
        let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
        var frames: AVAudioFrameCount = 0
        for b in buffers {
            if let c = AudioConvert.convert(b, to: format) { frames += c.frameLength; cont.yield(AnalyzerInput(buffer: c)) }
        }
        NSLog("[kikoe] fed \(frames) frames")
        cont.finish()
        try await analyzer.start(inputSequence: stream)
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        return try await collector.value
    }
}

struct TranscriberResult {
    let text: String
    let alternatives: [String]
    let isFinal: Bool
    let start: Double
    let end: Double
}

/// One module's view of the utterance in progress: the finished segments
/// joined so far, plus the latest (possibly volatile) one on the end.
///
/// The joins keep the alternatives of every segment, not just the top one:
/// SpeechTranscriber hears かい as は (alternatives か, 会) then い。, and
/// only the か + い pairing is the answer.
struct Segments {
    static let maxFinishedAlternatives = 5
    static let maxTranscripts = 10

    /// Ranked joins of the finished segments, trailing punctuation removed.
    private var finished: [String] = []
    private(set) var transcripts: [String] = []
    private(set) var hasFinal = false
    private(set) var end: Double = 0
    /// The segment in progress as last heard, before its final.
    ///
    /// SpeechTranscriber's English finals often lose the word its volatile
    /// result had right: "Water." finalizes as "." or "to.". A
    /// punctuation-only final used to be dropped, leaving the answer waiting
    /// for a final that never came, and "to." was graded as a miss. The
    /// final now keeps these as alternatives after its own.
    private var volatile: [String] = []

    /// Returns false when there was nothing to add.
    @discardableResult
    mutating func add(_ texts: [String], isFinal: Bool, end: Double, separator: String,
                      emptyTop: Bool = false) -> Bool {
        var texts = texts
        if isFinal {
            // A stray fragment ("to.") where the live text had a real word
            // goes behind it, so the page shows (and ranks first) what the
            // user watched appear. Every alternative is still matched.
            if let live = volatile.first, !Self.isStrayFragment(live),
               emptyTop || Self.isStrayFragment(texts.first) || Self.isPadded(texts.first, live) {
                texts = dedupe(volatile + texts)
            } else {
                texts = dedupe(texts + volatile)
            }
            volatile = []
        } else if !texts.isEmpty {
            volatile = texts
        }
        guard !texts.isEmpty else { return false }
        transcripts = Self.join(finished, texts, separator: separator)
        self.end = max(self.end, end)
        if isFinal, !transcripts.isEmpty {
            hasFinal = true
            // Each finished segment ends in its own 。 or full stop; drop it
            // where the next segment joins on.
            finished = dedupe(transcripts.prefix(Self.maxFinishedAlternatives).map {
                String($0.reversed().drop { ".,!?;:。、！？".contains($0) }.reversed())
            })
        }
        return true
    }

    /// One or two ASCII letters, ignoring punctuation: what SpeechTranscriber's
    /// English finals degrade to ("to.", "a"). Japanese is never matched.
    static func isStrayFragment(_ text: String?) -> Bool {
        guard let text else { return false }
        let letters = text.filter { !".,!?;:。、！？ ".contains($0) }
        return letters.count <= 2 && letters.allSatisfy { $0.isASCII && $0.isLetter }
    }

    /// Whether `text` is just `live` with stray fragments in front of it
    /// ("to.. Below"), which a segment that opened on silence can produce.
    static func isPadded(_ text: String?, _ live: String) -> Bool {
        guard let text else { return false }
        func words(_ s: String) -> [String] {
            s.lowercased().split { " .,!?;:。、！？".contains($0) }.map(String.init)
        }
        var rest = words(text)[...]
        let count = rest.count
        while let first = rest.first, rest.count > words(live).count, isStrayFragment(first) { rest.removeFirst() }
        return rest.count < count && Array(rest) == words(live)
    }

    /// Every prefix × segment pairing, best combined rank first, so the
    /// recognizer's own top pick stays first.
    static func join(_ prefixes: [String], _ texts: [String], separator: String) -> [String] {
        guard !prefixes.isEmpty else { return dedupe(texts) }
        var pairs: [(rank: Int, text: String)] = []
        for (i, p) in prefixes.enumerated() {
            for (j, t) in texts.enumerated() { pairs.append((i + j, p + separator + t)) }
        }
        let ranked = pairs.enumerated().sorted { ($0.element.rank, $0.offset) < ($1.element.rank, $1.offset) }
        return Array(dedupe(ranked.map(\.element.text)).prefix(maxTranscripts))
    }
}

/// One warm analyzer for one language.
@available(iOS 26, *)
@MainActor
final class Pipeline {
    let locale: String
    let analyzer: SpeechAnalyzer
    let feed: AudioFeed
    var tasks: [Task<Void, Never>] = []
    /// Results starting before this (seconds on this analyzer's clock)
    /// belong to an utterance that was cut off.
    var cutoff: Double = 0
    /// What this pipeline made of the last few seconds while another was
    /// active.
    var held: [(result: TranscriberResult, isHelper: Bool)] = []
    private(set) var alive = true

    init(locale: String, analyzer: SpeechAnalyzer, feed: AudioFeed) {
        self.locale = locale
        self.analyzer = analyzer
        self.feed = feed
    }

    /// The transcriber's times come back rounded, so a result starting right
    /// at the cut can read as a hair before it.
    func isAfterCut(_ result: TranscriberResult) -> Bool { result.start >= cutoff - 0.01 }

    func hold(_ result: TranscriberResult, isHelper: Bool) {
        let oldest = feed.fedSeconds - 5
        held = held.filter { $0.result.end > oldest } + [(result, isHelper)]
    }

    /// Returns the teardown, for a caller that needs the recognizer freed.
    @discardableResult
    func close() -> Task<Void, Never>? {
        guard alive else { return nil }
        alive = false
        feed.finish()
        for t in tasks { t.cancel() }
        let analyzer = self.analyzer
        return Task { await analyzer.cancelAndFinishNow() }
    }
}

/// What the audio thread touches for one analyzer: format conversion, the
/// input stream, its clock and the endpointer. Everything is behind a lock;
/// the main actor only reads the clock and resets the endpointer.
///
/// The analyzer's clock only advances while this feed is the active one: it
/// counts the audio actually fed, which is what the analyzer's result ranges
/// are measured in.
@available(iOS 26, *)
final class AudioFeed: @unchecked Sendable {
    private let lock = NSLock()
    private let input: AsyncStream<AnalyzerInput>.Continuation
    private let format: AVAudioFormat
    private var converter: AVAudioConverter?
    private var fed: Double = 0
    private var endpointer = EndpointDetector()
    /// Where the latest run of speech began and was last heard, on this
    /// clock. Unlike the endpointer's counts, these survive a cut.
    private var onset: Double?
    private var lastVoiced = 0.0
    /// A quieter stretch than this is a pause within one run of speech.
    private static let runGap = 0.3
    /// Called (on the audio thread) with the clock time an utterance ended.
    var onEndpoint: (@Sendable (Double) -> Void)?

    init(input: AsyncStream<AnalyzerInput>.Continuation, format: AVAudioFormat) {
        self.input = input
        self.format = format
    }

    var fedSeconds: Double { lock.withLock { fed } }

    func resetEndpointing() { lock.withLock { endpointer.reset() } }

    func heardSpeech(since time: Double) -> Bool {
        lock.withLock { lastVoiced > time }
    }

    /// When the latest run of speech began, if it was heard in the last
    /// `maxAge` seconds.
    func recentOnset(maxAge: Double) -> Double? {
        lock.withLock { fed - lastVoiced <= maxAge ? onset : nil }
    }

    func ingest(_ buffer: AVAudioPCMBuffer, rms: Float) {
        let endpoint: Double? = lock.withLock {
            guard let converted = convert(buffer) else { return nil }
            fed += Double(converted.frameLength) / format.sampleRate
            input.yield(AnalyzerInput(buffer: converted))
            let seconds = Double(buffer.frameLength) / buffer.format.sampleRate
            let ended = endpointer.push(rms: rms, seconds: seconds)
            if endpointer.voiced {
                if onset == nil || fed - seconds - lastVoiced > Self.runGap { onset = fed - seconds }
                lastVoiced = fed
            }
            return ended ? fed : nil
        }
        if let endpoint { onEndpoint?(endpoint) }
    }

    func finish() { input.finish() }

    /// Streaming conversion: one converter kept across buffers (so the
    /// resampler's state carries over), fed one buffer per call.
    private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buffer.format == format {
            // The tap may reuse its buffer once the callback returns.
            return copy(buffer)
        }
        if converter == nil || converter?.inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: format)
        }
        guard let converter else { return nil }
        let ratio = format.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var consumed = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if consumed { status.pointee = .noDataNow; return nil }
            consumed = true
            status.pointee = .haveData
            return buffer
        }
        return error == nil ? out : nil
    }

    private func copy(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let out = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else { return nil }
        out.frameLength = buffer.frameLength
        let src = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: buffer.audioBufferList))
        let dst = UnsafeMutableAudioBufferListPointer(out.mutableAudioBufferList)
        for (s, d) in zip(src, dst) {
            if let sd = s.mData, let dd = d.mData { memcpy(dd, sd, Int(min(s.mDataByteSize, d.mDataByteSize))) }
        }
        return out
    }
}

/// Decides when the user has stopped talking, from the mic's RMS level.
///
/// Speech is anything well above a running noise floor (which drops at once
/// to the quietest level heard and creeps back up slowly, so it follows a
/// noisy room without mistaking speech for noise). After at least
/// `minSpeech` of speech, `endSilence` of non-speech is an endpoint.
///
/// A missed endpoint (a noisy room that never goes quiet) just leaves the
/// transcriber to finalize on its own, as before. An early one (a pause
/// mid-phrase) splits the utterance into segments, which the engine joins
/// back together.
struct EndpointDetector {
    /// Low enough for a one-syllable answer: said softly, only a sliver of it
    /// clears the threshold, and with no endpoint the transcriber often never
    /// reports it.
    static let minSpeech = 0.06
    static let endSilence = 0.45
    /// How far above the noise floor counts as speech, and the quietest
    /// level that can count at all.
    static let marginDb: Float = 10
    static let minSpeechDb: Float = -50
    /// How fast the floor rises when the room gets louder, in dB/s.
    static let floorRise: Float = 3

    /// Starts above anything real, so the first buffers set it.
    private var floorDb: Float = 0
    private var speech = 0.0
    private var silence = 0.0

    /// Whether the last buffer pushed was speech.
    private(set) var voiced = false

    /// Forget the utterance in progress; the noise floor carries over.
    mutating func reset() {
        speech = 0
        silence = 0
    }

    /// Returns true on the buffer that completes an endpoint.
    mutating func push(rms: Float, seconds: Double) -> Bool {
        let db = 20 * log10(max(rms, 1e-6))
        if db < floorDb {
            floorDb = db
        } else {
            floorDb += Self.floorRise * Float(seconds)
        }
        let isSpeech = db > max(floorDb + Self.marginDb, Self.minSpeechDb)
        voiced = isSpeech
        if isSpeech {
            speech += seconds
            silence = 0
            return false
        }
        guard speech >= Self.minSpeech else {
            // A click or a breath: let it fade rather than accumulate.
            speech = max(0, speech - seconds)
            return false
        }
        silence += seconds
        guard silence >= Self.endSilence else { return false }
        speech = 0
        silence = 0
        return true
    }
}
