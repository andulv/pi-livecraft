# Session Library

`SessionLibraryPage.tsx` owns the `/sessions` page and never mounts the project or live Pi controllers. It filters the backend catalog locally, submits one explicit literal body search, and loads one selected saved transcript. Selection and filters remain page state; v1 has no session or message deep links.

The reader reuses `conversation/Conversation` with its `readOnly` capability. That capability forbids live callbacks, a working directory, and the action controls that could fork, delete, retry, retract, open a host file, open a subagent, or request current Pi settings. Copy and ordinary conversation disclosures remain available. The normal bounded tail history and scroll behavior are unchanged.

All HTTP calls go through `src/api.ts`. The backend worker is the source of folder and transcript data; this feature does not inspect registered projects or Pi processes. Search results are literal, newest first and may report partial coverage when the worker's bounded cache cannot hold the scope.

Focused checks: `test/session-library.test.ts` covers discovery, saved-branch projection, unchanged bytes, exclusion rules, cache reuse and revision invalidation. `LIVECRAFT_BROWSER_TEST=1 npm test -- test/session-library.browser.test.ts` verifies the manager-offline page, search, read-only actions and mobile back flow.
