---
name: livecraft-openui
description: Compose an optional inline OpenUI release review, status report, interactive comparison, follow-up draft or scrolling text view in a Livecraft assistant reply.
---

Use normal Markdown unless UI helps. To render UI, put one complete program in an `openui` fence in your final answer. No file, tool call, Gateway or install needed. Use original text for demos.

Read [catalog.json](catalog.json) for the exact supported components, positional arguments and allowed children. This is also the frontend validator's catalog. `?` means trailing optional; `refs:` means a non-empty array of named children; `a|b` means a quoted choice; `plain` means non-empty plain text without links, embedded media or math, and `plain?` allows it to be empty; `cells` means an array of strings or numbers. Use `null` for the unused icon in a coloured Tag. Use short, descriptive labels, never colour alone.

Write `root = Stack([...])` first, then one named assignment per line. Use each child once. Use quoted literals without backslash escapes; no nested calls, URLs in rich text, expressions, arbitrary CSS, or actions. Max 4096 characters, 32 non-root statements. Tables: at most 8 equally long columns, 32 rows. Tabs/Accordion items need unique values within their group. Put draft buttons, badges and scrolling text directly under Stack. A draft button appends editable text on click; it never sends. `ScrollingTextView` opens as a normal scrollable text box; the reader can switch it to a perspective crawl that scrolls on its own (click the crawl to pause or resume). Use it for any titled passage worth reading on its own, such as a summary, a scene, a log excerpt or an announcement.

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
