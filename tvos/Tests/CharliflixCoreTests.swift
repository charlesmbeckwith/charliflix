import Foundation
import XCTest
@testable import CharliflixCore

final class CharliflixCoreTests: XCTestCase {
    private let profileID = String(repeating: "a", count: 24)
    private let otherProfileID = String(repeating: "b", count: 24)
    private let csrf = String(repeating: "c", count: 64)
    private let token = "fixture." + String(repeating: "s", count: 43)

    override func tearDown() {
        FixtureProtocol.reset()
        super.tearDown()
    }

    private func makeAPI(_ store: FixturePersistence = FixturePersistence(), signedIn: Bool = true) throws -> CharliflixAPI {
        if signedIn {
            if try store.load("session") == nil {
                try store.save(JSONSerialization.data(withJSONObject: ["value": token, "expiresAt": Date().timeIntervalSince1970 + 3600]), for: "session")
            }
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FixtureProtocol.self]
        return try CharliflixAPI(configuration: configuration, persistence: store)
    }

    private func assertError<T>(_ expected: APIError, file: StaticString = #filePath, line: UInt = #line,
                                operation: () async throws -> T) async {
        do { _ = try await operation(); XCTFail("Expected \(expected)", file: file, line: line) }
        catch { XCTAssertEqual(error as? APIError, expected, file: file, line: line) }
    }

    func testSignedOutStartupDoesNotContactService() async throws {
        FixtureProtocol.install { _ in XCTFail("Signed-out startup contacted the service"); return .json([:]) }
        let api = try makeAPI(signedIn: false)
        let hasSession = await api.hasSessionCookie()
        XCTAssertFalse(hasSession)
        await assertError(.unauthorized) { try await api.validateSession() }
        await assertError(.unauthorized) { try await api.channels() }
        let foreignCookies = await api.authorizedCookies(for: URL(string: "https://archive.org/download/test/file.mp4")!)
        XCTAssertTrue(foreignCookies.isEmpty)
        XCTAssertTrue(FixtureProtocol.requests.isEmpty)
    }

    func testLoginUsesExistingCSRFFormAndOnlyPersistsHostSession() async throws {
        let store = FixturePersistence()
        let password = "one +&=é"
        FixtureProtocol.install { [self] request in
            switch (request.httpMethod, request.url!.path) {
            case ("GET", "/auth/login"):
                return .text("<input type=\"hidden\" name=\"csrf\" value=\"\(csrf)\">", headers: ["Set-Cookie": "__Host-charliflix-csrf=\(csrf); Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600"])
            case ("POST", "/auth/login"):
                XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://charliflix.com")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/x-www-form-urlencoded")
                XCTAssertTrue(request.value(forHTTPHeaderField: "Cookie")?.contains("__Host-charliflix-csrf=\(csrf)") == true)
                XCTAssertEqual(String(data: request.bodyData, encoding: .utf8), "csrf=\(csrf)&password=one+%2B%26%3D%C3%A9")
                // URLSession may combine Set-Cookie fields, including a deletion.
                return .text("", status: 303, headers: ["Location": "/", "Set-Cookie": "__Host-charliflix-session=\(token); Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=604800, __Host-charliflix-csrf=; Path=/; Secure; HttpOnly; Max-Age=0"])
            case ("GET", "/api/access/session"):
                XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), "__Host-charliflix-session=\(token)")
                return .json(["role": "guest", "canManageAccess": false, "label": "Fixture person"])
            default: XCTFail("Unexpected fixture request"); return .json([:], status: 500)
            }
        }
        let api = try makeAPI(store, signedIn: false)
        let session = try await api.login(password: password)
        XCTAssertEqual(session.label, "Fixture person")
        let saved = try XCTUnwrap(store.load("session"))
        XCTAssertFalse(String(decoding: saved, as: UTF8.self).contains(password))
        XCTAssertFalse(String(decoding: saved, as: UTF8.self).contains(csrf))
        let scoped = await api.authorizedCookies(for: URL(string: "https://charliflix.com/media/fixture")!)
        XCTAssertEqual(scoped.count, 1)
        XCTAssertTrue(scoped[0].isSecure)
        for url in ["https://other.charliflix.com/media/a", "https://charliflix.com.evil.test/", "http://charliflix.com/", "https://charliflix.com:444/"] {
            let exported = await api.authorizedCookies(for: URL(string: url)!)
            XCTAssertTrue(exported.isEmpty)
        }
        let restored = try makeAPI(store)
        let restoredHasSession = await restored.hasSessionCookie()
        XCTAssertTrue(restoredHasSession)
        _ = try await restored.validateSession()
        XCTAssertEqual(FixtureProtocol.requests.count, 4)
    }

    func testLoginRejectsDomainCookieAndForeignRedirectWithoutFollowingIt() async throws {
        FixtureProtocol.install { [self] request in
            if request.httpMethod == "GET" {
                return .text("<input name=\"csrf\" value=\"\(csrf)\">", headers: ["Set-Cookie": "__Host-charliflix-csrf=\(csrf); Path=/; Secure; HttpOnly; Max-Age=600"])
            }
            return .text("", status: 303, headers: ["Location": "/", "Set-Cookie": "__Host-charliflix-session=\(token); Domain=charliflix.com; Path=/; Secure; HttpOnly; Max-Age=3600"])
        }
        let invalidCookieAPI = try makeAPI(signedIn: false)
        await assertError(.invalidResponse) { try await invalidCookieAPI.login(password: "fixture") }
        let hasInvalidCookie = await invalidCookieAPI.hasSessionCookie()
        XCTAssertFalse(hasInvalidCookie)

        FixtureProtocol.install { [self] request in
            if request.httpMethod == "GET" {
                return .text("<input name=\"csrf\" value=\"\(csrf)\">", headers: ["Set-Cookie": "__Host-charliflix-csrf=\(csrf); Path=/; Secure; HttpOnly; Max-Age=600"])
            }
            return .text("", status: 303, headers: ["Location": "https://outside.invalid/collect", "Set-Cookie": "__Host-charliflix-session=\(token); Path=/; Secure; HttpOnly; Max-Age=3600"])
        }
        let redirectAPI = try makeAPI(signedIn: false)
        await assertError(.invalidResponse) { try await redirectAPI.login(password: "fixture") }
        XCTAssertEqual(FixtureProtocol.requests.count, 2)
        XCTAssertTrue(FixtureProtocol.requests.allSatisfy { $0.url?.host == "charliflix.com" })
    }

    func testRevokedSessionClearsCookieAndStopsSubsequentRequests() async throws {
        let store = FixturePersistence()
        FixtureProtocol.install { _ in .failure("SIGN_IN_REQUIRED", status: 401) }
        let api = try makeAPI(store)
        await assertError(.unauthorized) { try await api.channels() }
        let hasSession = await api.hasSessionCookie()
        XCTAssertFalse(hasSession)
        XCTAssertNil(try store.load("session"))
        await assertError(.unauthorized) { try await api.validateSession() }
        XCTAssertEqual(FixtureProtocol.requests.count, 1)
    }

    func testBoundsAdvertisedAndStreamedResponseBodies() async throws {
        let api = try makeAPI()
        FixtureProtocol.install { _ in .text("", headers: ["Content-Length": String(2 * 1024 * 1024 + 1)]) }
        await assertError(.responseTooLarge) { try await api.channels() }
        FixtureProtocol.install { _ in
            FixtureReply(status: 200, headers: ["Content-Type": "application/json"], chunks: [Data(repeating: 32, count: 1024 * 1024), Data(repeating: 32, count: 1024 * 1024), Data([32])])
        }
        await assertError(.responseTooLarge) { try await api.channels() }
    }

    func testCatalogSearchAndGuidePreserveProgrammeMetadataAndMillis() async throws {
        let api = try makeAPI()
        let programme: [String: Any] = ["id": String(repeating: "d", count: 24), "channelId": "339", "title": "Friends", "subtitle": "The One", "episode": "S01E02", "start": 1_800_000_000_000, "end": 1_800_001_800_000, "description": "Fixture description", "type": "sports", "live": true]
        var channel = fixtureChannel("339"); channel["currentProgramme"] = programme
        FixtureProtocol.install { request in
            if request.url!.path == "/api/catalog/channels" {
                let params = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!.queryItems!
                XCTAssertTrue(params.contains(URLQueryItem(name: "q", value: "friends & team")))
                XCTAssertTrue(params.contains(URLQueryItem(name: "sports", value: "1")))
                return .json(["channels": [channel], "nextCursor": NSNull(), "total": 1, "asOf": 1_800_000_000_000, "windowEnd": 1_800_086_400_000, "guideStatus": "ready", "stale": false])
            }
            return .json(["status": "ready", "channels": [["id": "339", "name": "Fixture", "status": "ready", "programmes": [programme]]]])
        }
        let page = try await api.catalog(query: "friends & team", sports: true)
        XCTAssertEqual(page.channels.first?.currentProgramme?.start, 1_800_000_000_000)
        XCTAssertEqual(page.channels.first?.currentProgramme?.episode, "S01E02")
        let guide = try await api.guide(ids: ["339"])
        XCTAssertNil(guide.from)
        XCTAssertEqual(guide.channels.first?.programmes.first?.description, "Fixture description")
        await assertError(.invalidInput) { try await api.resolve(ids: Array(repeating: "339", count: 51)) }
        await assertError(.invalidInput) { try await api.liveURL(channel: "../auth", feed: "stream") }
        let url = try await api.liveURL(channel: "339", feed: "cast")
        XCTAssertEqual(url.absoluteString, "https://charliflix.com/api/channels/339/feeds/cast/playlist.m3u8")
        XCTAssertEqual(FixtureProtocol.requests.count, 2)
    }

    func testArchiveValidatesDirectMediaAndCompensatesOnlyScheduledRotation() async throws {
        let api = try makeAPI()
        FixtureProtocol.install { request in
            .json(self.archiveFixture(mode: request.url!.path.contains("/blocks/") ? "block" : "rotation"))
        }
        let scheduled = try await api.archiveDescriptor()
        XCTAssertEqual(scheduled.initialSeek(elapsed: 10), 110)
        XCTAssertEqual(scheduled.initialSeek(elapsed: 100_000), 1000)
        XCTAssertEqual(scheduled.mediaURL?.host, "archive.org")
        let manual = try await api.archiveDescriptor(blockId: String(repeating: "a", count: 24))
        XCTAssertEqual(manual.initialSeek(elapsed: 10), 100)
        let cookies = await api.authorizedCookies(for: scheduled.mediaURL!)
        XCTAssertTrue(cookies.isEmpty)
        FixtureProtocol.install { _ in
            var value = self.archiveFixture(mode: "rotation"); value["url"] = "https://archive.org.evil.test/download/a/b.mp4"
            return .json(value)
        }
        await assertError(.invalidResponse) { try await api.archiveDescriptor() }
    }

    func testFavoriteLostResponseRetriesExactPersistedBytesBeforeReturningSnapshot() async throws {
        let store = FixturePersistence()
        let api = try makeAPI(store)
        let state = FavoriteFixture(profileID: profileID)
        state.loseNextResponse = true
        FixtureProtocol.install { state.reply($0) }
        await assertError(.network) { try await api.updateFavorite(id: "339", add: true) }
        let pending = try XCTUnwrap(store.load("pending.\(profileID)"))
        XCTAssertEqual(state.postedBodies.count, 1)
        XCTAssertEqual(pending, state.postedBodies[0])
        let snapshot = try await api.profile()
        XCTAssertEqual(snapshot?.favorites.ids, ["339"])
        XCTAssertEqual(state.postedBodies.count, 2)
        XCTAssertEqual(state.postedBodies[0], state.postedBodies[1])
        XCTAssertTrue(snapshot?.ack?.duplicate == true)
        XCTAssertNil(try store.load("pending.\(profileID)"))
        XCTAssertNotNil(try store.load("client.\(profileID)"))
    }

    func testPurgedPendingCacheCannotReuseReservedSequence() async throws {
        let store = FixturePersistence()
        let api = try makeAPI(store)
        let state = FavoriteFixture(profileID: profileID)
        state.loseNextResponse = true
        FixtureProtocol.install { state.reply($0) }
        await assertError(.network) { try await api.updateFavorite(id: "339", add: true) }
        try store.remove("pending.\(profileID)") // Simulate tvOS purging Caches.
        _ = try await api.updateFavorite(id: "310", add: true)
        let first = try object(state.postedBodies[0]), second = try object(state.postedBodies[1])
        XCTAssertEqual(first["seq"] as? Int, 1)
        XCTAssertEqual(second["seq"] as? Int, 2)
        XCTAssertEqual(first["clientId"] as? String, second["clientId"] as? String)
    }

    func testPendingPersistenceFailureReservesSequenceWithoutPosting() async throws {
        let store = FixturePersistence()
        let api = try makeAPI(store)
        let state = FavoriteFixture(profileID: profileID)
        FixtureProtocol.install { state.reply($0) }
        store.failNextPendingSave = true
        await assertError(.persistence) { try await api.updateFavorite(id: "339", add: true) }
        XCTAssertTrue(state.postedBodies.isEmpty)
        let metadata = try object(XCTUnwrap(store.load("client.\(profileID)")))
        XCTAssertEqual(metadata["seq"] as? Int, 1)
        _ = try await api.updateFavorite(id: "310", add: true)
        XCTAssertEqual(try object(state.postedBodies[0])["seq"] as? Int, 2)
    }

    func testConcurrentFavoriteWritesUseOneStableClientAndIncreasingSequences() async throws {
        let api = try makeAPI()
        let state = FavoriteFixture(profileID: profileID)
        FixtureProtocol.install { state.reply($0) }
        async let first = api.updateFavorite(id: "339", add: true)
        async let second = api.updateFavorite(id: "310", add: true)
        _ = try await (first, second)
        XCTAssertEqual(state.postedBodies.count, 2)
        let bodies = try state.postedBodies.map(object)
        XCTAssertEqual(bodies.compactMap { $0["seq"] as? Int }, [1, 2])
        XCTAssertEqual(Set(bodies.compactMap { $0["clientId"] as? String }).count, 1)
        XCTAssertEqual(Set(state.ids), ["339", "310"])
    }

    func testPendingChangeNeverCrossesPersonalProfileIdentity() async throws {
        let store = FixturePersistence()
        let firstAPI = try makeAPI(store)
        let state = FavoriteFixture(profileID: profileID)
        state.rejectProfile = true
        FixtureProtocol.install { state.reply($0) }
        await assertError(.identityChanged) { try await firstAPI.updateFavorite(id: "339", add: true) }
        XCTAssertNotNil(try store.load("pending.\(profileID)"))
        state.profileID = otherProfileID
        await assertError(.identityChanged) { try await firstAPI.profile() }
        XCTAssertEqual(state.postedBodies.count, 1)
        // Simulate app restart into a separately signed-in person. The old queue
        // remains quarantined under its original ID and is never sent as theirs.
        try store.save(JSONSerialization.data(withJSONObject: ["value": token, "expiresAt": Date().timeIntervalSince1970 + 3600]), for: "session")
        let restarted = try makeAPI(store)
        _ = try await restarted.updateFavorite(id: "310", add: true)
        XCTAssertEqual(try object(state.postedBodies.last!)["profileId"] as? String, otherProfileID)
        XCTAssertNotNil(try store.load("pending.\(profileID)"))
    }

    func testLogoutClearsSessionAndPendingButKeepsStablePerProfileClient() async throws {
        let store = FixturePersistence()
        let api = try makeAPI(store)
        let state = FavoriteFixture(profileID: profileID)
        state.loseNextResponse = true
        FixtureProtocol.install { [self] request in
            if request.url!.path == "/auth/logout" {
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://charliflix.com")
                XCTAssertTrue(request.value(forHTTPHeaderField: "Cookie")?.contains(token) == true)
                return .text("", status: 303, headers: ["Location": "/auth/login"])
            }
            return state.reply(request)
        }
        await assertError(.network) { try await api.updateFavorite(id: "339", add: true) }
        let client = try XCTUnwrap(store.load("client.\(profileID)"))
        // The tiny restored cookie record also retains its profile binding, so
        // sign-out can discard the right pending body without a profile fetch.
        let restored = try makeAPI(store)
        try await restored.logout()
        let hasSession = await restored.hasSessionCookie()
        XCTAssertFalse(hasSession)
        XCTAssertNil(try store.load("session"))
        XCTAssertNil(try store.load("pending.\(profileID)"))
        XCTAssertEqual(try store.load("client.\(profileID)"), client)
    }

    func testSharedPasswordDoesNotImportOrWritePersonalData() async throws {
        FixtureProtocol.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url!.path, "/api/profile")
            return .json(["enabled": false])
        }
        let api = try makeAPI()
        let profile = try await api.profile()
        XCTAssertNil(profile)
        await assertError(.personalProfileRequired) { try await api.updateFavorite(id: "339", add: true) }
        XCTAssertEqual(FixtureProtocol.requests.count, 2)
    }

    func testCorruptClientMetadataDoesNotSilentlyAllocateAnotherClient() async throws {
        let store = FixturePersistence()
        try store.save(Data("corrupt".utf8), for: "client.\(profileID)")
        let api = try makeAPI(store)
        let state = FavoriteFixture(profileID: profileID)
        FixtureProtocol.install { state.reply($0) }
        await assertError(.persistence) { try await api.updateFavorite(id: "339", add: true) }
        XCTAssertTrue(state.postedBodies.isEmpty)
        XCTAssertEqual(try store.load("client.\(profileID)"), Data("corrupt".utf8))
    }

    private func archiveFixture(mode: String) -> [String: Any] {
        ["type": "file", "mode": mode, "blockId": String(repeating: "a", count: 24), "nextBlockId": String(repeating: "b", count: 24), "url": "https://archive.org/download/fixture/recording.mp4", "startTime": 100, "trimStart": 100, "trimEnd": 1000, "startsAt": 1_800_000_000_000, "endsAt": 1_800_000_900_000, "serverTime": 1_800_000_000_000, "programTitle": "Archive fixture", "nextProgramTitle": "Next fixture", "description": "Fixture only", "year": 2005]
    }
}

private func fixtureChannel(_ id: String) -> [String: Any] {
    ["id": id, "name": "Fixture channel", "enabled": true, "defaultFeed": "stream", "feeds": [["id": "stream", "label": "Player 1", "enabled": true], ["id": "cast", "label": "Player 2", "enabled": true]]]
}

private func fixtureProfile(_ id: String, favorites: [String] = [], revision: Int = 0) -> [String: Any] {
    ["enabled": true, "version": 1, "profile": ["id": id, "label": "Fixture person", "createdAt": "2026-01-01T00:00:00.000Z"], "revision": revision,
     "favorites": ["version": 1, "ids": favorites],
     "history": ["version": 1, "epoch": "fixture-history", "items": []],
     "stats": ["version": 1, "epoch": "fixture-stats", "startedAt": 1000, "updatedAt": 1000, "totalWatchMs": 0, "channels": [], "shows": [], "days": [], "seenChannelIds": [], "uniqueChannelsLimited": false, "sessions": ["count": 0, "longestMs": 0]],
     "imported": false, "importAllowed": revision == 0]
}

private func object(_ data: Data) throws -> [String: Any] { try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any]) }

private final class FavoriteFixture {
    var profileID: String
    var ids: [String] = []
    var postedBodies: [Data] = []
    var loseNextResponse = false
    var rejectProfile = false
    private var revision = 0
    private var acknowledgements: [String: Int] = [:]
    private let lock = NSLock()
    init(profileID: String) { self.profileID = profileID }

    func reply(_ request: URLRequest) -> FixtureReply {
        lock.lock(); defer { lock.unlock() }
        if request.url!.path == "/api/profile" { return .json(fixtureProfile(profileID, favorites: ids, revision: revision)) }
        guard request.url!.path == "/api/profile/sync", request.httpMethod == "POST", let body = try? object(request.bodyData) else {
            XCTFail("Unexpected profile fixture request"); return .json([:], status: 500)
        }
        postedBodies.append(request.bodyData)
        if rejectProfile { rejectProfile = false; return .failure("PROFILE_ID_MISMATCH", status: 403) }
        XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://charliflix.com")
        XCTAssertEqual(body["profileId"] as? String, profileID)
        let client = body["clientId"] as! String, seq = body["seq"] as! Int
        XCTAssertNotNil(client.range(of: "^[a-f0-9]{32}$", options: .regularExpression))
        let duplicate = seq <= (acknowledgements[client] ?? 0)
        if !duplicate {
            let operations = body["operations"] as! [[String: String]]
            for operation in operations {
                let id = operation["id"]!
                if operation["type"] == "favorite.add" { if !ids.contains(id) { ids.append(id) } }
                else { ids.removeAll { $0 == id } }
            }
            acknowledgements[client] = seq; revision += 1
        }
        if loseNextResponse { loseNextResponse = false; return .transportError(.networkConnectionLost) }
        var response = fixtureProfile(profileID, favorites: ids, revision: revision)
        response["ack"] = ["clientId": client, "seq": seq, "duplicate": duplicate, "ignored": []]
        return .json(response)
    }
}

private final class FixturePersistence: TVPersistence {
    private var values: [String: Data] = [:]
    private let lock = NSLock()
    var failNextPendingSave = false
    func load(_ key: String) throws -> Data? { lock.lock(); defer { lock.unlock() }; return values[key] }
    func save(_ data: Data, for key: String) throws {
        lock.lock(); defer { lock.unlock() }
        if key.hasPrefix("pending."), failNextPendingSave { failNextPendingSave = false; throw APIError.persistence }
        values[key] = data
    }
    func remove(_ key: String) throws { lock.lock(); defer { lock.unlock() }; values.removeValue(forKey: key) }
}

private struct FixtureReply {
    let status: Int
    let headers: [String: String]
    let chunks: [Data]
    var error: URLError.Code? = nil
    static func json(_ value: [String: Any], status: Int = 200) -> FixtureReply {
        FixtureReply(status: status, headers: ["Content-Type": "application/json"], chunks: [try! JSONSerialization.data(withJSONObject: value)])
    }
    static func text(_ value: String, status: Int = 200, headers: [String: String] = [:]) -> FixtureReply {
        FixtureReply(status: status, headers: headers, chunks: [Data(value.utf8)])
    }
    static func failure(_ code: String, status: Int) -> FixtureReply { .json(["error": ["code": code, "message": "Fixture error"]], status: status) }
    static func transportError(_ code: URLError.Code) -> FixtureReply { FixtureReply(status: 0, headers: [:], chunks: [], error: code) }
}

private final class FixtureProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var handler: ((URLRequest) -> FixtureReply)?
    private static var captured: [URLRequest] = []
    static var requests: [URLRequest] { lock.lock(); defer { lock.unlock() }; return captured }
    static func install(_ handler: @escaping (URLRequest) -> FixtureReply) {
        lock.lock(); defer { lock.unlock() }; self.handler = handler; captured = []
    }
    static func reset() { lock.lock(); defer { lock.unlock() }; handler = nil; captured = [] }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var captured = request
        captured.httpBody = request.bodyData
        Self.lock.lock(); let handler = Self.handler; Self.captured.append(captured); Self.lock.unlock()
        guard let handler = handler else { client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL)); return }
        let reply = handler(captured)
        if let error = reply.error { client?.urlProtocol(self, didFailWithError: URLError(error)); return }
        let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        for chunk in reply.chunks { client?.urlProtocol(self, didLoad: chunk) }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private extension URLRequest {
    var bodyData: Data {
        if let body = httpBody { return body }
        guard let stream = httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable && data.count <= 2 * 1024 * 1024 {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(contentsOf: buffer.prefix(count))
        }
        return data
    }
}
