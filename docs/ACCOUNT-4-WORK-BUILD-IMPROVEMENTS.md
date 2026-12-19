# Work and Build improvement queue

`build-workspace.tsx` contains task composition, project selection, draft recovery, `code-ide.tsx`, browser status and execution output. Inspection does not establish that a worker is available or a task executes. Next: reproduce mobile task entry and switching, test failure and draft recovery, and exercise genuine evidence/status with an authorized worker. Execution and browser services belong to Account 3; no changes have been made to them in this iteration.

A source review found that sending a transcript to the hosted Build runtime replaced an existing task without warning. The hosted path now keeps a nonempty task and tells the user to copy the transcript into it; an empty task still receives the transcript for review. A source-contract regression test covers the guard; hosted-worker browser testing remains outstanding.

Build read-aloud now distinguishes an empty result from an unavailable browser, warns when only the first 1,000 characters are read, and reports speech start/failure without claiming playback success. A callback-level stub test covers empty output, truncation, saved pace, failure and stale errors; no physical listening was performed.
