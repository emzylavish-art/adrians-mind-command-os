# Manus handoff for draft PR 69

Branch: `fix/image-generation-receipts-20261127`
Base: `main` at `4c07441c95cc17628757ef5d4f6260a6be78ac99`
Pull request: https://github.com/emzylavish-art/adrians-mind-command-os/pull/69

This file is part of the commit that contains the source change below. The exact SHA is the commit that added this file. Do not merge or deploy from this note. Manus owns integration, merge, and deployment.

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
