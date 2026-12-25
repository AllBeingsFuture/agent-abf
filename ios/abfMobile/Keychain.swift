import Foundation
import Security

enum DeviceStore {
    static var pending: Bool {
        get { UserDefaults.standard.bool(forKey: "pairPending") }
        set { UserDefaults.standard.set(newValue, forKey: "pairPending") }
    }
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "abf.mobile.v1",
        kSecAttrAccount as String: "desktop",
        kSecAttrSynchronizable as String: false
    ]
    static func read() throws -> Credential? {
        var q = query
        q[kSecReturnData as String] = true
        var data: CFTypeRef?
        let result = SecItemCopyMatching(q as CFDictionary, &data)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let bytes = data as? Data else { throw WireError.storage }
        return try JSONDecoder().decode(Credential.self, from: bytes)
    }
    static func save(_ value: Credential) throws {
        var q = query
        q[kSecValueData as String] = try JSONEncoder().encode(value)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        try clear()
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else { throw WireError.storage }
    }
    static func clear() throws {
        let result = SecItemDelete(query as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw WireError.storage }
    }
}
