import XCTest
@testable import AdrianMindOS

final class PhoneControlSafetyTests: XCTestCase {
    private let baseState = PhoneControlSafety.SafetyState(
        emergencyStopped: false,
        sessionEpoch: 1,
        dryRun: false,
        approvedApps: ["Notes", "Messages"]
    )

    func testContractCompatibility() {
        XCTAssertTrue(PhoneControlSafety.isContractCompatible(remoteProtocolMajor: 1))
        XCTAssertFalse(PhoneControlSafety.isContractCompatible(remoteProtocolMajor: 2))
        XCTAssertEqual(PhoneControlSafety.mindOsContractVersion, "2027.1.0")
        XCTAssertEqual(PhoneControlSafety.nyxContractVersion, "0.14.0")
        XCTAssertEqual(PhoneControlSafety.phoneAppContractVersion, "0.1.0")
    }

    func testDeniesWhenEmergencyStopActive() {
        let stopped = PhoneControlSafety.SafetyState(
            emergencyStopped: true,
            sessionEpoch: 1,
            dryRun: false,
            approvedApps: ["Notes"]
        )
        let verdict = PhoneControlSafety.evaluate(
            state: stopped,
            request: .init(
                actionId: "a1",
                taskId: "t1",
                actionType: "observe",
                targetApp: "Notes",
                tier: .observeOnly,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(verdict.decision, .deny)
        XCTAssertEqual(verdict.reason, "emergency_stop_active")
        XCTAssertFalse(verdict.snapshotRequired)
    }

    func testDeniesMissingIdentifiers() {
        let verdict = PhoneControlSafety.evaluate(
            state: baseState,
            request: .init(
                actionId: "  ",
                taskId: "t1",
                actionType: "observe",
                targetApp: "Notes",
                tier: .observeOnly,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(verdict.decision, .deny)
        XCTAssertEqual(verdict.reason, "missing_identifiers")
    }

    func testDeniesStaleEpoch() {
        let verdict = PhoneControlSafety.evaluate(
            state: baseState,
            request: .init(
                actionId: "a2",
                taskId: "t1",
                actionType: "observe",
                targetApp: "Notes",
                tier: .observeOnly,
                commandEpoch: 0
            )
        )
        XCTAssertEqual(verdict.decision, .deny)
        XCTAssertEqual(verdict.reason, "stale_session_epoch")
    }

    func testDeniesBlindCoordinates() {
        let verdict = PhoneControlSafety.evaluate(
            state: baseState,
            request: .init(
                actionId: "a3",
                taskId: "t1",
                actionType: "tap",
                targetApp: "Notes",
                tier: .reversibleLowRisk,
                commandEpoch: 1,
                blindCoordinates: true
            )
        )
        XCTAssertEqual(verdict.decision, .deny)
        XCTAssertEqual(verdict.reason, "blind_coordinates_forbidden")
    }

    func testDeniesPasswordManagersAndSensitiveFields() {
        let openApproved = PhoneControlSafety.SafetyState(
            emergencyStopped: false,
            sessionEpoch: 1,
            dryRun: false,
            approvedApps: []
        )
        let v1 = PhoneControlSafety.evaluate(
            state: openApproved,
            request: .init(
                actionId: "a4",
                taskId: "t1",
                actionType: "tap",
                targetApp: "1Password",
                tier: .reversibleLowRisk,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(v1.decision, .deny)
        XCTAssertEqual(v1.reason, "sensitive_surface_redacted")

        let v2 = PhoneControlSafety.evaluate(
            state: baseState,
            request: .init(
                actionId: "a5",
                taskId: "t1",
                actionType: "type",
                targetApp: "Notes",
                fieldHint: "totp_code",
                tier: .reversibleLowRisk,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(v2.decision, .deny)
        XCTAssertEqual(v2.reason, "sensitive_surface_redacted")
    }

    func testDeniesForbiddenPrivilegesAndUnapprovedApps() {
        let v1 = PhoneControlSafety.evaluate(
            state: baseState,
            request: .init(
                actionId: "a6",
                taskId: "t1",
                actionType: "shell",
                targetApp: "Notes",
                tier: .reversibleLowRisk,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(v1.decision, .deny)
        XCTAssertEqual(v1.reason, "forbidden_privilege")

        let v2 = PhoneControlSafety.evaluate(
            state: baseState,
            request: .init(
                actionId: "a7",
                taskId: "t1",
                actionType: "tap",
                targetApp: "Settings",
                tier: .reversibleLowRisk,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(v2.decision, .deny)
        XCTAssertEqual(v2.reason, "unapproved_application")
    }

    func testAllowsTier1ObserveAndBlocksDryRunMutation() {
        let dryState = PhoneControlSafety.SafetyState(
            emergencyStopped: false,
            sessionEpoch: 1,
            dryRun: true,
            approvedApps: ["Notes"]
        )
        let obs = PhoneControlSafety.evaluate(
            state: dryState,
            request: .init(
                actionId: "a8",
                taskId: "t1",
                actionType: "observe",
                targetApp: "Notes",
                tier: .observeOnly,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(obs.decision, .allow)
        XCTAssertEqual(obs.reason, "tier1_observe_allowed")

        let blocked = PhoneControlSafety.evaluate(
            state: dryState,
            request: .init(
                actionId: "a9",
                taskId: "t1",
                actionType: "tap",
                targetApp: "Notes",
                tier: .reversibleLowRisk,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(blocked.decision, .deny)
        XCTAssertEqual(blocked.reason, "dry_run_blocks_input")
    }

    func testRequiresConfirmationForConsequentialAndSnapshotsTier2() {
        let confirm = PhoneControlSafety.evaluate(
            state: baseState,
            request: .init(
                actionId: "a10",
                taskId: "t1",
                actionType: "send",
                targetApp: "Messages",
                tier: .reversibleLowRisk,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(confirm.decision, .confirmRequired)
        XCTAssertEqual(confirm.reason, "consequential_requires_confirmation")
        XCTAssertTrue(confirm.snapshotRequired)

        let tier2 = PhoneControlSafety.evaluate(
            state: baseState,
            request: .init(
                actionId: "a11",
                taskId: "t1",
                actionType: "scroll",
                targetApp: "Notes",
                tier: .reversibleLowRisk,
                commandEpoch: 1
            )
        )
        XCTAssertEqual(tier2.decision, .allow)
        XCTAssertEqual(tier2.reason, "tier2_reversible_with_snapshot")
        XCTAssertTrue(tier2.snapshotRequired)
    }
}
