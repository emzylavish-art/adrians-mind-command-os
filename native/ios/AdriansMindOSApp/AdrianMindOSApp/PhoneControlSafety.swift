import Foundation

/// Explicit iOS version contract and fail-closed 3-tier Phone Control App safety controller.
/// Mirrors `src/lib/mind/phone-control-contract.ts`, `blood-gateway/safety_controller.blood`,
/// and `native/android/PhoneControlService/PhoneSafetyController.kt` 1:1.
///
/// Early builds deploy via cloud Mac (GitHub Actions `macos-15`, Expo EAS, or Codemagic)
/// with Developer Mode sideloading; App Store/TestFlight requires an Apple Developer account.
public enum PhoneControlSafety {
    public static let mindOsContractVersion = "2027.1.0"
    public static let nyxContractVersion = "0.14.0"
    public static let phoneAppContractVersion = "0.1.0"
    public static let protocolMajor = 1

    public enum PermissionTier: String, Codable {
        case observeOnly = "observe-only"
        case reversibleLowRisk = "reversible-low-risk"
        case consequential = "consequential"
    }

    public enum Decision: String, Codable {
        case allow = "allow"
        case confirmRequired = "confirm-required"
        case deny = "deny"
    }

    public struct SafetyState {
        public let emergencyStopped: Bool
        public let sessionEpoch: Int64
        public let dryRun: Bool
        public let approvedApps: [String]

        public init(emergencyStopped: Bool, sessionEpoch: Int64, dryRun: Bool, approvedApps: [String] = []) {
            self.emergencyStopped = emergencyStopped
            self.sessionEpoch = sessionEpoch
            self.dryRun = dryRun
            self.approvedApps = approvedApps
        }
    }

    public struct ActionRequest {
        public let actionId: String
        public let taskId: String
        public let actionType: String
        public let targetApp: String
        public let fieldHint: String
        public let tier: PermissionTier
        public let commandEpoch: Int64
        public let requiresConsent: Bool
        public let blindCoordinates: Bool

        public init(
            actionId: String,
            taskId: String,
            actionType: String,
            targetApp: String,
            fieldHint: String = "",
            tier: PermissionTier,
            commandEpoch: Int64,
            requiresConsent: Bool = false,
            blindCoordinates: Bool = false
        ) {
            self.actionId = actionId
            self.taskId = taskId
            self.actionType = actionType
            self.targetApp = targetApp
            self.fieldHint = fieldHint
            self.tier = tier
            self.commandEpoch = commandEpoch
            self.requiresConsent = requiresConsent
            self.blindCoordinates = blindCoordinates
        }
    }

    public struct Verdict: Equatable {
        public let decision: Decision
        public let reason: String
        public let snapshotRequired: Bool
    }

    private static let passwordManagers = [
        "1password", "bitwarden", "keepass", "keychain",
        "lastpass", "dashlane", "authenticator", "passwords",
    ]
    private static let sensitiveFields = [
        "password", "passcode", "pin", "cvv", "otp",
        "totp", "seed", "recovery", "secret", "token", "ssn",
    ]
    private static let forbiddenPrivileges: Set<String> = [
        "exec", "shell", "admin", "sudo", "read_password", "raw_remote",
    ]
    private static let consequentialActions: Set<String> = [
        "send", "delete", "pay", "payment", "transfer", "install", "deploy", "commit",
    ]

    public static func isContractCompatible(remoteProtocolMajor: Int) -> Bool {
        remoteProtocolMajor == protocolMajor
    }

    public static func isSensitiveSurface(appName: String, fieldHint: String = "") -> Bool {
        let appLow = appName.lowercased()
        let hintLow = fieldHint.lowercased()
        if passwordManagers.contains(where: { appLow.contains($0) }) { return true }
        return sensitiveFields.contains(where: { hintLow.contains($0) })
    }

    public static func evaluate(state: SafetyState, request: ActionRequest) -> Verdict {
        if state.emergencyStopped {
            return Verdict(decision: .deny, reason: "emergency_stop_active", snapshotRequired: false)
        }
        if request.actionId.trimmingCharacters(in: .whitespaces).isEmpty ||
            request.taskId.trimmingCharacters(in: .whitespaces).isEmpty {
            return Verdict(decision: .deny, reason: "missing_identifiers", snapshotRequired: false)
        }
        if request.commandEpoch != state.sessionEpoch {
            return Verdict(decision: .deny, reason: "stale_session_epoch", snapshotRequired: false)
        }
        if request.blindCoordinates {
            return Verdict(decision: .deny, reason: "blind_coordinates_forbidden", snapshotRequired: false)
        }
        if isSensitiveSurface(appName: request.targetApp, fieldHint: request.fieldHint) {
            return Verdict(decision: .deny, reason: "sensitive_surface_redacted", snapshotRequired: false)
        }
        let actionLow = request.actionType.lowercased()
        if forbiddenPrivileges.contains(actionLow) {
            return Verdict(decision: .deny, reason: "forbidden_privilege", snapshotRequired: false)
        }
        let appLow = request.targetApp.lowercased()
        if !state.approvedApps.isEmpty && !state.approvedApps.contains(where: { $0.lowercased() == appLow }) {
            return Verdict(decision: .deny, reason: "unapproved_application", snapshotRequired: false)
        }
        if request.tier == .observeOnly {
            return Verdict(decision: .allow, reason: "tier1_observe_allowed", snapshotRequired: false)
        }
        if state.dryRun {
            return Verdict(decision: .deny, reason: "dry_run_blocks_input", snapshotRequired: true)
        }
        if request.tier == .consequential || request.requiresConsent || consequentialActions.contains(actionLow) {
            return Verdict(decision: .confirmRequired, reason: "consequential_requires_confirmation", snapshotRequired: true)
        }
        return Verdict(decision: .allow, reason: "tier2_reversible_with_snapshot", snapshotRequired: true)
    }
}
