# Diagram rendering

Renders workspace `.reladraw` files to standalone SVG for the file viewer's diagram preview. `render.ts` owns the `reladraw` CLI spawn; `server/backend.ts` owns the route `GET /api/files/diagram` (`cwd`, `path`) and maps `WorkspaceFileError` and `DiagramRenderError` statuses to HTTP.

- The path must resolve inside the working directory and end in `.reladraw`; anything else is refused with 415.
- One `reladraw <file> -o -` process per render, measured as `diagram:reladraw` at this chokepoint, capped at 10 s and a 2 MiB SVG. The CLI's diagnostic (it names the offending statement and line) becomes the error message with status 422; a missing CLI is 503 with the install command.
- The SVG is cached per resolved path, keyed by size and mtime (32 files, least-recently-viewed evicted first), and concurrent requests for one path share a single spawn. A changed file re-renders on the next request.
- The CLI runs with the diagram's directory as its working directory so quoted icon paths resolve against the file that names them; it may read those `.svg` files, which is the same workspace trust the requesting agent already has. The output is script-free SVG text that only ever renders inside the viewer's sandboxed frame — it never travels on `GET /api/files/raw`.

`test/diagram-render.test.ts` covers the spawn-once budget (cached and concurrent), re-render on change, and error mapping; its real-CLI render check is skipped when `reladraw` is not installed.
