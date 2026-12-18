import Foundation
import CryptoKit
import Security
import LocalAuthentication
import WebKit

public enum ProviderVaultError: Error, LocalizedError {
    case invalidProvider
    case authenticationFailed
    case biometricLockout(until: Date)
    case keychain(OSStatus)
    case keyMissing
    case fileMissing
    case corruptVault
    case tooLarge
    case unsupportedOperation

    public var errorDescription: String? {
        switch self {
        case .invalidProvider: return "Invalid provider identifier."
        case .authenticationFailed: return "Device authentication failed."
        case .biometricLockout(let until): return "Vault access is locked until \(ISO8601DateFormatter().string(from: until))."
        case .keychain(let status): return "Secure key storage failed (\(status))."
        case .keyMissing: return "The provider vault key is missing; encrypted data was preserved."
        case .fileMissing: return "Provider vault does not exist."
        case .corruptVault: return "Provider vault is corrupt or unsupported; it was not deleted."
        case .tooLarge: return "Provider vault exceeds the configured size limit."
        case .unsupportedOperation: return "Unsupported vault operation."
        }
    }
}

public protocol VaultAuthorizing {
    func authorize(reason: String) async throws -> LAContext
}

public protocol VaultKeyStoring {
    func key(for providerID: String, context: LAContext) throws -> SymmetricKey
    func existingKey(for providerID: String, context: LAContext) throws -> SymmetricKey
    func deleteKey(for providerID: String, context: LAContext) throws
}

public final class DeviceOwnerAuthorizer: VaultAuthorizing {
    private let defaults: UserDefaults
    private let now: () -> Date
    private let failureKey = "providerBrain.biometricFailures"
    private let lockKey = "providerBrain.biometricLockedUntil"

    public init(defaults: UserDefaults = .standard, now: @escaping () -> Date = Date.init) {
        self.defaults = defaults
        self.now = now
    }

    public func authorize(reason: String) async throws -> LAContext {
        let lockedUntil = defaults.object(forKey: lockKey) as? Date
        if let lockedUntil, now() < lockedUntil {
            throw ProviderVaultError.biometricLockout(until: lockedUntil)
        }

        let context = LAContext()
        context.localizedCancelTitle = "Cancel"
        let useDeviceOwnerAuthentication = lockedUntil != nil
        let biometricsAvailable = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        let policy: LAPolicy = useDeviceOwnerAuthentication || !biometricsAvailable
            ? .deviceOwnerAuthentication
            : .deviceOwnerAuthenticationWithBiometrics

        do {
            try await context.evaluatePolicy(policy, localizedReason: reason)
            defaults.set(0, forKey: failureKey)
            defaults.removeObject(forKey: lockKey)
            return context
        } catch {
            let failures = defaults.integer(forKey: failureKey) + 1
            defaults.set(failures, forKey: failureKey)
            if failures >= 3 {
                let deadline = now().addingTimeInterval(30 * 60)
                defaults.set(deadline, forKey: lockKey)
                throw ProviderVaultError.biometricLockout(until: deadline)
            }
            throw ProviderVaultError.authenticationFailed
        }
    }
}

public final class KeychainVaultKeyStore: VaultKeyStoring {
    public init() {}

    public func key(for providerID: String, context: LAContext) throws -> SymmetricKey {
        guard Self.valid(providerID) else { throw ProviderVaultError.invalidProvider }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.adriansmindos.provider-vault",
            kSecAttrAccount as String: providerID,
            kSecReturnData as String: true,
            kSecUseAuthenticationContext as String: context,
            kSecUseOperationPrompt as String: "Unlock Adrian's Mind OS provider vault"
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let bytes = result as? Data, bytes.count == 32 {
            return SymmetricKey(data: bytes)
        }
        guard status == errSecItemNotFound else { throw ProviderVaultError.keychain(status) }

        var random = Data(count: 32)
        let randomStatus = random.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, 32, buffer.baseAddress!)
        }
        guard randomStatus == errSecSuccess else { throw ProviderVaultError.keychain(randomStatus) }

        var accessError: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            kCFAllocatorDefault,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            [.biometryCurrentSet, .or, .devicePasscode],
            &accessError
        ) else {
            if let error = accessError?.takeRetainedValue() { throw error }
            throw ProviderVaultError.authenticationFailed
        }
        let add: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.adriansmindos.provider-vault",
            kSecAttrAccount as String: providerID,
            kSecAttrAccessControl as String: access,
            kSecValueData as String: random,
            kSecUseAuthenticationContext as String: context
        ]
        let addStatus = SecItemAdd(add as CFDictionary, nil)
        guard addStatus == errSecSuccess || addStatus == errSecDuplicateItem else {
            throw ProviderVaultError.keychain(addStatus)
        }
        if addStatus == errSecDuplicateItem {
            return try key(for: providerID, context: context)
        }
        return SymmetricKey(data: random)
    }

    public func existingKey(for providerID: String, context: LAContext) throws -> SymmetricKey {
        guard Self.valid(providerID) else { throw ProviderVaultError.invalidProvider }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.adriansmindos.provider-vault",
            kSecAttrAccount as String: providerID,
            kSecReturnData as String: true,
            kSecUseAuthenticationContext as String: context,
            kSecUseOperationPrompt as String: "Unlock Adrian's Mind OS provider vault"
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let bytes = result as? Data, bytes.count == 32 else {
            if status == errSecItemNotFound { throw ProviderVaultError.keyMissing }
            throw ProviderVaultError.keychain(status)
        }
        return SymmetricKey(data: bytes)
    }

    public func deleteKey(for providerID: String, context: LAContext) throws {
        guard Self.valid(providerID) else { throw ProviderVaultError.invalidProvider }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.adriansmindos.provider-vault",
            kSecAttrAccount as String: providerID,
            kSecUseAuthenticationContext as String: context,
            kSecUseOperationPrompt as String: "Remove Adrian's Mind OS provider vault key"
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ProviderVaultError.keychain(status) }
    }

    private static func valid(_ value: String) -> Bool {
        value.range(of: "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$", options: .regularExpression) != nil
    }
}

private struct EncryptedVaultDocument: Codable {
    let format: String
    let version: Int
    let providerID: String
    let sealedBox: Data
}

public final class ProviderVaultStore {
    private let directory: URL
    private let authorizer: VaultAuthorizing
    private let keyStore: VaultKeyStoring
    private let fileManager: FileManager

    public init(directory: URL? = nil, authorizer: VaultAuthorizing = DeviceOwnerAuthorizer(), keyStore: VaultKeyStoring = KeychainVaultKeyStore(), fileManager: FileManager = .default) throws {
        self.fileManager = fileManager
        self.authorizer = authorizer
        self.keyStore = keyStore
        if let directory {
            self.directory = directory
        } else {
            self.directory = try fileManager.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        }
        try fileManager.createDirectory(at: self.directory, withIntermediateDirectories: true)
    }

    public func write(providerID: String, plaintextJSON: Data) async throws {
        guard Self.valid(providerID), plaintextJSON.count <= 10 * 1024 * 1024 else { throw ProviderVaultError.invalidProvider }
        let context = try await authorizer.authorize(reason: "Authenticate to save the \(providerID) provider vault.")
        let target = fileURL(providerID)
        let key = try fileManager.fileExists(atPath: target.path)
            ? keyStore.existingKey(for: providerID, context: context)
            : keyStore.key(for: providerID, context: context)
        let aad = Data("adrian-mindos-provider-vault:\(providerID):1".utf8)
        let box = try AES.GCM.seal(plaintextJSON, using: key, authenticating: aad)
        let document = EncryptedVaultDocument(format: "adrian-mindos-provider-vault", version: 1, providerID: providerID, sealedBox: box.combined ?? Data())
        let encoded = try JSONEncoder().encode(document)
        #if os(iOS)
        try encoded.write(to: target, options: [.atomic, .completeFileProtectionUnlessOpen])
        #else
        try encoded.write(to: target, options: [.atomic])
        #endif
    }

    public func read(providerID: String) async throws -> Data {
        guard Self.valid(providerID) else { throw ProviderVaultError.invalidProvider }
        let target = fileURL(providerID)
        guard fileManager.fileExists(atPath: target.path) else { throw ProviderVaultError.fileMissing }
        let context = try await authorizer.authorize(reason: "Authenticate to open the \(providerID) provider vault.")
        let encoded = try Data(contentsOf: target)
        guard encoded.count <= 20 * 1024 * 1024,
              let document = try? JSONDecoder().decode(EncryptedVaultDocument.self, from: encoded),
              document.format == "adrian-mindos-provider-vault",
              document.version == 1,
              document.providerID == providerID,
              let box = try? AES.GCM.SealedBox(combined: document.sealedBox) else {
            throw ProviderVaultError.corruptVault
        }
        let key = try keyStore.existingKey(for: providerID, context: context)
        let aad = Data("adrian-mindos-provider-vault:\(providerID):1".utf8)
        do {
            let plaintext = try AES.GCM.open(box, using: key, authenticating: aad)
            guard plaintext.count <= 10 * 1024 * 1024 else { throw ProviderVaultError.tooLarge }
            return plaintext
        } catch let error as ProviderVaultError { throw error }
        catch { throw ProviderVaultError.corruptVault }
    }

    public func remove(providerID: String) async throws {
        guard Self.valid(providerID) else { throw ProviderVaultError.invalidProvider }
        let context = try await authorizer.authorize(reason: "Authenticate to remove the \(providerID) provider vault.")
        let target = fileURL(providerID)
        if fileManager.fileExists(atPath: target.path) { try fileManager.removeItem(at: target) }
        try keyStore.deleteKey(for: providerID, context: context)
    }

    private func fileURL(_ providerID: String) -> URL {
        directory.appendingPathComponent("\(providerID).vault.enc", isDirectory: false)
    }

    private static func valid(_ value: String) -> Bool {
        value.range(of: "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$", options: .regularExpression) != nil
    }
}

/// A narrow WKWebView bridge. The 256-bit vault key never crosses into JavaScript.
@available(iOS 14.0, *)
public final class ProviderVaultMessageHandler: NSObject, WKScriptMessageHandlerWithReply {
    private let store: ProviderVaultStore
    private let allowedHost: String

    public init(store: ProviderVaultStore, allowedHost: String) {
        self.store = store
        self.allowedHost = allowedHost
    }

    public static func install(on webView: WKWebView, store: ProviderVaultStore, allowedHost: String) {
        precondition(!allowedHost.isEmpty && !allowedHost.contains("/"), "A trusted hostname is required")
        let handler = ProviderVaultMessageHandler(store: store, allowedHost: allowedHost)
        webView.configuration.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: "providerVault")
    }

    public func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == "https",
              message.frameInfo.securityOrigin.host == allowedHost,
              let body = message.body as? [String: Any],
              let operation = body["operation"] as? String,
              let providerID = body["providerId"] as? String else {
            replyHandler(nil, "Invalid provider vault request.")
            return
        }
        Task {
            do {
                switch operation {
                case "write":
                    guard let encoded = body["plaintextBase64"] as? String,
                          encoded.count <= 14_000_000,
                          let data = Data(base64Encoded: encoded) else { throw ProviderVaultError.corruptVault }
                    try await store.write(providerID: providerID, plaintextJSON: data)
                    replyHandler(["ok": true], nil)
                case "read":
                    let data = try await store.read(providerID: providerID)
                    replyHandler(["ok": true, "plaintextBase64": data.base64EncodedString()], nil)
                case "remove":
                    try await store.remove(providerID: providerID)
                    replyHandler(["ok": true], nil)
                default:
                    throw ProviderVaultError.unsupportedOperation
                }
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }
}
