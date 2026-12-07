import Combine
import Foundation

/// A fresh TV login never imports another device's local viewer data.
@MainActor
final class TVAppModel: ObservableObject {
    @Published private(set) var signedIn = false
    @Published private(set) var busy = false
    @Published private(set) var restoring = true
    @Published private(set) var profile: TVProfileSnapshot?
    @Published private(set) var session: TVSessionInfo?
    @Published private(set) var channels: [TVChannel] = []
    @Published private(set) var favoriteIDs: [String] = []
    @Published private(set) var selectedID: String?
    @Published private(set) var guideChannels: [TVGuideChannel] = []
    @Published private(set) var searchResults: [TVChannel] = []
    @Published private(set) var searchLoading = false
    @Published private(set) var searchTotal = 0
    @Published private(set) var searchHasMore = false
    @Published private(set) var blocks: [TVArchiveBlock] = []
    @Published private(set) var blocksLoading = false
    @Published private(set) var blocksHasMore = false
    @Published private(set) var favoriteSaving = false
    @Published var message: String?
    @Published var toast: String?
    @Published var advancedArchive: Bool {
        didSet { defaults.set(advancedArchive, forKey: "charliflix.tv.advanced-archive.v1") }
    }

    let playback: PlaybackStore
    let isSmokeMode: Bool
    private let api: CharliflixAPI
    private let defaults: UserDefaults
    private var validationTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?
    private var searchCursor: String?
    private var searchQuery = ""
    private var searchSports = false
    private var searchGeneration = UUID()
    private var blockCursor: String?
    private var blockQuery = ""
    private var blockGeneration = UUID()
    private var identityGeneration = UUID()
    private static let localFavoritesKey = "charliflix.tv.shared-favorites.v1"

    var favorites: [TVChannel] {
        let lookup = Dictionary(channels.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return favoriteIDs.compactMap { lookup[$0] }
    }
    var networks: [TVChannel] {
        channels.filter { !favoriteIDs.contains($0.id) }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
    var selectedChannel: TVChannel? { channels.first { $0.id == selectedID } ?? favorites.first ?? channels.first }
    var displayName: String { profile?.displayName ?? session?.label ?? "Shared access" }

    init(api: CharliflixAPI, isSmokeMode: Bool = false, isHomePreview: Bool = false, defaults: UserDefaults = .standard) {
        self.api = api; self.isSmokeMode = isSmokeMode || isHomePreview; self.defaults = defaults
        self.playback = PlaybackStore(api: api, defaults: defaults)
        self.advancedArchive = defaults.bool(forKey: "charliflix.tv.advanced-archive.v1")
        playback.onUnauthorized = { [weak self] in self?.sessionExpired() }
        #if DEBUG
        if isHomePreview { installOfflineHomePreview() }
        #endif
    }

    func restoreSignIn() async {
        guard restoring else { return }
        defer { restoring = false }
        // No login page or API request is made by an empty install or CI smoke.
        guard !isSmokeMode, await api.hasSessionCookie() else { return }
        busy = true
        defer { busy = false }
        do { try await finishSignIn(try await api.validateSession()) }
        catch { handle(error) }
    }

    func signIn(password: String) async {
        guard !busy else { return }
        guard !isSmokeMode else { message = "This preview is offline. Sign-in is disabled."; return }
        busy = true; message = nil
        defer { busy = false }
        do { try await finishSignIn(try await api.login(password: password)) }
        catch { handle(error) }
    }

    private func finishSignIn(_ info: TVSessionInfo) async throws {
        let expected = identityGeneration
        async let loadedChannels = api.channels()
        async let loadedProfile = api.profile()
        let (list, snapshot) = try await (loadedChannels, loadedProfile)
        guard expected == identityGeneration else { return }
        session = info; profile = snapshot; channels = list
        if let snapshot { favoriteIDs = snapshot.favoriteIDs }
        else if let saved = defaults.stringArray(forKey: Self.localFavoritesKey) {
            favoriteIDs = Array(saved.filter(Self.validChannel).prefix(100))
        } else { favoriteIDs = ["339", "1054", "310", "317", "298", "303"] }
        try await resolveFavorites()
        guard expected == identityGeneration else { return }
        let last = defaults.string(forKey: lastChannelKey)
        selectedID = channels.contains(where: { $0.id == last }) ? last : favorites.first?.id ?? channels.first?.id
        signedIn = true; message = nil
        await refreshGuide()
        startValidation()
    }

    private var lastChannelKey: String { "charliflix.tv.last-channel.v1." + (profile?.profile.id ?? "shared") }

    func select(_ channel: TVChannel) { selectedID = channel.id }
    func watch(_ channel: TVChannel, blockID: String? = nil) {
        guard signedIn, !isSmokeMode else { return }
        select(channel)
        defaults.set(channel.id, forKey: lastChannelKey)
        playback.watch(channel, blockID: blockID)
    }
    func isFavorite(_ channel: TVChannel) -> Bool { favoriteIDs.contains(channel.id) }

    func toggleFavorite(_ channel: TVChannel) async {
        guard signedIn, !favoriteSaving, !isSmokeMode else { return }
        favoriteSaving = true
        defer { favoriteSaving = false }
        let adding = !isFavorite(channel)
        let expected = identityGeneration
        do {
            if profile != nil {
                let updated = try await api.updateFavorite(id: channel.id, add: adding)
                guard expected == identityGeneration else { return }
                profile = updated; favoriteIDs = updated.favoriteIDs
            } else {
                if adding {
                    guard favoriteIDs.count < 100 else { showToast("The shared TV list can hold 100 favorites."); return }
                    favoriteIDs.append(channel.id)
                } else { favoriteIDs.removeAll { $0 == channel.id } }
                defaults.set(favoriteIDs, forKey: Self.localFavoritesKey)
            }
            merge([channel])
            showToast(adding ? "Added \(channel.name) to favorites" : "Removed \(channel.name) from favorites")
        } catch {
            handle(error)
            if signedIn { showToast("Couldn’t confirm the change. A pending save will retry when connected.") }
        }
    }

    func refreshGuide() async {
        guard signedIn, !isSmokeMode else { return }
        let expected = identityGeneration
        let ids = Array(Set(favoriteIDs + channels.prefix(12).map(\.id))).sorted().prefix(50)
        guard !ids.isEmpty else { return }
        do {
            let value = try await api.guide(ids: Array(ids))
            guard expected == identityGeneration else { return }
            guideChannels = value.channels
        } catch {
            if (error as? APIError) == .unauthorized { sessionExpired() }
            // A missing guide must not make playable channels disappear.
        }
    }

    func currentProgramme(_ channel: TVChannel) -> TVProgramme? {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        return guideChannels.first { $0.id == channel.id }?.programmes.first { $0.start <= now && $0.end > now }
            ?? channel.currentProgramme.flatMap { $0.end > now ? $0 : nil }
    }

    func upcomingProgrammes(_ channel: TVChannel) -> [TVProgramme] {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        return Array((guideChannels.first { $0.id == channel.id }?.programmes ?? channel.nextProgrammes ?? []).filter { $0.start > now }.prefix(3))
    }

    func search(query: String, sports: Bool) async {
        guard signedIn, !isSmokeMode else { return }
        searchGeneration = UUID(); searchQuery = String(query.prefix(100)); searchSports = sports
        searchCursor = nil; searchResults = []; searchHasMore = false
        await loadSearchPage(first: true)
    }

    func loadMoreSearch() async { guard searchHasMore else { return }; await loadSearchPage(first: false) }

    private func loadSearchPage(first: Bool) async {
        guard first || !searchLoading else { return }
        let expected = searchGeneration, identity = identityGeneration
        searchLoading = true
        defer { if expected == searchGeneration { searchLoading = false } }
        do {
            let page = try await api.catalog(query: searchQuery, sports: searchSports, cursor: first ? nil : searchCursor)
            guard expected == searchGeneration, identity == identityGeneration, !Task.isCancelled else { return }
            var known = Set(searchResults.map(\.id))
            searchResults += page.channels.filter { known.insert($0.id).inserted }
            searchTotal = page.total; searchCursor = page.nextCursor; searchHasMore = page.nextCursor != nil
            merge(page.channels)
        } catch { if expected == searchGeneration { handle(error) } }
    }

    func searchBlocks(query: String) async {
        guard signedIn, !isSmokeMode else { return }
        blockGeneration = UUID(); blockQuery = String(query.prefix(100)); blocks = []; blockCursor = nil; blocksHasMore = false
        await loadBlockPage(first: true)
    }
    func loadMoreBlocks() async { guard blocksHasMore else { return }; await loadBlockPage(first: false) }
    private func loadBlockPage(first: Bool) async {
        guard first || !blocksLoading else { return }
        let expected = blockGeneration, identity = identityGeneration
        blocksLoading = true
        defer { if expected == blockGeneration { blocksLoading = false } }
        do {
            let page = try await api.archiveBlocks(query: blockQuery, cursor: first ? nil : blockCursor)
            guard expected == blockGeneration, identity == identityGeneration, !Task.isCancelled else { return }
            var known = Set(blocks.map(\.id))
            blocks += page.blocks.filter { known.insert($0.id).inserted }
            blockCursor = page.nextCursor; blocksHasMore = page.nextCursor != nil
        } catch { if expected == blockGeneration { handle(error) } }
    }

    func signOut() async {
        guard !isSmokeMode else { return }
        clearViewer()
        do { try await api.logout() } catch { message = "Signed out on this TV. The server could not be reached." }
    }

    private func resolveFavorites() async throws {
        let expected = identityGeneration
        let missing = favoriteIDs.filter { id in !channels.contains { $0.id == id } }
        for offset in stride(from: 0, to: missing.count, by: 50) {
            let resolved = try await api.resolve(ids: Array(missing[offset..<min(offset + 50, missing.count)]))
            guard expected == identityGeneration else { return }
            merge(resolved)
        }
    }

    private func merge(_ additions: [TVChannel]) {
        var lookup = Dictionary(channels.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for value in additions { lookup[value.id] = value }
        channels = lookup.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    private func startValidation() {
        validationTask?.cancel()
        validationTask = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { return }
                guard let self, self.signedIn else { return }
                let expected = self.identityGeneration
                do {
                    _ = try await self.api.validateSession()
                    // profile() also flushes the exact pending favorite body.
                    let snapshot = try await self.api.profile()
                    guard expected == self.identityGeneration else { continue }
                    if let snapshot {
                        self.profile = snapshot; self.favoriteIDs = snapshot.favoriteIDs
                        try await self.resolveFavorites()
                    }
                    await self.refreshGuide()
                } catch {
                    guard expected == self.identityGeneration else { continue }
                    if let failure = error as? APIError, failure == .unauthorized || failure == .identityChanged { self.sessionExpired(); return }
                    // Offline validation retries; it does not discard the viewer's data.
                }
            }
        }
    }

    private func sessionExpired() {
        clearViewer()
        message = "Your access expired or was revoked. Sign in again."
    }
    private func clearViewer() {
        identityGeneration = UUID(); searchGeneration = UUID(); blockGeneration = UUID()
        validationTask?.cancel(); validationTask = nil
        playback.stop(); signedIn = false; profile = nil; session = nil
        channels = []; favoriteIDs = []; guideChannels = []; selectedID = nil
        searchResults = []; blocks = []; toast = nil; message = nil
    }
    private func handle(_ error: Error) {
        if let failure = error as? APIError, failure == .unauthorized || failure == .identityChanged { sessionExpired() }
        else if !Task.isCancelled { message = (error as? LocalizedError)?.errorDescription ?? "Couldn’t reach Charliflix. Try again." }
    }
    func dismissMessage() { message = nil }
    private func showToast(_ value: String) {
        toastTask?.cancel(); toast = value
        toastTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard !Task.isCancelled else { return }; self?.toast = nil
        }
    }
    private static func validChannel(_ value: String) -> Bool { value.range(of: "^[a-z0-9][a-z0-9-]{0,63}$", options: .regularExpression) != nil }

    #if DEBUG
    /// Fictional fixtures for CI layout screenshots. No cookie, real profile,
    /// live API, media asset or timer is created by this preview path.
    private func installOfflineHomePreview() {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let examples: [(String, String, String, String)] = [
            ("cartoon-camp", "Cartoon Camp", "The Lost Remote", "The Great Couch Expedition"),
            ("comedy-lounge", "Comedy Lounge", "A Very Long Weekend", "One More Cup of Coffee"),
            ("open-field-sports", "Open Field Sports", "Saturday Matchday", "Harbor City vs. Mountain United"),
            ("metro-news", "Metro News", "The Evening Report", "Around the Neighborhood"),
            ("wonder-world", "Wonder World", "Coast to Coast", "Along the Pacific"),
            ("night-cinema", "Night Cinema", "The Last Lighthouse", "A feature presentation")
        ]
        channels = examples.map { example in
            let (id, name, title, subtitle) = example
            let programme = TVProgramme(id: "\(id)-now", channelId: id, start: now - 600_000, end: now + 1_200_000,
                title: title, subtitle: subtitle, episode: "S01E03", seasonNumber: 1, episodeNumber: 3,
                description: "A fictional programme used to preview the native Apple TV channel browser.", type: "show", live: false, new: false)
            return TVChannel(id: id, name: name, feeds: [], currentProgramme: programme)
        }
        favoriteIDs = Array(channels.prefix(3).map(\.id))
        selectedID = channels.first?.id
        guideChannels = channels.map { channel in
            let next = TVProgramme(id: "\(channel.id)-next", channelId: channel.id, start: now + 1_200_000, end: now + 3_000_000,
                title: "Next stop, the weekend", subtitle: "A brand new adventure", episode: "S01E04", seasonNumber: 1, episodeNumber: 4,
                description: "This is sample guide data, with no live content or account attached.", type: "show", live: false, new: false)
            return TVGuideChannel(id: channel.id, name: channel.name, status: "available",
                programmes: [channel.currentProgramme!, next], listingName: nil, scheduleNote: "Offline preview", reason: nil)
        }
        profile = nil; session = nil; restoring = false; signedIn = true
    }
    #endif
}
