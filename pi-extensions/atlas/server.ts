import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Serves published atlas pages on 127.0.0.1 and answers their in-page questions.
 *
 * Upstream Atlas publishes the page as a Claude artifact whose `window.claude.use("sample")` capability sends
 * each question to Claude. Here the page is served from `<repo>/.atlas/` with a small script that provides the
 * same `window.claude.use("sample")` contract, backed by one fresh, tool-free `pi --mode json` process per
 * question. The viewer itself stays the upstream file, unchanged.
 *
 * Every published folder gets an unguessable path token: the page includes the repository's source
 * (`source.json`), and `/sample` spends model tokens, so other local pages must not reach either.
 */

/** Model for in-page questions; upstream asks the artifact's "default" tier. */
export const defaultAskModel = process.env.PI_ATLAS_ASK_MODEL ?? 'anthropic/claude-sonnet-5-5'
const piExecutable = process.env.PI_ATLAS_PI_BIN ?? 'pi'

/** Files a published folder exposes; everything else in `.atlas/` (model.json, index.json) stays private. */
const servedFiles: Record<string, string> = {
  'atlas.html': 'text/html; charset=utf-8',
  'diffs.json': 'application/json',
  'source.json': 'application/json',
}
const maxQuestionBytes = 2 * 1024 * 1024
const maxConcurrentQuestions = 2
const questionTimeoutMs = 3 * 60 * 1000

export type SampleMessage = { role: 'user' | 'assistant'; content: string }

/**
 * Replaces the artifact runtime's `window.claude` for the viewer. `sample(messages, { signal, onText })` streams
 * the cumulative answer to `onText` and resolves `{ text }`; errors carry the artifact codes the viewer
 * recognises (`rate_limited`, `not_granted`), and aborts surface as the fetch's `AbortError`.
 */
const pageRuntime = `(() => {
  const endpoint = location.pathname.replace(/[^/]*$/, "") + "sample";
  const fail = (message, code) => Object.assign(new Error(message), code ? { code } : {});
  const sample = async (messages, options = {}) => {
    const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages }), signal: options.signal });
    if (response.status === 429) throw fail("Too many questions at once.", "rate_limited");
    if (!response.ok || !response.body) throw fail("The question failed (" + response.status + ").");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "", text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      for (let end; (end = buffer.indexOf("\\n")) >= 0; ) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.error) throw fail(event.error);
        if (event.delta) { text += event.delta; options.onText?.({ text }); }
      }
    }
    return { text };
  };
  window.claude = { use: async (capability) => { if (capability === "sample") return sample; throw fail("Not available here.", "not_granted"); } };
})();`

/** Inserts the page runtime before the viewer's own scripts, which request the capability on load. */
export function injectPageRuntime(html: string): string {
  const tag = `<script>${pageRuntime}</script>`
  const head = html.indexOf('<head>')
  return head < 0 ? tag + html : html.slice(0, head + 6) + tag + html.slice(head + 6)
}

/**
 * Accepts the viewer's two shapes: a single prompt string, or alternating user/assistant turns that end with
 * the new user question. Returns undefined for anything else.
 */
export function parseSampleMessages(value: unknown): SampleMessage[] | undefined {
  if (typeof value === 'string') return value ? [{ role: 'user', content: value }] : undefined
  if (!Array.isArray(value) || value.length === 0 || value.length % 2 === 0) return undefined
  const messages: SampleMessage[] = []
  for (const [index, item] of value.entries()) {
    const expected = index % 2 === 0 ? 'user' : 'assistant'
    if (typeof item !== 'object' || item === null) return undefined
    const { role, content } = item as { role?: unknown; content?: unknown }
    if (role !== expected || typeof content !== 'string') return undefined
    messages.push({ role: expected, content })
  }
  return messages
}

/**
 * Session file that replays earlier turns of an in-page conversation, so a follow-up question reaches the
 * model as the same multi-turn conversation the viewer sent. Follows Pi's documented session format (v3).
 */
export function sessionReplay(history: SampleMessage[], cwd: string, model: string): string {
  const [provider = '', ...rest] = model.split('/')
  const modelId = rest.join('/') || provider
  const now = Date.now()
  const lines: object[] = [{
    type: 'session',
    version: 3,
    id: randomUUID(),
    timestamp: new Date(now).toISOString(),
    cwd,
  }]
  let parentId: string | null = null
  for (const message of history) {
    const id = randomBytes(4).toString('hex')
    const body = message.role === 'user'
      ? { role: 'user', content: message.content, timestamp: now }
      : {
        role: 'assistant',
        content: [{ type: 'text', text: message.content }],
        api: 'anthropic-messages',
        provider,
        model: modelId,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: now,
      }
    lines.push({
      type: 'message',
      id,
      parentId,
      timestamp: new Date(now).toISOString(),
      message: body,
    })
    parentId = id
  }
  return lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
}

/** Arguments for one question: no tools, extensions, skills, context files, or system prompt of Pi's own. */
export function sampleArguments(
  prompt: string,
  model: string,
  sessionPath: string | undefined,
): string[] {
  return [
    '--mode',
    'json',
    '--print',
    ...(sessionPath ? ['--session', sessionPath] : ['--no-session']),
    '--no-tools',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--no-themes',
    '--no-context-files',
    '--thinking',
    'off',
    '--system-prompt',
    '',
    '--model',
    model,
    '--',
    prompt,
  ]
}

/** Runs one question in a fresh Pi process and streams text deltas until it exits. */
async function runSample(
  messages: SampleMessage[],
  cwd: string,
  signal: AbortSignal,
  onDelta: (delta: string) => void,
): Promise<void> {
  const history = messages.slice(0, -1)
  const prompt = messages[messages.length - 1]!.content
  const scratch = history.length ? await mkdtemp(join(tmpdir(), 'pi-atlas-')) : undefined
  try {
    const sessionPath = scratch ? join(scratch, 'conversation.jsonl') : undefined
    if (sessionPath) await writeFile(sessionPath, sessionReplay(history, cwd, defaultAskModel))
    await new Promise<void>((resolve, reject) => {
      const child = spawn(piExecutable, sampleArguments(prompt, defaultAskModel, sessionPath), {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PI_SKIP_VERSION_CHECK: '1' },
      })
      let pending = ''
      let stderr = ''
      let failure: string | undefined
      const stop = (): void => {
        child.kill('SIGTERM')
      }
      const timer = setTimeout(() => {
        failure = 'The question took too long.'
        stop()
      }, questionTimeoutMs)
      signal.addEventListener('abort', stop, { once: true })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-2000)
      })
      child.stdout.on('data', (chunk: Buffer) => {
        pending += chunk.toString()
        for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
          const line = pending.slice(0, end)
          pending = pending.slice(end + 1)
          let event: {
            type?: string
            assistantMessageEvent?: { type?: string; delta?: string }
            message?: { role?: string; stopReason?: string; errorMessage?: string }
          }
          try {
            event = JSON.parse(line)
          } catch {
            continue
          }
          if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta')
            onDelta(event.assistantMessageEvent.delta ?? '')
          else if (
            event.type === 'message_end' && event.message?.role === 'assistant'
            && event.message.stopReason === 'error'
          )
            failure = event.message.errorMessage ?? 'The model returned an error.'
        }
      })
      child.on('error', (error) => {
        failure = error.message
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        if (signal.aborted) resolve()
        else if (failure) reject(new Error(failure))
        else if (code !== 0)
          reject(new Error(stderr.trim().split('\n').pop() || `pi exited with ${code}`))
        else resolve()
      })
    })
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true })
  }
}

async function readBody(request: IncomingMessage): Promise<string | undefined> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > maxQuestionBytes) return undefined
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

type Published = { folder: string; repo: string }

/** One local server per Pi process, started on first publish. */
export class AtlasServer {
  private server: Server | undefined
  private port = 0
  private readonly byToken = new Map<string, Published>()
  private readonly tokenByFolder = new Map<string, string>()
  private questions = 0

  /** Publishes `<repo>/.atlas/` and returns the page URL; republishing a folder keeps its URL. */
  async publish(repo: string, folder: string): Promise<string> {
    let token = this.tokenByFolder.get(folder)
    if (!token) {
      token = randomBytes(18).toString('base64url')
      this.tokenByFolder.set(folder, token)
      this.byToken.set(token, { folder, repo })
    }
    await this.listen()
    return `http://127.0.0.1:${this.port}/${token}/atlas.html`
  }

  close(): void {
    this.server?.close()
    this.server = undefined
  }

  private async listen(): Promise<void> {
    if (this.server) return
    const server = createServer((request, response) => {
      this.handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500)
        response.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    server.unref()
    this.server = server
    this.port = (server.address() as AddressInfo).port
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const [, token = '', name = ''] = (request.url ?? '').split('?')[0]!.split('/')
    const published = this.byToken.get(token)
    if (!published) return void response.writeHead(404).end()

    if (name === 'sample' && request.method === 'POST')
      return this.answer(request, response, published)
    const file = name === '' ? 'atlas.html' : name
    const type = servedFiles[file]
    if (!type || request.method !== 'GET') return void response.writeHead(404).end()
    let content: string
    try {
      content = await readFile(join(published.folder, file), 'utf8')
    } catch {
      return void response.writeHead(404).end()
    }
    if (file === 'atlas.html') content = injectPageRuntime(content)
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(content)
  }

  private async answer(
    request: IncomingMessage,
    response: ServerResponse,
    published: Published,
  ): Promise<void> {
    if (!(request.headers['content-type'] ?? '').startsWith('application/json'))
      return void response.writeHead(415).end()
    if (this.questions >= maxConcurrentQuestions) return void response.writeHead(429).end()
    const body = await readBody(request)
    let messages: SampleMessage[] | undefined
    try {
      messages = body === undefined
        ? undefined
        : parseSampleMessages((JSON.parse(body) as { messages?: unknown }).messages)
    } catch {
      messages = undefined
    }
    if (!messages) return void response.writeHead(400).end()

    const aborted = new AbortController()
    response.on('close', () => aborted.abort())
    response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' })
    this.questions++
    try {
      await runSample(
        messages,
        published.repo,
        aborted.signal,
        (delta) => response.write(JSON.stringify({ delta }) + '\n'),
      )
    } catch (error) {
      response.write(
        JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) + '\n',
      )
    } finally {
      this.questions--
      response.end()
    }
  }
}
