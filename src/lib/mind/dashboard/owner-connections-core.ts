export type GmailAccountRecord = {
  externalAccountId?: string;
  accountLabel?: string;
  workspaceName?: string;
  connectedAt: string;
};

export type OwnerConnectionCard = {
  section: "tools" | "connected";
  id: string;
  name: string;
  detail: string;
  status: string;
};

/** One visible card per independently authorized Gmail identity. */
export function gmailConnectionCards(records: readonly GmailAccountRecord[], activeAccountId?: string | null): OwnerConnectionCard[] {
  return records.map((record) => {
    const accountId = record.externalAccountId || "legacy:" + record.connectedAt;
    const detail = record.accountLabel?.trim() || record.workspaceName?.trim() || "Google account";
    return {
      section: "connected",
      id: "gmail/" + accountId,
      name: "Gmail",
      detail,
      status: record.externalAccountId && record.externalAccountId === activeAccountId
        ? "Default · Authorization saved"
        : "Authorization saved",
    };
  });
}
