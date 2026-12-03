# Session Library

`SessionLibraryPage.tsx` owns the `/sessions` page and never mounts the project or live Pi controllers. It presents a compact folder navigator, a dense session list, and one read-only transcript. The folder navigator persists a Tree/Flat preference; Tree view compresses common path prefixes and aggregates session counts. Selection and filters remain page state; v1 has no session or message deep links.

The reader reuses `conversation/Conversation` with its `readOnly` capability. That capability forbids live callbacks, a working directory, and the action controls that could fork, delete, retry, retract, open a host file, open a subagent, or request current Pi settings. Copy and ordinary conversation disclosures remain available. The normal bounded tail history and scroll behavior are unchanged.

Titles filter immediately in the browser. Conversation search is explicit: submit the literal query with Enter or Search, then results are newest-first with one matching excerpt per session. Query terms are highlighted in titles and excerpts. Rows show the session's start and end timestamps as well as the current folder. A compact `/`, arrow-key, Enter and Escape keybar mirrors the web navigation.

All HTTP calls go through `src/api.ts`. The backend worker is the source of folder and transcript data; this feature does not inspect registered projects or Pi processes. Search results are literal, newest first and may report partial coverage when the worker's bounded cache cannot hold the scope.

Focused checks: `test/session-library.test.ts` covers discovery, saved-branch projection, unchanged bytes, exclusion rules, cache reuse and revision invalidation. `LIVECRAFT_BROWSER_TEST=1 npm test -- test/session-library.browser.test.ts` verifies the manager-offline page, search, read-only actions and mobile back flow.
