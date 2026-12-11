---
name: livecraft-openui
description: Compose an inline UI in chat based on OpenUI standard. Use when user asks to create a form, present friendly overview, answer as user interface, interactive presentation, drill-down view or similar. Also use when you want to present structured information or gather input interactively. Also use if user mentions response as openui, response as ui, use openui, etc.
---

Use normal Markdown unless UI helps. To render UI, put one complete OpenUI Lang program in an `openui` fence in your final answer. Nothing to install; no tool call, Gateway or API key.

This is writing, not building. The program text is the whole deliverable: never create an HTML or
preview page, start a dev server, drive a browser or Playwright, screenshot, or change the renderer
(`OpenUiSummary.tsx`, its CSS or theme) to see a card. The reader's chat is the preview and you
cannot see it; check the program by reading it against the signatures below, and iterate by sending
a corrected program. "Design a UI", "show what OpenUI can do", "make it impressive" all ask for a
better program in the fence, not for app code.

Start with `root = Stack([...])` so the page shape arrives first, then one named assignment per line. Everything OpenUI Lang supports is available: lists, operators, `@Filter`/`@Sort`, `$state`, and any nesting. 

Use this command to list available component and their signatures:

```bash
node --input-type=module -e 'import {openuiLibrary, openuiPromptOptions} from "@openuidev/react-ui/genui-lib"; console.log(openuiLibrary.prompt(openuiPromptOptions))'
```

Read that prompt once when you need charts, forms, cards or tables. Prefer `TextCallout` and `Tag` variants (`info`, `success`, `warning`, `danger`) over describing colour; Livecraft's theme supplies the shade.

Livecraft adds one component, `ScrollingTextView(title, text)`: a titled passage that opens as flat, scrollable text; the reader can toggle a perspective crawl and click it to pause. Use it for a summary, scene, log excerpt or announcement.

**How buttons behave in Livecraft.** This decides whether the reader's click reaches you:

- A `Button` inside a `Form` (its `buttons` row) **sends its message as the user's next turn**, exactly as if they typed it. The reader first sees a confirmation with the exact message and can edit or send. A form can only be submitted while its reply is the newest assistant turn; after sending, its card stays locked. The message is the button label followed by one `name: value` line per field the reader set. Give the button a label that reads as a user message, e.g. `Button("Create the issue")` or `Button("Apply these settings")`. Label validation errors surface inline, so the user cannot send an incomplete form.
- A `Button` **outside** a form only stages its label in the composer for the reader to edit; it never sends. Use it for optional follow-ups.
- For a follow-up you want the reader to review first, use Livecraft's `DraftPrompt(label, prompt)` instead: it stages your full `prompt` text without sending.
- Put only real submit buttons in a form's `buttons`; a "Cancel" there would send the word Cancel as the user's message.
- A form submits once by default: after the first send its button locks and shows a `1` badge. For a form the reader may answer repeatedly (what-if choices, filters), set the last `Button` argument `allowResubmit` to `true`: `Button("Apply", null, "primary", null, "medium", true)`. The button then re-enables one second after each send and its badge counts the sends.
- A card that is no longer the newest turn stays usable: its submit button is toned down, and the confirmation dialog warns that the conversation has moved on before sending. Use this when the reader may want to ask a question first.

**Signature mistakes that silently break a form.** OpenUI drops any statement with a missing or wrongly typed argument, so a wrong call does not fail loudly; the control just renders empty or loses its rule. Check these before you send:

- Option items always take a value *and* a label, in that order: `SelectItem("pop", "Pop")`, `ChipItem("pop", "Pop")`. `RadioItem(label, description, value)` takes three strings. `SelectItem("Pop")` is invalid and leaves the dropdown empty.
- Arguments are positional. To skip an optional slot, pass `null`, never the next value in its place. `TextArea(name, placeholder, rows, rules)`: write `TextArea("topic", "", null, { required: true })`, not `TextArea("topic", "", { required: true })`, which puts the rules object where a row count belongs and silently drops the rule.
- Livecraft shows a notice on the card when statements were dropped, so the reader can see a form is incomplete.
- `Select(name, items, placeholder?, rules?, value?, size?)` takes six arguments, and `value` is a state binding, not a string. To preselect an option declare it first: `$prio = "low"` then `Select("priority", [a, b], "Choose…", null, $prio)`. A bare string there is a type error. `Input`, `TextArea`, `RadioGroup` and `Chips` take defaults through their own `defaultValue`/`value` arguments; check the generated prompt before assuming a slot.

Forms are the primary way to collect input: `Form(name, buttons, fields)` with `FormControl(label, input, hint?)` wrapping any of `Input`, `TextArea`, `Select`/`SelectItem`, `CheckBoxGroup`/`CheckBoxItem`, `RadioGroup`/`RadioItem(label, description, value)`, `Chips`/`ChipItem`, `Slider` or `DatePicker`. Always wrap input groups in a `Form`; a loose `RadioGroup` or `Select` keeps its value locally and a later submit will not include it.

## Questions

For plain questions use Livecraft's `Questions([...], title?, submitLabel?)`: a self-contained form with its own submit button. Each `Question(name, question, options, multiSelect?, allowText?)` is required; options are strings, or `QuestionOption(value, label, description?, recommended?)` when one needs a description or is recommended (it is then preselected). `allowText` adds an "Other" free-text answer. Inline short sets; give long ones one statement per question.

```openui
root = Questions([
  Question("scope", "Which areas should the refactor touch?", [
    QuestionOption("conversation", "Conversation", "Tool cards and OpenUI", true),
    QuestionOption("extension", "Extension", "Schema and validation")
  ], true),
  Question("checks", "How much should I verify?", ["Focused", "Full"], false, true)
], "Refactor setup", "Start refactor")
```

**Need the answer before you can continue?** Pass the same program as `ui` to the `ask_user_question` tool instead of a fence: it renders inside the tool call and waits, and its result is the submitted message. A fence ends your turn and the submit arrives as the user's next message.

## Drilldown

The library cannot swap content on click: no component renders a different child based on state. Use one of two patterns.

**In-card detail** works for a fixed set of known detail. Use `Accordion`/`AccordionItem` to reveal it, `Tabs`/`TabItem` for alternate views, and `Modal` for a focused panel opened from a button. A `Modal` opens through a state binding: declare `$open = false`, pass `$open` as its second argument, and toggle it with `@Set`. Both the modal's own close control and `@Set($open, false)` dismiss it.

```openui
$detailOpen = false
root = Stack([summary, findings, openBtn, modal], "column", "m")
summary = TextContent("Three regions report errors. Expand a finding or open the incident summary.", "small")
findings = Accordion([f1, f2])
f1 = AccordionItem("eu", "eu-west-1: 14 failed", [f1Text])
f1Text = TextContent("Rate limiting on the auth service; 14 of 220 requests failed.")
f2 = AccordionItem("us", "us-east-1: 2 failed", [f2Text])
f2Text = TextContent("Two timeouts on the migration job; both retried successfully.")
openBtn = Button("Show incident summary", @Set($detailOpen, true))
modal = Modal("Incident summary", $detailOpen, [modalBody, closeBtn])
modalBody = TextContent("Deploys are paused for eu-west-1 until the auth service recovers.")
closeBtn = Button("Close", @Set($detailOpen, false), "secondary")
```

**Conversational drilldown** is how to go deeper than the card knows. Render the summary level, and give each row a `DraftPrompt` that asks for the next level; the reader sends it and you answer with the next card. A card cannot fetch data, so this is also the pattern for anything live or large.

```openui
root = Stack([intro, rows, drill], "column", "m")
intro = TextContent("Error rate by region. Pick a region to drill into its services.", "small")
rows = OverviewCardBlock([r1, r2], "grid", true)
r1 = OverviewCardItem("r1", IconText(Icon("globe"), "danger", "m", "eu-west-1", null, null, "horizontal"), MetricIndicatorInline("14 errors", "auth service", { direction: "up", value: 9 }))
r2 = OverviewCardItem("r2", IconText(Icon("globe"), "success", "m", "ap-south-1", null, null, "horizontal"), MetricIndicatorInline("0 errors"))
drill = DraftPrompt("Drill into eu-west-1", "Drill into eu-west-1: break the 14 errors down by service and endpoint.")
```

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

```openui
root = Stack([ask, form], "column", "m")
ask = TextContent("Which scope should I refactor first?", "small")
form = Form("scope", submit, [titleField, prioField, labelField])
titleField = FormControl("Module", titleInput, "Path under src/")
titleInput = Input("module", "src/features/conversation", "text", { required: true })
prioField = FormControl("Priority", prioSelect)
prioSelect = Select("priority", [p1, p2], "Choose…", null, null, "medium")
p1 = SelectItem("low", "Low")
p2 = SelectItem("high", "High")
labelField = FormControl("Also update tests", testCheck)
testCheck = CheckBoxGroup("tests", [testItem], null, null)
testItem = CheckBoxItem("Update tests", "Refactor the matching test files too", "tests", true)
submit = Buttons([Button("Refactor this module", null, "primary")])
```
