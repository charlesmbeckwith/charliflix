import Foundation
import Security

/// Only small session and sequence records use Keychain. tvOS can purge caches;
/// the service remains authoritative for saved profiles and acknowledged changes.
final class SecureTVPersistence: TVPersistence {
    private let service = "com.charliflix.tvOS.private.v1"
    private let directory: URL

    init(directory: URL? = nil) {
        let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        self.directory = directory ?? cache.appendingPathComponent("CharliflixPending", isDirectory: true)
    }

    private func limit(_ key: String) throws -> Int {
        if key == "session" { return 4096 }
        if key.range(of: "^client\\.[a-f0-9]{24}$", options: .regularExpression) != nil { return 512 }
        if key.range(of: "^pending\\.[a-f0-9]{24}$", options: .regularExpression) != nil { return 256 * 1024 }
        throw StorageError.invalidKey
    }

    private func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service, kSecAttrAccount as String: key]
    }

    private func pendingURL(_ key: String) throws -> URL {
        _ = try limit(key)
        let url = directory.appendingPathComponent(key + ".json")
        guard url.deletingLastPathComponent().standardizedFileURL == directory.standardizedFileURL else {
            throw StorageError.invalidKey
        }
        return url
    }

    func load(_ key: String) throws -> Data? {
        let maximum = try limit(key)
        if key.hasPrefix("pending.") {
            let file = try pendingURL(key)
            guard FileManager.default.fileExists(atPath: file.path) else { return nil }
            let info = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true,
                  (info.fileSize ?? maximum + 1) <= maximum else { throw StorageError.invalidData }
            let data = try Data(contentsOf: file)
            guard data.count <= maximum else { throw StorageError.invalidData }
            return data
        }
        var request = query(key)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data, data.count <= maximum else {
            throw StorageError.unavailable
        }
        return data
    }

    func save(_ data: Data, for key: String) throws {
        guard data.count <= (try limit(key)) else { throw StorageError.invalidData }
        if key.hasPrefix("pending.") {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                   attributes: [.posixPermissions: 0o700])
            let info = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard info.isDirectory == true, info.isSymbolicLink != true else { throw StorageError.invalidData }
            let file = try pendingURL(key)
            try data.write(to: file, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            return
        }
        let request = query(key)
        let attributes = [kSecValueData as String: data]
        let status = SecItemUpdate(request as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = request
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw StorageError.unavailable }
        } else if status != errSecSuccess { throw StorageError.unavailable }
    }

    func remove(_ key: String) throws {
        _ = try limit(key)
        if key.hasPrefix("pending.") {
            let file = try pendingURL(key)
            if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
            return
        }
        let status = SecItemDelete(query(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw StorageError.unavailable }
    }

    private enum StorageError: LocalizedError {
        case invalidKey, invalidData, unavailable
        var errorDescription: String? { "Secure app storage is unavailable. Try again." }
    }
}
