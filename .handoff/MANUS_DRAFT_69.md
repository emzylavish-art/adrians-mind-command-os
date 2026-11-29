# Manus handoff for draft PR 69

Branch: `fix/image-generation-receipts-20261127`
Base: `main` at `4c07441c95cc17628757ef5d4f6260a6be78ac99`
Pull request: https://github.com/emzylavish-art/adrians-mind-command-os/pull/69

Tested source commit: `68d6e34086054fd2b4255d98f268a6ac6c850dda`

Do not merge or deploy from this note. Manus owns integration, merge, and deployment.

## Implemented in this commit

- Reply sources come from prose links only. A link that exists only inside a fenced code block does not open Sources. A reply that says no citations were created does not open Sources.
- The reply menu shows the capability list from `FRONTIER_CAPABILITIES`. A missing row says not connected. A gated row says local only. The list does not claim the HP EliteBook or iPhone ran the action.

## Test evidence

Command:

```bash
node --experimental-strip-types --test src/lib/mind/reply-actions.test.ts src/lib/mind/frontier-2031.test.ts src/lib/mind/blocks.test.ts
```

Result on this tree before the commit: 17 passed, 0 failed, 0 skipped.

## Still blocked

These are not implemented here because they need an owner decision, a device, a provider, or a production move:

- Product decisions still open in the five-way ledgers: C2/AA-028, C2/AA-038, C2/AA-039, C2/AA-093, C2/AA-095, C2/AA-097, C2/AA-101, C2/AA-113, C2/AA-132, C3/AA-022, C3/AA-025, C4/AA-037, C4/AA-045.
- Device or deployment steps still open: C2/AA-076, C3/AA-167, C3/AA-174, C3/AA-235, C5/AA-020, C5/AA-025.
- A continuous live microphone session was not observed. Do not mark it verified.
- No Windows launch, signing certificate, paired PC, Notion page ID, or Stage 0 phrase was added.
- Production remains on `4c07441c95cc17628757ef5d4f6260a6be78ac99`. This draft was not merged and was not deployed.

## Architecture follow-up

`script-tests` failed on `cb2b9f280343f4d78d053676bdfe864b1377767f` because `chat-pane.tsx` imported `frontier-2031` directly and crossed the reviewed runtime dependency limit of 27. The capability list now comes through `reply-actions`, which the pane already imported. Local checks: 18 reply and frontier tests passed, and the architecture baseline passed. This note does not authorize a merge or deployment. Production remains on `4c07441c95cc17628757ef5d4f6260a6be78ac99`.
