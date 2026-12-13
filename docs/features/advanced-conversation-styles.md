# Advanced Conversation Styles

## Implemented

The existing chat personality field remains the source of truth. Styles are conversation-scoped and enter the shared instruction-composition path; changing the answer model does not silently reset a conversation's selected style.

- `src/lib/mind/personalities/index.ts` contains 140 built-in style records with distinct IDs, categories, descriptions, keywords and instructions.
- `uncensored`, `evil-ai` and `unhinged` have independent instruction profiles and regression assertions. The Evil AI persona is explicitly fictional, has no independent agenda, and grants no new permissions.
- The chat selector searches names, descriptions, categories and keywords and groups the catalogue into personality, intelligence, cybersecurity, development, business, creative, learning and custom categories.
- The Custom Style Builder supports name, description, user-defined category, tone, response depth, technical level, keywords and behavioural instructions. Legacy free-text profiles are preserved rather than silently truncated.
- Reusable custom styles are stored in the owner workspace snapshot, not only in the active chat. The library supports search, favourites, recently-used ordering, create, apply, duplicate, edit/rename, version increments and delete.
- Each conversation keeps its applied instruction snapshot and style version. Editing or deleting a library entry does not rewrite existing conversations; the user must explicitly reapply an updated version.
- The style layer changes communication and task approach only. It does not grant tools, account, operating-system, network, approval or production permissions.

## Remaining verification and polish

1. Verify reusable style persistence across separate authenticated devices/sessions; storage is owner-workspace-backed, but no real multi-device sign-in test was performed in this implementation phase.
2. Add optional custom icon/accent-colour fields.
3. Add safe export/import for user-created styles.
4. Improve built-in style preview so it can show the selected style's actual instruction profile without activating it.
5. Complete provider-by-provider parity tests across every configured model provider and local model adapter.
6. Perform desktop and mobile visual regression on authenticated sessions.

Do not describe those remaining verification and polish items as completed. The style feature remains separate from tool permissions and the shared execution approval system.
