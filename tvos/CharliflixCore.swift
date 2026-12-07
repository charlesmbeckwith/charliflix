import Foundation

// The TV client deliberately has no owner/admin API or stored access password.
// All durable viewer data stays on the existing Charliflix service.
public protocol TVPersistence: AnyObject {
    func load(_ key: String) throws -> Data?
    func save(_ data: Data, for key: String) throws
    func remove(_ key: String) throws
}

public final class MemoryTVPersistence: TVPersistence {
    private var values: [String: Data] = [:]
    private let lock = NSLock()
    public init() {}
    public func load(_ key: String) throws -> Data? { lock.lock(); defer { lock.unlock() }; return values[key] }
    public func save(_ data: Data, for key: String) throws { lock.lock(); defer { lock.unlock() }; values[key] = data }
    public func remove(_ key: String) throws { lock.lock(); defer { lock.unlock() }; values.removeValue(forKey: key) }
}

public enum APIError: Error, Equatable, LocalizedError {
    case unauthorized, invalidPassword, forbidden, personalProfileRequired, identityChanged
    case invalidInput, invalidResponse, responseTooLarge, persistence, cancelled, network
    case server(status: Int, code: String?)

    public var errorDescription: String? {
        switch self {
        case .unauthorized: return "Sign in to continue watching."
        case .invalidPassword: return "That password did not match. Try again."
        case .forbidden: return "This request is not allowed."
        case .personalProfileRequired: return "Use a personal access password to save favorites."
        case .identityChanged: return "The signed-in profile changed. Sign in again before saving."
        case .invalidInput: return "Check the request and try again."
        case .invalidResponse: return "Charliflix returned an unsupported response. Try again."
        case .responseTooLarge: return "The response exceeded the app’s size limit."
        case .persistence: return "Secure app storage is unavailable. Try again."
        case .cancelled: return "The request was cancelled."
        case .network: return "Couldn’t reach Charliflix. Check your connection and try again."
        case .server(let status, let code):
            if code == "CURSOR_EXPIRED" { return "The channel list changed. Search again to refresh it." }
            if code == "PROFILE_SEQUENCE_CONFLICT" { return "A saved change conflicts with this device’s previous change. Sign out and sign in again." }
            if status == 429 { return "Too many requests. Try again in a minute." }
            return "Charliflix is temporarily unavailable. Try again shortly."
        }
    }
}

public struct TVSessionInfo: Codable, Equatable, Sendable {
    public let role: String
    public let canManageAccess: Bool
    public let label: String?
}

public struct TVFeed: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let enabled: Bool?
    public let detail: String?
    public let reason: String?
    public init(id: String, label: String, enabled: Bool? = true, detail: String? = nil, reason: String? = nil) {
        self.id = id; self.label = label; self.enabled = enabled; self.detail = detail; self.reason = reason
    }
}

public struct TVChannel: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let enabled: Bool
    public let defaultFeed: String
    public let feeds: [TVFeed]
    public let category: String?
    public let pinned: Bool?
    public let playbackType: String?
    public let detail: String?
    public let country: String?
    public let language: String?
    public let sports: Bool?
    public let aliases: [String]?
    public let availability: String?
    public let currentProgramme: TVProgramme?
    public let nextProgrammes: [TVProgramme]?
    public let matchedProgrammes: [TVProgramme]?
    public let guideStatus: String?

    public init(id: String, name: String, enabled: Bool = true, defaultFeed: String = "stream", feeds: [TVFeed],
                category: String? = nil, playbackType: String? = nil, currentProgramme: TVProgramme? = nil) {
        self.id = id; self.name = name; self.enabled = enabled; self.defaultFeed = defaultFeed; self.feeds = feeds
        self.category = category; self.playbackType = playbackType; self.currentProgramme = currentProgramme
        pinned = nil; detail = nil; country = nil; language = nil; sports = nil; aliases = nil
        availability = nil; nextProgrammes = nil; matchedProgrammes = nil; guideStatus = nil
    }
}

public struct TVProgramme: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let channelId: String
    /// Unix milliseconds, as returned by the hosted guide (not seconds).
    public let start: Int64
    public let end: Int64
    public let title: String
    public let subtitle: String?
    public let episode: String?
    public let seasonNumber: Int?
    public let episodeNumber: Int?
    public let description: String?
    public let type: String?
    public let live: Bool?
    public let new: Bool?
}

public struct TVGuideChannel: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let status: String
    public let programmes: [TVProgramme]
    public let listingName: String?
    public let scheduleNote: String?
    public let reason: String?
}

public struct TVGuide: Codable, Equatable, Sendable {
    public let status: String
    public let from: Int64?
    public let until: Int64?
    public let fetchedAt: Int64?
    public let updatedAt: Int64?
    public let channels: [TVGuideChannel]
    public let missingIds: [String]?
}

public struct TVCatalogPage: Codable, Equatable, Sendable {
    public let channels: [TVChannel]
    public let nextCursor: String?
    public let total: Int
    public let asOf: Int64
    public let windowEnd: Int64
    public let guideStatus: String
    public let stale: Bool
}

public struct TVArchiveDescriptor: Codable, Equatable, Sendable {
    public let type: String
    public let mode: String
    public let blockId: String
    public let nextBlockId: String
    public let url: String
    public let startTime: Double
    public let trimStart: Double
    public let trimEnd: Double
    public let startsAt: Int64
    public let endsAt: Int64
    public let serverTime: Int64
    public let programTitle: String
    public let nextProgramTitle: String
    public let description: String?
    public let year: Int?
    public let scheduleNote: String?

    /// The backend only returns Archive.org MP4 downloads. Never send app cookies here.
    public var mediaURL: URL? {
        guard let value = URL(string: url), value.scheme?.lowercased() == "https",
              value.host?.lowercased() == "archive.org", value.port == nil || value.port == 443,
              value.user == nil, value.password == nil, value.query == nil, value.fragment == nil,
              value.path.hasPrefix("/download/"), value.path.lowercased().hasSuffix(".mp4"),
              !value.path.contains("\\"), !value.path.components(separatedBy: "/").contains(where: { $0 == "." || $0 == ".." }) else { return nil }
        return value
    }

    public func initialSeek(elapsed: TimeInterval = 0) -> Double {
        let delay = elapsed.isFinite ? max(0, elapsed) : 0
        return min(max(trimStart, startTime + (mode == "rotation" ? delay : 0)), trimEnd)
    }
}

public struct TVArchiveBlock: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let description: String
    public let year: Int?
    public let duration: Double
    public let trimStart: Double
    public let trimEnd: Double
}

public struct TVArchivePage: Codable, Equatable, Sendable {
    public let blocks: [TVArchiveBlock]
    public let nextCursor: String?
    public let total: Int
    public let revision: String?
    public let scheduleNote: String?
}

public struct TVProfileIdentity: Codable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let createdAt: String
}
public struct TVFavorites: Codable, Equatable, Sendable {
    public let version: Int
    public let ids: [String]
}
public struct TVHistoryItem: Codable, Equatable, Sendable {
    public let title: String
    public let subtitle: String?
    public let episode: String?
    public let coverage: [[Int]]
    public let updatedAt: Int64
    public let watchedAt: Int64?
}
public struct TVHistory: Codable, Equatable, Sendable {
    public let version: Int
    public let epoch: String
    public let items: [TVHistoryItem]
}
public struct TVChannelStats: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let watchMs: Int64
    public let sessions: Int64
    public let lastWatchedAt: Int64
}
public struct TVShowStats: Codable, Identifiable, Equatable, Sendable {
    public var id: String { key }
    public let key: String
    public let title: String
    public let watchMs: Int64
    public let lastWatchedAt: Int64
}
public struct TVDayStats: Codable, Equatable, Sendable {
    public let date: String
    public let watchMs: Int64
}
public struct TVSessionStats: Codable, Equatable, Sendable {
    public let count: Int64
    public let longestMs: Int64
}
public struct TVRawStats: Codable, Equatable, Sendable {
    public let version: Int
    public let epoch: String
    public let startedAt: Int64
    public let updatedAt: Int64
    public let totalWatchMs: Int64
    public let channels: [TVChannelStats]
    public let shows: [TVShowStats]
    public let days: [TVDayStats]
    public let seenChannelIds: [String]
    public let uniqueChannelsLimited: Bool
    public let sessions: TVSessionStats
}
public struct TVSyncIgnored: Codable, Equatable, Sendable {
    public let index: Int
    public let code: String
}
public struct TVSyncAcknowledgement: Codable, Equatable, Sendable {
    public let clientId: String
    public let seq: Int64
    public let duplicate: Bool
    public let ignored: [TVSyncIgnored]
}
public struct TVProfileSnapshot: Codable, Equatable, Sendable {
    public let enabled: Bool
    public let version: Int
    public let profile: TVProfileIdentity
    public let revision: Int64
    public let favorites: TVFavorites
    public let history: TVHistory
    public let stats: TVRawStats
    public let imported: Bool
    public let importAllowed: Bool
    public let ack: TVSyncAcknowledgement?
    public var favoriteIDs: [String] { favorites.ids }
    public var displayName: String { profile.label }
}

private struct ChannelEnvelope: Decodable { let channels: [TVChannel] }
private struct ProfileEnabled: Decodable { let enabled: Bool }
private struct ServerFailure: Decodable {
    struct Detail: Decodable { let code: String? }
    let error: Detail
}
private struct ClientMetadata: Codable { let clientId: String; var seq: Int64 }
private struct FavoriteOperation: Codable { let type: String; let id: String }
private struct SyncEnvelope: Codable {
    let profileId: String
    let clientId: String
    let seq: Int64
    let operations: [FavoriteOperation]
}
private struct StoredSession: Codable {
    let value: String
    let expiresAt: TimeInterval
    var profileId: String? = nil
}

public actor CharliflixAPI {
    public static let canonicalURL = URL(string: "https://charliflix.com")!
    private static let sessionName = "__Host-charliflix-session"
    private static let csrfName = "__Host-charliflix-csrf"
    private static let snapshotLimit = 6 * 1024 * 1024
    private static let pendingLimit = 256 * 1024
    private static let safeInteger: Int64 = 9_007_199_254_740_991
    private let baseURL: URL
    private let configuration: URLSessionConfiguration
    private let persistence: TVPersistence
    private var cookies: [String: HTTPCookie] = [:]
    private var generation: UInt64 = 0
    private var profileId: String?
    private var snapshot: TVProfileSnapshot?
    // Actor methods re-enter while awaiting URLSession. This mutex serializes the
    // entire read/reserve/persist/post/ack transaction, including exact retries.
    private var mutationHeld = false
    private var mutationWaiters: [CheckedContinuation<Void, Never>] = []

    public init(baseURL: URL = CharliflixAPI.canonicalURL,
                configuration: URLSessionConfiguration? = nil,
                persistence: TVPersistence = MemoryTVPersistence()) throws {
        guard baseURL.scheme?.lowercased() == "https", baseURL.host?.lowercased() == "charliflix.com",
              baseURL.port == nil || baseURL.port == 443, baseURL.user == nil, baseURL.password == nil,
              baseURL.query == nil, baseURL.fragment == nil, ["", "/"].contains(baseURL.path) else { throw APIError.invalidInput }
        self.baseURL = Self.canonicalURL
        let config = (configuration?.copy() as? URLSessionConfiguration) ?? .ephemeral
        config.httpShouldSetCookies = false; config.httpCookieStorage = nil
        config.urlCredentialStorage = nil; config.urlCache = nil
        config.httpAdditionalHeaders = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 30; config.timeoutIntervalForResource = 45
        self.configuration = config; self.persistence = persistence
        do {
            if let data = try persistence.load("session") {
                if data.count <= 4096, let saved = try? JSONDecoder().decode(StoredSession.self, from: data),
                   Self.validSessionValue(saved.value), saved.expiresAt > Date().timeIntervalSince1970,
                   saved.expiresAt <= Date().timeIntervalSince1970 + 7 * 86400 + 60,
                   saved.profileId == nil || Self.matches(saved.profileId!, "^[a-f0-9]{24}$"),
                   let cookie = Self.sessionCookie(saved) {
                    cookies[Self.sessionName] = cookie; profileId = saved.profileId
                }
                else { try persistence.remove("session") }
            }
        } catch { throw APIError.persistence }
    }

    public func hasSessionCookie() -> Bool {
        guard let cookie = cookies[Self.sessionName], let expiry = cookie.expiresDate else { return false }
        return expiry > Date()
    }

    public func authorizedCookies(for url: URL) -> [HTTPCookie] {
        guard sameOrigin(url), hasSessionCookie(), let cookie = cookies[Self.sessionName] else { return [] }
        return [cookie]
    }

    public func login(password: String) async throws -> TVSessionInfo {
        guard !password.isEmpty, password.utf16.count <= 256 else { throw APIError.invalidInput }
        generation &+= 1
        let expected = generation
        try clearSession(dropPending: true)
        let page = try await request(path: "/auth/login", maximum: 128 * 1024, authenticated: false, generation: expected)
        try check(page, allowed: [200], clearOnUnauthorized: false)
        guard let html = String(data: page.data, encoding: .utf8),
              let range = html.range(of: "name=\"csrf\" value=\"[a-f0-9]{64}\"", options: .regularExpression),
              let token = html[range].components(separatedBy: "value=\"").last?.dropLast(),
              cookies[Self.csrfName]?.value == String(token) else { throw APIError.invalidResponse }
        let body = Data("csrf=\(Self.formEncode(String(token)))&password=\(Self.formEncode(password))".utf8)
        let result = try await request(path: "/auth/login", method: "POST", body: body,
                                       contentType: "application/x-www-form-urlencoded", maximum: 128 * 1024,
                                       authenticated: false, generation: expected)
        if result.response.statusCode == 401 { throw APIError.invalidPassword }
        try check(result, allowed: [303], clearOnUnauthorized: false)
        guard result.response.value(forHTTPHeaderField: "Location") == "/", hasSessionCookie() else { throw APIError.invalidResponse }
        return try await validateSession()
    }

    public func validateSession() async throws -> TVSessionInfo {
        let value: TVSessionInfo = try await json(path: "/api/access/session", maximum: 16 * 1024)
        guard ["viewer", "guest"].contains(value.role), value.canManageAccess == false else { throw APIError.invalidResponse }
        return value
    }

    public func logout() async throws {
        let hadSession = hasSessionCookie()
        var outgoing = try makeRequest(path: "/auth/logout", method: "POST", body: nil, contentType: nil)
        outgoing.setValue(baseURL.absoluteString, forHTTPHeaderField: "Origin")
        generation &+= 1
        try clearSession(dropPending: true)
        // Local sign-out is immediate even if the network is offline. In-flight
        // responses from the old generation cannot repopulate its cookie/profile.
        guard hadSession else { return }
        let result = try await HTTPTransfer.perform(outgoing, configuration: configuration, maximum: 16 * 1024)
        guard [303, 401].contains(result.response.statusCode) else { throw APIError.network }
        if result.response.statusCode == 303 {
            guard result.response.value(forHTTPHeaderField: "Location") == "/auth/login" else { throw APIError.invalidResponse }
        }
    }

    public func channels() async throws -> [TVChannel] {
        let value: ChannelEnvelope = try await json(path: "/api/channels")
        try validateChannels(value.channels, maximum: 500)
        return value.channels
    }

    public func catalog(query: String = "", sports: Bool = false, cursor: String? = nil) async throws -> TVCatalogPage {
        let params = try searchParameters(query: query, cursor: cursor) + [URLQueryItem(name: "sports", value: sports ? "1" : "0")]
        let page: TVCatalogPage = try await json(path: "/api/catalog/channels", query: params)
        try validateChannels(page.channels, maximum: 50)
        guard page.total >= 0, (page.nextCursor?.utf8.count ?? 0) <= 2048 else { throw APIError.invalidResponse }
        return page
    }

    public func resolve(ids: [String]) async throws -> [TVChannel] {
        let ids = try checkedIDs(ids)
        if ids.isEmpty { return [] }
        let result: ChannelEnvelope = try await json(path: "/api/catalog/resolve", query: [URLQueryItem(name: "ids", value: ids.joined(separator: ","))])
        try validateChannels(result.channels, maximum: 50)
        guard result.channels.allSatisfy({ ids.contains($0.id) }) else { throw APIError.invalidResponse }
        return result.channels
    }

    public func guide(ids: [String]) async throws -> TVGuide {
        let ids = try checkedIDs(ids)
        guard !ids.isEmpty else { throw APIError.invalidInput }
        let value: TVGuide = try await json(path: "/api/guide", query: [URLQueryItem(name: "ids", value: ids.joined(separator: ","))])
        guard value.channels.count <= 50, value.channels.allSatisfy({ ids.contains($0.id) && $0.programmes.count <= 1024 }) else { throw APIError.invalidResponse }
        return value
    }

    public func liveURL(channel: String, feed: String) throws -> URL {
        guard Self.matches(channel, "^[a-z0-9][a-z0-9-]{0,63}$"), Self.matches(feed, "^[a-z][a-z0-9-]{0,31}$") else { throw APIError.invalidInput }
        guard hasSessionCookie() else { throw APIError.unauthorized }
        return baseURL.appendingPathComponent("api/channels/\(channel)/feeds/\(feed)/playlist.m3u8")
    }

    public func archiveDescriptor(blockId: String? = nil) async throws -> TVArchiveDescriptor {
        if let id = blockId, !Self.matches(id, "^[a-f0-9]{24}$") { throw APIError.invalidInput }
        let path = blockId.map { "/api/channels/1054/blocks/\($0)/playback" } ?? "/api/channels/1054/playback"
        let value: TVArchiveDescriptor = try await json(path: path, maximum: 64 * 1024)
        guard value.type == "file", ["rotation", "block"].contains(value.mode),
              Self.matches(value.blockId, "^[a-f0-9]{24}$"), Self.matches(value.nextBlockId, "^[a-f0-9]{24}$"),
              value.mediaURL != nil, value.trimStart.isFinite, value.trimEnd.isFinite, value.startTime.isFinite,
              value.trimStart >= 0, value.trimEnd > value.trimStart, value.trimEnd <= 48 * 3600,
              value.startTime >= value.trimStart, value.startTime <= value.trimEnd,
              value.startsAt >= 0, value.endsAt > value.startsAt, value.serverTime >= 0,
              blockId == nil || value.blockId == blockId,
              value.mode == (blockId == nil ? "rotation" : "block") else { throw APIError.invalidResponse }
        return value
    }

    public func archiveBlocks(query: String = "", cursor: String? = nil) async throws -> TVArchivePage {
        let page: TVArchivePage = try await json(path: "/api/channels/1054/blocks", query: searchParameters(query: query, cursor: cursor))
        guard page.blocks.count <= 50, page.total >= 0, (page.nextCursor?.utf8.count ?? 0) <= 2048,
              page.blocks.allSatisfy({ Self.matches($0.id, "^[a-f0-9]{24}$") && $0.duration > 0 && $0.trimEnd > $0.trimStart }) else { throw APIError.invalidResponse }
        return page
    }

    /// Returns nil for the original shared password. Personal favorites are
    /// server-authoritative; this client never imports empty TV data over them.
    public func profile() async throws -> TVProfileSnapshot? {
        await acquireMutation(); defer { releaseMutation() }
        guard let current = try await fetchProfile() else { return nil }
        return try await flushPendingLocked(current: current)
    }

    public func flushPending() async throws -> TVProfileSnapshot? {
        await acquireMutation(); defer { releaseMutation() }
        guard let current = try await fetchProfile() else { return nil }
        return try await flushPendingLocked(current: current)
    }

    public func updateFavorite(id: String, add: Bool) async throws -> TVProfileSnapshot {
        guard Self.matches(id, "^[a-z0-9][a-z0-9-]{0,63}$") else { throw APIError.invalidInput }
        await acquireMutation(); defer { releaseMutation() }
        guard let loaded = try await fetchProfile() else { throw APIError.personalProfileRequired }
        let current = try await flushPendingLocked(current: loaded)
        if current.favorites.ids.contains(id) == add { return current }
        let expected = generation
        var metadata = try loadClient(for: current.profile.id)
        guard metadata.seq < Self.safeInteger else { throw APIError.persistence }
        metadata.seq += 1
        // Reserve the sequence separately BEFORE writing/sending the pending body.
        // tvOS can purge that body. A lost reservation is a harmless sequence gap.
        try persist(metadata, key: "client.\(current.profile.id)", limit: 512)
        let envelope = SyncEnvelope(profileId: current.profile.id, clientId: metadata.clientId, seq: metadata.seq,
                                    operations: [FavoriteOperation(type: add ? "favorite.add" : "favorite.remove", id: id)])
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        guard let body = try? encoder.encode(envelope), body.count <= Self.pendingLimit else { throw APIError.persistence }
        try save(body, key: "pending.\(current.profile.id)")
        guard generation == expected else { throw APIError.unauthorized }
        return try await postPending(body, envelope: envelope, expected: expected)
    }

    private func fetchProfile() async throws -> TVProfileSnapshot? {
        let result = try await request(path: "/api/profile", maximum: Self.snapshotLimit)
        try check(result)
        let enabled: ProfileEnabled = try decode(result.data)
        if !enabled.enabled { profileId = nil; snapshot = nil; try persistSessionBinding(); return nil }
        let value: TVProfileSnapshot = try decode(result.data)
        try validateProfile(value)
        if let previous = profileId, previous != value.profile.id { throw APIError.identityChanged }
        profileId = value.profile.id; snapshot = value
        try persistSessionBinding()
        return value
    }

    private func flushPendingLocked(current: TVProfileSnapshot) async throws -> TVProfileSnapshot {
        let data: Data?
        do { data = try persistence.load("pending.\(current.profile.id)") } catch { throw APIError.persistence }
        guard let body = data else { return current }
        guard body.count <= Self.pendingLimit, let envelope = try? JSONDecoder().decode(SyncEnvelope.self, from: body),
              envelope.profileId == current.profile.id, Self.matches(envelope.clientId, "^[a-f0-9]{32}$"),
              envelope.seq > 0, envelope.seq <= Self.safeInteger, envelope.operations.count == 1,
              envelope.operations.allSatisfy({ ["favorite.add", "favorite.remove"].contains($0.type) && Self.matches($0.id, "^[a-z0-9][a-z0-9-]{0,63}$") }) else { throw APIError.persistence }
        let metadata = try loadClient(for: current.profile.id)
        guard metadata.clientId == envelope.clientId, envelope.seq <= metadata.seq else { throw APIError.persistence }
        return try await postPending(body, envelope: envelope, expected: generation)
    }

    private func postPending(_ body: Data, envelope: SyncEnvelope, expected: UInt64) async throws -> TVProfileSnapshot {
        guard profileId == envelope.profileId else { throw APIError.identityChanged }
        // Use the saved bytes, never an envelope reconstructed by a later encoder.
        let result = try await request(path: "/api/profile/sync", method: "POST", body: body,
                                       contentType: "application/json", maximum: Self.snapshotLimit, generation: expected)
        try check(result)
        let value: TVProfileSnapshot = try decode(result.data)
        try validateProfile(value)
        guard profileId == envelope.profileId, value.profile.id == envelope.profileId,
              let ack = value.ack, ack.clientId == envelope.clientId, ack.seq == envelope.seq else { throw APIError.identityChanged }
        do { try persistence.remove("pending.\(envelope.profileId)") } catch { throw APIError.persistence }
        snapshot = value
        return value
    }

    private func loadClient(for id: String) throws -> ClientMetadata {
        do {
            if let raw = try persistence.load("client.\(id)") {
                guard raw.count <= 512, let value = try? JSONDecoder().decode(ClientMetadata.self, from: raw),
                      Self.matches(value.clientId, "^[a-f0-9]{32}$"), value.seq >= 0, value.seq <= Self.safeInteger else { throw APIError.persistence }
                return value
            }
            // UUID has 122 random bits and produces the server's stable 32-hex ID.
            let value = ClientMetadata(clientId: UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(), seq: 0)
            try persist(value, key: "client.\(id)", limit: 512)
            return value
        } catch { throw APIError.persistence }
    }

    private func validateProfile(_ value: TVProfileSnapshot) throws {
        guard value.enabled, value.version == 1, Self.matches(value.profile.id, "^[a-f0-9]{24}$"),
              value.revision >= 0, value.revision <= Self.safeInteger, value.favorites.version == 1,
              value.favorites.ids.count <= 500, Set(value.favorites.ids).count == value.favorites.ids.count,
              value.favorites.ids.allSatisfy({ Self.matches($0, "^[a-z0-9][a-z0-9-]{0,63}$") }),
              value.history.version == 1, value.history.items.count <= 2000, value.stats.version == 1,
              value.stats.totalWatchMs >= 0, value.stats.channels.count <= 500, value.stats.shows.count <= 2000,
              value.stats.days.count <= 730, value.stats.seenChannelIds.count <= 5000 else { throw APIError.invalidResponse }
    }

    private func validateChannels(_ rows: [TVChannel], maximum: Int) throws {
        guard rows.count <= maximum, Set(rows.map(\.id)).count == rows.count,
              rows.allSatisfy({ Self.matches($0.id, "^[a-z0-9][a-z0-9-]{0,63}$") && $0.feeds.count <= 16 &&
                  Self.matches($0.defaultFeed, "^[a-z][a-z0-9-]{0,31}$") &&
                  $0.feeds.allSatisfy({ Self.matches($0.id, "^[a-z][a-z0-9-]{0,31}$") }) }) else { throw APIError.invalidResponse }
    }

    private func acquireMutation() async {
        if !mutationHeld { mutationHeld = true; return }
        await withCheckedContinuation { mutationWaiters.append($0) }
    }
    private func releaseMutation() {
        if mutationWaiters.isEmpty { mutationHeld = false }
        else { mutationWaiters.removeFirst().resume() }
    }

    private func json<T: Decodable>(path: String, query: [URLQueryItem] = [], maximum: Int = 2 * 1024 * 1024) async throws -> T {
        let result = try await request(path: path, query: query, maximum: maximum)
        try check(result)
        return try decode(result.data)
    }
    private func decode<T: Decodable>(_ data: Data) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: data) } catch { throw APIError.invalidResponse }
    }

    private func request(path: String, query: [URLQueryItem] = [], method: String = "GET", body: Data? = nil,
                         contentType: String? = nil, maximum: Int, authenticated: Bool = true,
                         generation expectedGeneration: UInt64? = nil) async throws -> HTTPResult {
        if authenticated && !hasSessionCookie() { throw APIError.unauthorized }
        if let body = body, body.count > 2 * 1024 * 1024 { throw APIError.invalidInput }
        let expected = expectedGeneration ?? generation
        guard expected == generation else { throw APIError.unauthorized }
        let outgoing = try makeRequest(path: path, query: query, method: method, body: body, contentType: contentType)
        let result = try await HTTPTransfer.perform(outgoing, configuration: configuration, maximum: maximum)
        guard expected == generation else { throw APIError.unauthorized }
        guard let responseURL = result.response.url, sameOrigin(responseURL) else { throw APIError.invalidResponse }
        // Redirects are never followed, including same-host redirects. Only the
        // explicit login/logout 303 responses are handled by those two methods.
        if (300...399).contains(result.response.statusCode), let location = result.response.value(forHTTPHeaderField: "Location") {
            guard let target = URL(string: location, relativeTo: responseURL)?.absoluteURL, sameOrigin(target) else { throw APIError.invalidResponse }
        }
        try receiveCookies(result.response)
        return result
    }

    private func makeRequest(path: String, query: [URLQueryItem] = [], method: String, body: Data?, contentType: String?) throws -> URLRequest {
        guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("?"), !path.contains("#"),
              var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { throw APIError.invalidInput }
        components.path = path; components.queryItems = query.isEmpty ? nil : query
        guard let url = components.url, sameOrigin(url) else { throw APIError.invalidInput }
        var value = URLRequest(url: url); value.httpMethod = method; value.httpBody = body
        value.setValue("application/json", forHTTPHeaderField: "Accept")
        if let type = contentType { value.setValue(type, forHTTPHeaderField: "Content-Type") }
        if method != "GET" { value.setValue(baseURL.absoluteString, forHTTPHeaderField: "Origin") }
        let active = cookies.values.filter { ($0.expiresDate ?? .distantPast) > Date() }
        if !active.isEmpty {
            let fields = HTTPCookie.requestHeaderFields(with: active)
            for (key, text) in fields { value.setValue(text, forHTTPHeaderField: key) }
        }
        return value
    }

    private func check(_ result: HTTPResult, allowed: Set<Int> = [200], clearOnUnauthorized: Bool = true) throws {
        let status = result.response.statusCode
        guard !allowed.contains(status) else { return }
        let error = try? JSONDecoder().decode(ServerFailure.self, from: result.data)
        let code = (error?.error.code).flatMap { Self.matches($0, "^[A-Z0-9_]{1,80}$") ? $0 : nil }
        if status == 401 {
            // A Keychain failure must not hide revocation from the player. Clear
            // the in-memory identity first and always surface unauthorized.
            if clearOnUnauthorized { generation &+= 1; try? clearSession(dropPending: false) }
            throw APIError.unauthorized
        }
        if code == "PROFILE_ID_MISMATCH" { throw APIError.identityChanged }
        if code == "PERSONAL_PROFILE_REQUIRED" { throw APIError.personalProfileRequired }
        if status == 403 { throw APIError.forbidden }
        if (300...399).contains(status) { throw APIError.invalidResponse }
        throw APIError.server(status: status, code: code)
    }

    private func receiveCookies(_ response: HTTPURLResponse) throws {
        guard let url = response.url, sameOrigin(url) else { throw APIError.invalidResponse }
        for (key, raw) in response.allHeaderFields where String(describing: key).lowercased() == "set-cookie" {
            let rawLines = (raw as? [String]) ?? [String(describing: raw)]
            // URLSession can coalesce multiple Set-Cookie fields. Split only at
            // our known cookie names, never at the comma inside Expires dates.
            let separator = try? NSRegularExpression(pattern: ",(?=\\s*__Host-charliflix-(?:session|csrf)=)")
            let lines = rawLines.flatMap { line -> [String] in
                guard let separator = separator else { return [line] }
                return separator.stringByReplacingMatches(in: line, range: NSRange(line.startIndex..., in: line), withTemplate: "\n").components(separatedBy: "\n")
            }
            for line in lines {
                guard line.utf8.count <= 8192 else { throw APIError.invalidResponse }
                // __Host- cookies must not have a Domain attribute, including a
                // superficially same-domain one. Keep host-only scope on restore.
                if line.range(of: "(?:^|[;,])\\s*domain\\s*=", options: [.regularExpression, .caseInsensitive]) != nil { continue }
                for cookie in HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": line], for: url) {
                    guard [Self.sessionName, Self.csrfName].contains(cookie.name), cookie.isSecure,
                          cookie.domain.lowercased() == "charliflix.com", cookie.path == "/" else { continue }
                    if cookie.value.isEmpty || (cookie.expiresDate ?? .distantPast) <= Date() {
                        cookies.removeValue(forKey: cookie.name)
                        if cookie.name == Self.sessionName { try remove("session") }
                        continue
                    }
                    if cookie.name == Self.sessionName {
                        guard Self.validSessionValue(cookie.value), let expiry = cookie.expiresDate,
                              expiry.timeIntervalSinceNow <= 7 * 86400 + 60 else { throw APIError.invalidResponse }
                        try persist(StoredSession(value: cookie.value, expiresAt: expiry.timeIntervalSince1970, profileId: profileId), key: "session", limit: 4096)
                    } else if !Self.matches(cookie.value, "^[a-f0-9]{64}$") { throw APIError.invalidResponse }
                    cookies[cookie.name] = cookie
                }
            }
        }
    }

    private func clearSession(dropPending: Bool) throws {
        let previous = profileId
        cookies.removeAll(); profileId = nil; snapshot = nil
        try remove("session")
        if dropPending, let id = previous { try remove("pending.\(id)") }
        // Never remove client.<profile>: stable IDs avoid exhausting the server's
        // 64-client limit and reserved sequences survive a purged pending cache.
    }
    private func persistSessionBinding() throws {
        guard let cookie = cookies[Self.sessionName], let expiry = cookie.expiresDate else { throw APIError.unauthorized }
        try persist(StoredSession(value: cookie.value, expiresAt: expiry.timeIntervalSince1970, profileId: profileId), key: "session", limit: 4096)
    }
    private func persist<T: Encodable>(_ value: T, key: String, limit: Int) throws {
        do {
            let data = try JSONEncoder().encode(value)
            guard data.count <= limit else { throw APIError.persistence }
            try persistence.save(data, for: key)
        } catch { throw APIError.persistence }
    }
    private func save(_ data: Data, key: String) throws {
        do { try persistence.save(data, for: key) } catch { throw APIError.persistence }
    }
    private func remove(_ key: String) throws {
        do { try persistence.remove(key) } catch { throw APIError.persistence }
    }
    private func sameOrigin(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" && url.host?.lowercased() == "charliflix.com" &&
            (url.port == nil || url.port == 443) && url.user == nil && url.password == nil
    }
    private func checkedIDs(_ values: [String]) throws -> [String] {
        guard values.count <= 50, values.allSatisfy({ Self.matches($0, "^[a-z0-9][a-z0-9-]{0,63}$") }) else { throw APIError.invalidInput }
        var seen: Set<String> = []
        return values.filter { seen.insert($0).inserted }
    }
    private func searchParameters(query: String, cursor: String?) throws -> [URLQueryItem] {
        guard query.utf16.count <= 100, !query.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
              (cursor?.utf8.count ?? 0) <= 2048 else { throw APIError.invalidInput }
        var result = [URLQueryItem(name: "q", value: query), URLQueryItem(name: "limit", value: "40")]
        if let cursor = cursor, !cursor.isEmpty { result.append(URLQueryItem(name: "cursor", value: cursor)) }
        return result
    }
    private static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) != nil
    }
    private static func validSessionValue(_ value: String) -> Bool {
        value.utf8.count <= 512 && matches(value, "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{43}$")
    }
    private static func sessionCookie(_ saved: StoredSession) -> HTTPCookie? {
        HTTPCookie(properties: [.name: sessionName, .value: saved.value, .domain: "charliflix.com", .path: "/",
                                .secure: "TRUE", .expires: Date(timeIntervalSince1970: saved.expiresAt),
                                HTTPCookiePropertyKey("HttpOnly"): "TRUE"])
    }
    private static func formEncode(_ value: String) -> String {
        value.utf8.map { byte -> String in
            switch byte {
            case 65...90, 97...122, 48...57, 45, 46, 95, 42: return String(UnicodeScalar(byte))
            case 32: return "+"
            default: return String(format: "%%%02X", byte)
            }
        }.joined()
    }
}

private struct HTTPResult { let data: Data; let response: HTTPURLResponse }

/// Collects a bounded response as it arrives, rather than allocating an arbitrary
/// response with data(for:) and checking its size afterwards. Each request owns a
/// private ephemeral URLSession; neither cookies nor URL credentials are shared.
private final class HTTPTransfer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let maximum: Int
    private let lock = NSLock()
    private var data = Data()
    private var response: HTTPURLResponse?
    private var continuation: CheckedContinuation<HTTPResult, Error>?
    private var session: URLSession?
    private var task: URLSessionDataTask?
    private var finished = false
    private var cancelled = false

    private init(maximum: Int) { self.maximum = maximum }

    static func perform(_ request: URLRequest, configuration: URLSessionConfiguration, maximum: Int) async throws -> HTTPResult {
        let transfer = HTTPTransfer(maximum: maximum)
        return try await withTaskCancellationHandler(operation: {
            try await withCheckedThrowingContinuation { continuation in
                transfer.start(request, configuration: configuration, continuation: continuation)
            }
        }, onCancel: { transfer.cancel() })
    }

    private func start(_ request: URLRequest, configuration: URLSessionConfiguration,
                       continuation: CheckedContinuation<HTTPResult, Error>) {
        lock.lock()
        if cancelled { lock.unlock(); continuation.resume(throwing: APIError.cancelled); return }
        self.continuation = continuation
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        self.session = session
        let task = session.dataTask(with: request); self.task = task
        lock.unlock()
        task.resume()
    }
    private func cancel() {
        lock.lock(); cancelled = true; let task = self.task; lock.unlock()
        task?.cancel(); finish(.failure(APIError.cancelled))
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel); finish(.failure(APIError.invalidResponse)); return
        }
        if response.expectedContentLength > Int64(maximum) {
            completionHandler(.cancel); finish(.failure(APIError.responseTooLarge)); return
        }
        lock.lock(); self.response = http; let stopped = finished; lock.unlock()
        completionHandler(stopped ? .cancel : .allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive addition: Data) {
        lock.lock()
        guard !finished else { lock.unlock(); return }
        if addition.count > maximum - data.count {
            lock.unlock(); dataTask.cancel(); finish(.failure(APIError.responseTooLarge)); return
        }
        data.append(addition); lock.unlock()
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock(); let response = self.response; let body = data; lock.unlock()
        if let error = error as? URLError {
            finish(.failure(error.code == .cancelled ? APIError.cancelled : APIError.network))
        } else if error != nil { finish(.failure(APIError.network)) }
        else if let response = response { finish(.success(HTTPResult(data: body, response: response))) }
        else { finish(.failure(APIError.invalidResponse)) }
    }
    private func finish(_ result: Result<HTTPResult, Error>) {
        lock.lock()
        guard !finished else { lock.unlock(); return }
        finished = true
        let continuation = self.continuation; self.continuation = nil
        let session = self.session; self.session = nil; self.task = nil
        lock.unlock()
        session?.invalidateAndCancel()
        continuation?.resume(with: result)
    }
}
