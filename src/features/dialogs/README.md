# Extension dialogs

This feature presents UI requests emitted by Pi extensions and sends their responses back to the
owning session. `App.tsx` owns the cross-session queue and decides which request is visible;
`Dialogs.tsx` owns rendering and response state for the selected request.

## Protocol boundary

- `App.tsx` receives `extension_ui_request` events and retains pending requests by session.
- `dialog-protocol.ts` recognizes supported request shapes and identifies blocking dialogs.
- `Dialogs.tsx` responds through `sendPiCommand(..., { type: 'extension_ui_response', ... })`.
- Generic Pi extension requests keep their public RPC fields.

## Questionnaires are not dialogs

`pi-extensions/ask-user-question.ts` sends its questions as an `editor` request whose prefill is the
versioned payload parsed by `shared/ask-user-question.ts`: the tool call id and an OpenUI program the
extension already checked with `shared/ask-user-question-program.ts`. `askUserQuestionRequest` in
`dialog-protocol.ts` recognizes it; `pendingDialogForSession` and `App.tsx` skip it, so it never opens
a dialog. `App.tsx` passes the selected session's waiting questions through
`PendingQuestionsContext`, and the conversation renders each inside its tool call
([conversation contract](/src/features/conversation/README.md#inline-openui-experiment)). The answer
is a JSON `AskUserQuestionAnswer`: the submitted message and form state, or a cancellation, each with
the optional comment Livecraft adds.

Unknown or malformed payloads must not be treated as questionnaires. Keep validation in the shared
modules so the extension and frontend agree on the same versioned contract. Main coverage:
`test/ask-user-question.test.ts`.

## Build on the dialog system

Use Pi's existing generic `select`, `confirm`, `input`, and `editor` requests when they fit; `dialog-protocol.ts` already recognizes them and `Dialogs.tsx` renders them. A new specialized presentation is justified only when its payload or interaction cannot use those public fields.

For a specialized request, define and validate a versioned payload in `shared/`, recognize it in `dialog-protocol.ts`, compose its UI in `Dialogs.tsx`, and return the result through the existing `extension_ui_response` command. The producing extension and frontend must share the parser, and parser coverage must include malformed and unsupported versions. Keep queue ownership in `App.tsx` and browser-specific behavior out of `pi-extensions/`.
