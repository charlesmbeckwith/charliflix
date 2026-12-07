import AVFoundation
import AVKit
import Combine
import Foundation

/// Owns one player for both the channel browser and native fullscreen UI.
@MainActor
final class PlaybackStore: ObservableObject {
    enum Phase: Equatable {
        case idle, loading, playing, paused
        case failed(String)
    }

    let player = AVPlayer()
    @Published private(set) var channel: TVChannel?
    @Published private(set) var phase: Phase = .idle
    @Published private(set) var feedLabel = ""
    @Published private(set) var archive: TVArchiveDescriptor?
    @Published private(set) var isTimeShifted = false
    @Published var isFullscreen = false
    @Published private(set) var isPictureInPicture = false
    @Published var fitToScreen: Bool {
        didSet { defaults.set(fitToScreen, forKey: Self.fitKey) }
    }

    var onUnauthorized: (() -> Void)?
    var videoGravity: AVLayerVideoGravity { fitToScreen ? .resizeAspectFill : .resizeAspect }
    var hasVideo: Bool { player.currentItem != nil }
    var isPlaying: Bool { player.timeControlStatus == .playing }
    var phaseText: String {
        switch phase {
        case .idle: return "Ready to watch"
        case .loading: return "Tuning in…"
        case .playing: return isTimeShifted ? "Time shifted" : "Now watching"
        case .paused: return "Paused"
        case .failed: return "Unavailable"
        }
    }

    private static let feedKey = "charliflix.tv.working-feeds.v1"
    private static let fitKey = "charliflix.tv.fit.v1"
    private let api: CharliflixAPI
    private let defaults: UserDefaults
    private var goodFeeds: [String: String]
    private var feeds: [TVFeed] = []
    private var feedIndex = 0
    private var generation = UUID()
    private var tuneTask: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private var statusObservation: NSKeyValueObservation?
    private var timeControlObservation: NSKeyValueObservation?
    private var notifications: [NSObjectProtocol] = []
    private var timeObserver: Any?
    private var playIntent = false
    private var preparing = false
    private var initialSeek = false
    private var descriptorReceivedAt = Date()
    private var archiveDeadline: Date?
    private var archiveSelection: String?
    private var lastSample: (position: Double, time: Date)?
    private var advancingFeedSeconds = 0.0
    private var qualifiedFeed = false
    private var lastProgressAt = Date()
    private var presentationIntent: (generation: UUID, playing: Bool)?

    init(api: CharliflixAPI, defaults: UserDefaults = .standard) {
        self.api = api
        self.defaults = defaults
        self.fitToScreen = defaults.bool(forKey: Self.fitKey)
        let saved = defaults.dictionary(forKey: Self.feedKey) as? [String: String] ?? [:]
        self.goodFeeds = Dictionary(uniqueKeysWithValues: saved.sorted(by: { $0.key < $1.key }).prefix(500).filter {
            Self.validChannel($0.key) && Self.validFeed($0.value)
        })
        player.automaticallyWaitsToMinimizeStalling = true
        timeControlObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.timeControlChanged() }
        }
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 1, preferredTimescale: 600), queue: .main) { [weak self] time in
            Task { @MainActor in self?.sample(position: time.seconds) }
        }
        do { try AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback) }
        catch { /* Native playback still exposes a recoverable system error. */ }
    }

    func watch(_ selected: TVChannel, blockID: String? = nil, fullscreen: Bool = true, autoplay: Bool = true) {
        guard selected.enabled else { return }
        channel = selected
        archiveSelection = blockID
        playIntent = autoplay
        isTimeShifted = false
        feeds = selected.feeds.filter { $0.enabled != false }
        if let remembered = goodFeeds[selected.id], let index = feeds.firstIndex(where: { $0.id == remembered }) {
            feeds.insert(feeds.remove(at: index), at: 0)
        } else if let index = feeds.firstIndex(where: { $0.id == selected.defaultFeed }) {
            feeds.insert(feeds.remove(at: index), at: 0)
        }
        feedIndex = 0
        loadCurrentSource(firstAttempt: true)
        if fullscreen { enterFullscreen() }
    }

    func retry() {
        guard let channel else { return }
        watch(channel, blockID: archiveSelection, fullscreen: isFullscreen, autoplay: true)
    }

    func togglePlayback() {
        presentationIntent = nil
        guard channel != nil else { return }
        if player.rate > 0 || playIntent && phase == .loading {
            playIntent = false
            player.pause()
            watchdog?.cancel()
            phase = .paused
        } else {
            if case .failed = phase { retry(); return }
            playIntent = true
            lastSample = nil
            lastProgressAt = Date()
            if let archiveDeadline, !isTimeShifted, archive?.mode == "rotation", archiveDeadline <= Date() {
                loadCurrentSource(firstAttempt: true)
            } else {
                player.play()
                armWatchdog(seconds: archive == nil ? 35 : 120)
            }
        }
    }

    func returnToRotation() {
        guard let channel, channel.id == "1054" else { return }
        let playing = playIntent || player.rate > 0
        watch(channel, fullscreen: isFullscreen, autoplay: playing)
    }

    func nextArchiveBlock() {
        guard let channel, let next = archive?.nextBlockId else { return }
        watch(channel, blockID: next, fullscreen: isFullscreen, autoplay: playIntent || player.rate > 0)
    }

    func enterFullscreen() {
        guard channel != nil else { return }
        presentationIntent = (generation, player.rate > 0 || playIntent && phase == .loading)
        isFullscreen = true
    }

    func leaveFullscreen() {
        guard isFullscreen else { return }
        presentationIntent = (generation, player.rate > 0 || playIntent && phase == .loading)
        isFullscreen = false
    }

    func finishPresentationTransition() {
        guard let intention = presentationIntent else { return }
        presentationIntent = nil
        guard intention.generation == generation, intention.playing, playIntent, player.currentItem != nil else { return }
        if player.rate == 0 && !preparing { player.play() }
    }

    func setPictureInPicture(_ active: Bool) { isPictureInPicture = active }

    func backgrounded() {
        guard !isPictureInPicture else { return }
        presentationIntent = nil
        playIntent = false
        player.pause()
        watchdog?.cancel()
        lastSample = nil
        if channel != nil { phase = .paused }
    }

    func stop() {
        generation = UUID()
        tuneTask?.cancel(); tuneTask = nil
        watchdog?.cancel(); watchdog = nil
        clearItemObservers()
        playIntent = false
        preparing = false
        presentationIntent = nil
        player.pause()
        player.replaceCurrentItem(with: nil)
        channel = nil
        archive = nil
        archiveSelection = nil
        archiveDeadline = nil
        feedLabel = ""
        phase = .idle
        isFullscreen = false
        isTimeShifted = false
        lastSample = nil
    }

    private func loadCurrentSource(firstAttempt: Bool) {
        guard let selected = channel else { return }
        generation = UUID()
        let current = generation
        tuneTask?.cancel()
        watchdog?.cancel()
        clearItemObservers()
        preparing = true
        initialSeek = false
        lastSample = nil
        advancingFeedSeconds = 0
        qualifiedFeed = false
        lastProgressAt = Date()
        phase = .loading
        player.pause()
        player.replaceCurrentItem(with: nil)
        archive = nil
        archiveDeadline = nil

        if selected.id != "1054" && feeds.isEmpty {
            preparing = false
            phase = .failed("This channel does not have an available feed. Choose another channel or retry later.")
            return
        }
        let selection = archiveSelection
        let feed = selected.id == "1054" ? nil : feeds[feedIndex]
        feedLabel = feed?.label ?? "Archive rotation"
        tuneTask = Task { [weak self] in
            guard let self else { return }
            do {
                let url: URL
                if selected.id == "1054" {
                    let descriptor = try await api.archiveDescriptor(blockId: selection)
                    guard !Task.isCancelled, current == generation, let media = descriptor.mediaURL else { return }
                    archive = descriptor
                    descriptorReceivedAt = Date()
                    archiveDeadline = descriptorReceivedAt.addingTimeInterval(max(0, Double(descriptor.endsAt - descriptor.serverTime) / 1000))
                    feedLabel = descriptor.mode == "block" ? "Selected archive block" : "Archive rotation"
                    url = media
                } else {
                    guard let feed else { return }
                    // Resolving the URL is local; authorize with the service
                    // before attaching a playable HLS item to AVFoundation.
                    _ = try await api.validateSession()
                    guard !Task.isCancelled, current == generation else { return }
                    url = try await api.liveURL(channel: selected.id, feed: feed.id)
                }
                guard !Task.isCancelled, current == generation else { return }
                let cookies = await api.authorizedCookies(for: url)
                guard !Task.isCancelled, current == generation else { return }
                // The core returns cookies only for the fixed Charliflix origin.
                // Direct Archive.org recordings receive no Charliflix cookies.
                let asset = AVURLAsset(url: url, options: cookies.isEmpty ? [:] : [AVURLAssetHTTPCookiesKey: cookies])
                let item = AVPlayerItem(asset: asset)
                if let archive {
                    item.forwardPlaybackEndTime = CMTime(seconds: archive.trimEnd, preferredTimescale: 600)
                    item.reversePlaybackEndTime = CMTime(seconds: archive.trimStart, preferredTimescale: 600)
                    setMetadata(item, title: archive.programTitle, channel: selected.name)
                } else { setMetadata(item, title: selected.currentProgramme?.title ?? selected.name, channel: selected.name) }
                installItemObservers(item, generation: current)
                player.replaceCurrentItem(with: item)
                armWatchdog(seconds: selected.id == "1054" ? 120 : firstAttempt ? 35 : 15)
            } catch {
                guard !Task.isCancelled, current == generation else { return }
                if let failure = error as? APIError, failure == .unauthorized { stop(); onUnauthorized?(); return }
                sourceFailed()
            }
        }
    }

    private func installItemObservers(_ item: AVPlayerItem, generation current: UUID) {
        statusObservation = item.observe(\.status, options: [.initial, .new]) { [weak self, weak item] _, _ in
            Task { @MainActor in
                guard let self, let item, self.generation == current, self.player.currentItem === item else { return }
                switch item.status {
                case .readyToPlay: self.itemReady(item, generation: current)
                case .failed: self.sourceFailed()
                default: break
                }
            }
        }
        let center = NotificationCenter.default
        notifications.append(center.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.itemEnded(generation: current) }
        })
        notifications.append(center.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor in guard let self, self.generation == current else { return }; self.sourceFailed() }
        })
        notifications.append(center.addObserver(forName: .AVPlayerItemTimeJumped, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.timeJumped(generation: current) }
        })
    }

    private func clearItemObservers() {
        statusObservation = nil
        for token in notifications { NotificationCenter.default.removeObserver(token) }
        notifications.removeAll()
    }

    private func itemReady(_ item: AVPlayerItem, generation current: UUID) {
        guard preparing, !initialSeek else { return }
        if let archive {
            initialSeek = true
            let target = archive.initialSeek(elapsed: Date().timeIntervalSince(descriptorReceivedAt))
            let duration = item.duration.seconds
            guard !duration.isFinite || target < duration else { sourceFailed(); return }
            if archive.mode == "rotation", let archiveDeadline, archiveDeadline <= Date() {
                loadCurrentSource(firstAttempt: true); return
            }
            player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
                Task { @MainActor in
                    guard let self, current == self.generation else { return }
                    self.initialSeek = false
                    guard finished else { self.sourceFailed(); return }
                    self.preparing = false
                    if self.playIntent { self.player.play() } else { self.phase = .paused }
                }
            }
        } else {
            preparing = false
            if playIntent { player.play() } else { phase = .paused }
        }
    }

    private func timeControlChanged() {
        guard channel != nil else { return }
        if case .failed = phase { return }
        switch player.timeControlStatus {
        case .playing:
            playIntent = true
            phase = .playing
            lastProgressAt = Date()
            // Native AVKit controls do not call togglePlayback(). Restart the
            // single recovery task after Play as well as app-owned controls.
            armWatchdog(seconds: archive == nil ? 35 : 60)
        case .waitingToPlayAtSpecifiedRate:
            if !preparing {
                playIntent = true
                lastSample = nil
                lastProgressAt = Date()
                armWatchdog(seconds: archive == nil ? 35 : 60)
            }
            if playIntent { phase = .loading }
        case .paused:
            guard !preparing, presentationIntent == nil else { return }
            let endpoint = archive?.trimEnd ?? player.currentItem?.duration.seconds ?? .infinity
            let atEnd = endpoint.isFinite && player.currentTime().seconds >= endpoint - 0.2
            if !atEnd {
                playIntent = false
                phase = .paused
                watchdog?.cancel()
            }
        @unknown default: break
        }
    }

    private func sample(position: Double) {
        guard channel != nil, position.isFinite, !preparing, !initialSeek else { lastSample = nil; return }
        if let archive, position < archive.trimStart - 0.25 {
            player.seek(to: CMTime(seconds: archive.trimStart, preferredTimescale: 600)); lastSample = nil; return
        }
        guard player.timeControlStatus == .playing, player.rate > 0 else { lastSample = nil; return }
        let now = Date()
        let current = generation
        defer { if current == generation { lastSample = (position, now) } }
        if let archive, position >= archive.trimEnd - 0.05 { itemEnded(generation: generation); return }
        if !isTimeShifted, archive?.mode == "rotation", let archiveDeadline, archiveDeadline <= now {
            loadCurrentSource(firstAttempt: true); return
        }
        guard let before = lastSample else { return }
        let wall = now.timeIntervalSince(before.time), media = position - before.position
        guard wall > 0, wall <= 5, media > 0.05, media <= wall * 1.5 + 0.5 else { return }
        lastProgressAt = now
        phase = .playing
        if archive == nil, !qualifiedFeed, let channel, feedIndex < feeds.count {
            advancingFeedSeconds += min(wall, media)
            if advancingFeedSeconds >= 10 {
                qualifiedFeed = true
                goodFeeds[channel.id] = feeds[feedIndex].id
                if goodFeeds.count > 500 {
                    for key in goodFeeds.keys.sorted() where key != channel.id && goodFeeds.count > 500 { goodFeeds.removeValue(forKey: key) }
                }
                defaults.set(goodFeeds, forKey: Self.feedKey)
            }
        }
    }

    private func timeJumped(generation current: UUID) {
        guard current == generation, !preparing, !initialSeek, let archive else { return }
        lastSample = nil
        let position = player.currentTime().seconds
        guard position.isFinite else { return }
        if position < archive.trimStart { player.seek(to: CMTime(seconds: archive.trimStart, preferredTimescale: 600)); return }
        if archive.mode == "rotation", abs(position - archive.initialSeek(elapsed: Date().timeIntervalSince(descriptorReceivedAt))) > 2 {
            isTimeShifted = true
        }
        if playIntent { lastProgressAt = Date(); armWatchdog(seconds: 60) }
    }

    private func itemEnded(generation current: UUID) {
        guard current == generation, let selected = channel, let archive else { return }
        if archive.mode == "block" || isTimeShifted {
            watch(selected, blockID: archive.nextBlockId, fullscreen: isFullscreen, autoplay: true)
        } else { loadCurrentSource(firstAttempt: true) }
    }

    private func sourceFailed() {
        watchdog?.cancel()
        preparing = false
        if archive == nil, channel?.id != "1054", feedIndex + 1 < feeds.count {
            feedIndex += 1
            loadCurrentSource(firstAttempt: false)
        } else {
            generation = UUID()
            clearItemObservers()
            playIntent = false
            initialSeek = false
            player.pause()
            phase = .failed("We couldn’t tune in. The available feeds may be unavailable. Retry or choose another channel.")
        }
    }

    private func armWatchdog(seconds: TimeInterval) {
        watchdog?.cancel()
        let current = generation
        let started = Date()
        watchdog = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 2_000_000_000) } catch { return }
                guard let self, current == generation, playIntent else { return }
                let now = Date()
                if phase == .loading && now.timeIntervalSince(max(started, lastProgressAt)) >= seconds {
                    sourceFailed(); return
                }
                if phase == .playing && now.timeIntervalSince(lastProgressAt) >= (archive == nil ? 35 : 60) {
                    sourceFailed(); return
                }
            }
        }
    }

    private func setMetadata(_ item: AVPlayerItem, title: String, channel: String) {
        let name = AVMutableMetadataItem(); name.identifier = .commonIdentifierTitle; name.value = title as NSString; name.extendedLanguageTag = "und"
        let description = AVMutableMetadataItem(); description.identifier = .commonIdentifierDescription; description.value = channel as NSString; description.extendedLanguageTag = "und"
        item.externalMetadata = [name, description]
    }

    private static func validChannel(_ value: String) -> Bool { value.range(of: "^[a-z0-9][a-z0-9-]{0,63}$", options: .regularExpression) != nil }
    private static func validFeed(_ value: String) -> Bool { value.range(of: "^[a-z][a-z0-9-]{0,31}$", options: .regularExpression) != nil }
}
