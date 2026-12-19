# Intelligence improvement queue

`eve-workbench.tsx` contains the Intelligence workbench and `nuance-call.tsx` checks provider readiness and microphone permission before a call. No live Nuance session or model-capability claim has been verified. Next: inspect mobile video empty/disabled states and model selection against actual catalog data, including missing credentials and provider failure. Provider adapters and session backends belong to Account 3.

The idle Nuance video area now explains that video appears on connection while keeping the video element mounted for provider tracks. At 375×800 in a local auth-disabled test, the placeholder was visible, the video hidden, Start disabled with a missing-key explanation, no horizontal document overflow, and axe reported zero violations. A real call was not tested.
