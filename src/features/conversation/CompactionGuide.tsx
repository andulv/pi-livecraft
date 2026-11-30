import type { ReactNode } from 'react'
import { formatCompactionTokens } from './compaction.ts'

interface CompactionGuideProps {
  /** Session facts that decide which branch applies to the next compaction. */
  hasPreviousSummary: boolean
  keepRecentTokens?: number
  maxTokens?: number
  modelLabel?: string
  threshold?: number
  thinkingLevel: string
}

/**
 * Pi's compaction procedure as plain steps. Verified against Pi 1.6.1 (see
 * docs/PI-COMPACTION.md); branches that apply to this session's next compaction are marked.
 */
export function CompactionGuide({
  hasPreviousSummary,
  keepRecentTokens,
  maxTokens,
  modelLabel,
  threshold,
  thinkingLevel,
}: CompactionGuideProps) {
  const keep = keepRecentTokens === undefined
    ? '“keep recent”'
    : `~${formatCompactionTokens(keepRecentTokens)}`
  return (
    <section className='compaction-section compaction-guide' aria-label='How compaction works'>
      <p className='compaction-settings-note'>
        Pi’s procedure (verified for Pi 1.6.1). <Now>Now</Now>{' '}
        marks what applies to this session’s next compaction. Only step 5 calls a model; everything
        else is fixed logic.
      </p>
      <ol>
        <Step title='Start'>
          <li>
            <strong>Manual</strong> (<code>/compact</code>{' '}
            or this dialog): stops the running response first.
          </li>
          <li>
            <strong>Automatic</strong>: when context exceeds window minus reserve
            {threshold === undefined ? '' : ` (${threshold.toLocaleString()} tokens)`}, checked
            after tool results and before a new prompt.
          </li>
          <li>
            <strong>Overflow</strong>: the provider rejected the request or the window filled. Pi
            drops that failed reply from the context, compacts, then retries the prompt.
          </li>
          <li>Extensions may cancel or replace the summary; otherwise Pi continues below.</li>
        </Step>
        <Step title='Choose what to keep and what to summarize'>
          <li>
            Walk back from the newest message and keep {keep}{' '}
            tokens verbatim (estimated; an image counts as ~1,200).
          </li>
          <li>
            Cut at a user, assistant, bash, or extension message, never between a tool call and its
            result.
          </li>
          <li>
            If one turn alone is larger than that, cut inside it (<em>split turn</em>): the turn’s
            beginning is summarized separately.
          </li>
          <li>
            Summarize everything from the previous compaction’s kept point (or the session start) up
            to the cut, so messages kept verbatim last time are summarized now.
          </li>
          <li>Collect read and modified files from tool calls, plus the previous lists.</li>
        </Step>
        <Step title='Choose the instructions'>
          <li>
            No previous summary →{' '}
            <strong>First summary</strong>: write a structured summary from
            scratch.{!hasPreviousSummary && <Now>Now</Now>}
          </li>
          <li>
            Previous summary →{' '}
            <strong>Update summary</strong>: merge the new messages into it and rewrite it in
            full.{hasPreviousSummary && <Now>Now</Now>}
          </li>
          <li>
            Split turn → also <strong>Split-turn prefix</strong> instructions for a second request.
          </li>
          <li>Focus text is appended as “Additional focus: …”.</li>
        </Step>
        <Step title='Turn messages into text'>
          <li>
            Each message becomes a line: <code>[User]:</code>, <code>[Assistant]:</code>,{' '}
            <code>[Assistant tool calls]: name(args)</code>, <code>[Tool result]:</code>.
          </li>
          <li>
            Tool results keep their first 2,000 characters, then{' '}
            <code>[... N more characters truncated]</code>.
          </li>
          <li>Reasoning (thinking) is dropped.</li>
          <li>
            Images are dropped without a placeholder; an image-only message leaves no line at all.
          </li>
          <li>Tool call arguments are kept in full.</li>
          <li>The agent’s system prompt and tool definitions are not included.</li>
        </Step>
        <Step title='Send the request'>
          <li>
            To the session’s model{modelLabel ? ` (${modelLabel})` : ''} at reasoning level{' '}
            {thinkingLevel}{' '}
            (the session level unless chosen otherwise), without tools or prompt caching.
          </li>
          <li>System: Pi’s summarizer system prompt.</li>
          <li>
            One user message: <code>&lt;conversation&gt;</code> text,{' '}
            <code>&lt;previous-summary&gt;</code> when updating, the instructions, and the focus.
          </li>
          <li>
            Output is capped at the model’s limit
            {maxTokens === undefined ? '' : ` (${maxTokens.toLocaleString()} tokens)`}, and
            reasoning counts against it. Transient provider errors are retried.
          </li>
          <li>A split turn sends the prefix as a second request.</li>
        </Step>
        <Step title='Handle the response'>
          <li>
            Hitting the output cap fails the compaction: no partial summary is saved and the context
            is unchanged.
          </li>
          <li>
            A split-turn summary is appended under <strong>Turn Context (split turn)</strong>.
          </li>
          <li>
            Pi appends <code>&lt;read-files&gt;</code> and <code>&lt;modified-files&gt;</code>{' '}
            lists itself.
          </li>
          <li>
            Pi saves a compaction entry: summary, kept point, tokens before, usage, and file lists.
          </li>
        </Step>
        <Step title='Next turn’s context'>
          <li>System prompt and tool definitions.</li>
          <li>
            The summary, sent as a user message: “The conversation history before this point was
            compacted into the following summary: <code>&lt;summary&gt;…</code>”.
          </li>
          <li>Kept messages, verbatim, from the kept point onward, images included.</li>
          <li>
            Older messages stay in the session file, and Livecraft still shows them, but the model
            no longer sees them.
          </li>
        </Step>
      </ol>
    </section>
  )
}

function Step({ children, title }: { children: ReactNode; title: string }) {
  return (
    <li>
      <h4>{title}</h4>
      <ul>{children}</ul>
    </li>
  )
}

function Now({ children }: { children: ReactNode }) {
  return <span className='compaction-guide-now'>{children}</span>
}
