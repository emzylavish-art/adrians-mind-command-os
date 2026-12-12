# Advanced Conversation Styles

## Implemented

The existing chat personality field is the style-selection source of truth. Styles remain conversation-scoped and are passed through the existing prompt composition path; changing the selected model does not rewrite the saved conversation style.

- `src/lib/mind/personalities/index.ts` contains 140 built-in style records plus the `custom` conversation profile. Each built-in record has its own identifier, category, description, keywords and system instruction.
- `uncensored`, `evil-ai` and `unhinged` have independent instruction profiles and regression assertions. The Evil AI persona is explicitly fictional, has no independent agenda, and grants no new permissions.
- The chat selector is searchable by style name, description, category and keywords. Options are grouped into personality, intelligence, cybersecurity, development, business, creative, learning and custom categories.
- `src/lib/mind/personalities/custom-style.ts` validates and formats a structured custom profile. The chat builder supports name, description, user-defined category, tone, response depth, technical level, keywords and behavioural instructions, with an instruction preview.
- Custom edits are saved to the current conversation through the existing `customPersonality` field. Legacy free-text profiles longer than 430 characters remain intact until the user chooses to shorten them; the builder does not silently truncate them.
- The style layer changes communication and task approach only. It does not grant tool, account, operating-system, network, approval or production permissions.

## Current boundaries

This is a conversation-level custom style builder, not yet a reusable account-wide custom style library. The following items from the full blueprint remain open:

1. Cross-conversation custom style records with owner-scoped persistence and versioned snapshots.
2. Global style favourites and recently-used history.
3. Built-in style preview before activation, separate from the active-style description.
4. Duplicate, rename, export/import and delete lifecycle for reusable custom styles.
5. Custom icon and accent-colour selection.
6. A dedicated cross-provider integration matrix proving instruction parity for every configured provider/model.

Do not describe those open items as implemented. The current tests verify 140 unique built-in IDs, 140 distinct instructions, required metadata, and separation of the three primary styles.
