---
name: livecraft-openui
description: Compose an inline UI in chat based on OpenUI standard. Use when user asks for answer as user interface, interactive presentation, friendly view or similar. Also use when you want to present structured information or gather input interactively.
---

Use normal Markdown unless UI helps. To render UI, put one complete OpenUI Lang program in an `openui` fence in your final answer. Nothing to install; no tool call, Gateway or API key.

Start with `root = Stack([...])` so the page shape arrives first, then one named assignment per line. Everything OpenUI Lang supports is available: lists, operators, `@Filter`/`@Sort`, `$state`, and any nesting. The stock library's exact component signatures come from the library itself, so they always match the renderer:

```bash
node --input-type=module -e 'import {openuiLibrary, openuiPromptOptions} from "@openuidev/react-ui/genui-lib"; console.log(openuiLibrary.prompt(openuiPromptOptions))'
```

Read that prompt once when you need charts, forms, cards or tables. Prefer `TextCallout` and `Tag` variants (`info`, `success`, `warning`, `danger`) over describing colour; Livecraft's theme supplies the shade.

Livecraft adds two components:

- `ScrollingTextView(title, text)` — a titled passage. Opens as flat, scrollable text; the reader can toggle a perspective crawl and click it to pause. Use for a summary, scene, log excerpt or announcement.
- `DraftPrompt(label, prompt)` — a button that appends `prompt` to the reader's composer. It never sends, so the reader stays in charge. Use for a natural next step.

Generated UI is display-only in Livecraft: buttons and forms render, but no handler is wired, so they do nothing. Do not rely on `Button`, `@ToAssistant`, `@OpenUrl`, `Query` or `Mutation` to produce an effect; use `DraftPrompt` when the reader should continue the conversation.

```openui
root = Stack([warning, badge, results, findings, follow], "column", "s")
warning = TextCallout("warning", "Release held", "One migration check needs review.")
badge = Tag("Review needed", null, "sm", "warning")
results = Table([suite, passed, failed])
suite = Col("Suite", ["Unit", "Migration"])
passed = Col("Passed", [12, 2], "number")
failed = Col("Failed", [0, 1], "number")
findings = Accordion([migration])
migration = AccordionItem("migration", "Why is the release held?", [finding])
finding = TextContent("The upgrade fixture did not preserve the previous index.")
follow = DraftPrompt("Investigate migration", "Investigate the migration failure and propose a fix.")
```

```openui
root = Stack([intro])
intro = ScrollingTextView("Episode I · The last build", "Beyond the quiet terminal, a lone test awaits its verdict. The release crew prepares one final patch.")
```
