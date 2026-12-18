import XCTest
import CryptoKit
import LocalAuthentication
@testable import ProviderBrainVault

private final class TestAuthorizer: VaultAuthorizing {
    var calls = 0
    func authorize(reason: String) async throws -> LAContext { calls += 1; return LAContext() }
}

private final class TestKeyStore: VaultKeyStoring {
    private var keys: [String: SymmetricKey] = [:]
    func key(for providerID: String, context: LAContext) throws -> SymmetricKey {
        if let key = keys[providerID] { return key }
        let key = SymmetricKey(size: .bits256)
        keys[providerID] = key
        return key
    }
    func existingKey(for providerID: String, context: LAContext) throws -> SymmetricKey {
        guard let key = keys[providerID] else { throw ProviderVaultError.keyMissing }
        return key
    }
    func deleteKey(for providerID: String, context: LAContext) throws { keys.removeValue(forKey: providerID) }
}

final class ProviderVaultStoreTests: XCTestCase {
    func testWriteReadRoundTripAndAuthenticateEveryTime() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let auth = TestAuthorizer()
        let store = try ProviderVaultStore(directory: directory, authorizer: auth, keyStore: TestKeyStore())
        let input = Data("{\"providerId\":\"openai\",\"schemaVersion\":1}".utf8)
        try await store.write(providerID: "openai", plaintextJSON: input)
        let output = try await store.read(providerID: "openai")
        XCTAssertEqual(output, input)
        XCTAssertEqual(auth.calls, 2)
        let disk = try Data(contentsOf: directory.appendingPathComponent("openai.vault.enc"))
        XCTAssertFalse(String(decoding: disk, as: UTF8.self).contains("schemaVersion"))
    }

    func testRejectsPathTraversalAndCorruptVaultWithoutDeletingIt() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = try ProviderVaultStore(directory: directory, authorizer: TestAuthorizer(), keyStore: TestKeyStore())
        do {
            try await store.write(providerID: "../escape", plaintextJSON: Data("{}".utf8))
            XCTFail("Expected invalid provider id")
        } catch {}
        let path = directory.appendingPathComponent("openai.vault.enc")
        try Data("not-json".utf8).write(to: path)
        do {
            _ = try await store.read(providerID: "openai")
            XCTFail("Expected corrupt vault")
        } catch {}
        XCTAssertTrue(FileManager.default.fileExists(atPath: path.path), "Corrupt data must not be auto-wiped")
    }
}
