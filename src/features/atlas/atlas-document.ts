import { isObject } from '../../../shared/is-object.ts'

/**
 * The Atlas tab renders the upstream viewer (`pi-extensions/atlas/skills/atlas/viewer.html`, unchanged) in an
 * iframe with an opaque origin, so the page can never read Livecraft's own page, storage, or API. A small runtime,
 * placed before the viewer's scripts, supplies what the viewer expects from upstream's Claude artifact host and
 * what an opaque origin lacks, by asking the tab over `postMessage`:
 *
 * - `localStorage`: in-memory storage seeded from the tab; writes go to the tab, which persists them per workspace.
 * - `fetch("diffs.json" | "source.json")`: the tab reads the file through the backend.
 * - `window.claude.use("sample")`: the tab runs the question as an isolated prompt. Answers arrive whole.
 */

export const atlasBridgeProtocol = 'livecraft.atlas'
export const atlasBridgeVersion = 1

/** The model in-page questions use; upstream asks the artifact's "default" tier. */
export const atlasAskModel = { provider: 'anthropic', modelId: 'claude-sonnet-5-5' } as const

/** Sandbox tokens: scripts, plus `vscode://` links from the diff card. No same-origin, forms, or top navigation. */
export const atlasFrameSandbox =
  'allow-scripts allow-popups allow-top-navigation-to-custom-protocols'

/**
 * The viewer loads ELK and its fonts from upstream's CDN; nothing else may load, and `connect-src` stays closed
 * because data arrives over the bridge.
 */
const atlasFramePolicy = [
  'default-src \'none\'',
  'script-src \'unsafe-inline\' https://cdn.jsdelivr.net',
  'style-src \'unsafe-inline\' https://fonts.googleapis.com',
  'font-src https://fonts.gstatic.com data:',
  'img-src data: blob:',
  'connect-src \'none\'',
  'form-action \'none\'',
  'base-uri \'none\'',
]
  .join('; ')

export type SampleMessage = { role: 'user' | 'assistant'; content: string }

export type AtlasFrameMessage =
  | { type: 'storage'; key: string; value: string | null }
  | { type: 'file'; id: number; name: 'diffs.json' | 'source.json' }
  | { type: 'sample'; id: number; messages: SampleMessage[] }

export type AtlasHostReply =
  | {
    protocol: typeof atlasBridgeProtocol
    version: typeof atlasBridgeVersion
    type: 'reply'
    id: number
    ok: true
    text: string
  }
  | {
    protocol: typeof atlasBridgeProtocol
    version: typeof atlasBridgeVersion
    type: 'reply'
    id: number
    ok: false
    error: string
    /** `not_granted` and `rate_limited` are the codes the viewer explains to the reader. */
    code?: 'not_granted' | 'rate_limited'
  }

const maxStorageKeyLength = 200
const maxStorageValueLength = 512 * 1024
const maxSampleCharacters = 400_000

/**
 * The viewer sends a single prompt string, or alternating user/assistant turns ending with the new question.
 */
function parseSampleMessages(value: unknown): SampleMessage[] | undefined {
  if (typeof value === 'string') return value ? [{ role: 'user', content: value }] : undefined
  if (!Array.isArray(value) || value.length === 0 || value.length % 2 === 0) return undefined
  const messages: SampleMessage[] = []
  let size = 0
  for (const [index, item] of value.entries()) {
    if (!isObject(item)) return undefined
    const role = index % 2 === 0 ? 'user' : 'assistant'
    if (item.role !== role || typeof item.content !== 'string') return undefined
    size += item.content.length
    messages.push({ role, content: item.content })
  }
  return size <= maxSampleCharacters ? messages : undefined
}

/** Accepts only well-formed, bounded requests of the current protocol version. */
export function parseAtlasFrameMessage(value: unknown): AtlasFrameMessage | undefined {
  if (
    !isObject(value) || value.protocol !== atlasBridgeProtocol
    || value.version !== atlasBridgeVersion
  )
    return undefined
  if (value.type === 'storage') {
    if (typeof value.key !== 'string' || !value.key || value.key.length > maxStorageKeyLength)
      return undefined
    if (
      value.value !== null
      && (typeof value.value !== 'string' || value.value.length > maxStorageValueLength)
    )
      return undefined
    return { type: 'storage', key: value.key, value: value.value }
  }
  if (typeof value.id !== 'number' || !Number.isSafeInteger(value.id)) return undefined
  if (value.type === 'file' && (value.name === 'diffs.json' || value.name === 'source.json'))
    return { type: 'file', id: value.id, name: value.name }
  if (value.type === 'sample') {
    const messages = parseSampleMessages(value.messages)
    return messages ? { type: 'sample', id: value.id, messages } : undefined
  }
  return undefined
}

/**
 * An isolated prompt takes one message, so a follow-up quotes the earlier turns with the viewer's own labels: its
 * first message already ends with `QUESTION\n<question>`, and each later pair continues that transcript.
 */
export function atlasSamplePrompt(messages: readonly SampleMessage[]): string {
  const [first, ...rest] = messages
  if (!first) return ''
  const parts = [first.content]
  for (const message of rest) {
    parts.push(
      message.role === 'assistant' ? `ANSWER\n${message.content}` : `QUESTION\n${message.content}`,
    )
  }
  return parts.join('\n\n')
}

export function atlasReply(id: number, text: string): AtlasHostReply {
  return {
    protocol: atlasBridgeProtocol,
    version: atlasBridgeVersion,
    type: 'reply',
    id,
    ok: true,
    text,
  }
}

export function atlasFailure(
  id: number,
  error: string,
  code?: 'not_granted' | 'rate_limited',
): AtlasHostReply {
  return {
    protocol: atlasBridgeProtocol,
    version: atlasBridgeVersion,
    type: 'reply',
    id,
    ok: false,
    error,
    ...(code ? { code } : {}),
  }
}

/** Runs inside the frame before the viewer; `seed` is `{ storage, hostOrigin }`. */
const frameRuntime = `(() => {
  const seed = window.__livecraftAtlas;
  delete window.__livecraftAtlas;
  const protocol = ${JSON.stringify(atlasBridgeProtocol)}, version = ${atlasBridgeVersion};
  const host = window.parent;
  const post = (message) => host.postMessage({ protocol, version, ...message }, seed.hostOrigin);
  const values = new Map(Object.entries(seed.storage));
  const write = (key, value) => post({ type: "storage", key, value });
  const storage = {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { key = String(key); return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { key = String(key); value = String(value); values.set(key, value); write(key, value); },
    removeItem(key) { key = String(key); if (values.delete(key)) write(key, null); },
    clear() { for (const key of values.keys()) write(key, null); values.clear(); },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, get: () => storage });

  let nextId = 0;
  const pending = new Map();
  addEventListener("message", (event) => {
    const reply = event.data;
    if (event.source !== host || !reply || reply.protocol !== protocol || reply.type !== "reply") return;
    const request = pending.get(reply.id);
    if (!request) return;
    pending.delete(reply.id);
    if (reply.ok) request.resolve(reply.text);
    else request.reject(Object.assign(new Error(reply.error), reply.code ? { code: reply.code } : {}));
  });
  const request = (message, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    signal?.addEventListener("abort", () => {
      if (pending.delete(id)) reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
    post({ ...message, id });
  });

  const bridged = new Set(["diffs.json", "source.json"]);
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const name = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    if (!bridged.has(name)) return nativeFetch(input, init);
    return request({ type: "file", name }, init?.signal)
      .then((text) => new Response(text, { headers: { "content-type": "application/json" } }));
  };

  const sample = (messages, options = {}) => request({ type: "sample", messages }, options.signal)
    .then((text) => { options.onText?.({ text }); return { text }; });
  window.claude = {
    use: async (capability) => {
      if (capability === "sample") return sample;
      throw Object.assign(new Error("Not available here."), { code: "not_granted" });
    },
  };
})();`

/** JSON inside an inline script: no `</script>`, comment openers, or line separators can end it early. */
function inlineJson(value: unknown): string {
  return JSON
    .stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * The frame document: the policy and runtime first in `<head>`, then the upstream page as built.
 * `hostOrigin` is Livecraft's own origin, the only target the frame posts to.
 */
export function buildAtlasDocument(
  html: string,
  storage: Readonly<Record<string, string>>,
  hostOrigin: string,
): string {
  const prelude = `<meta http-equiv="Content-Security-Policy" content="${atlasFramePolicy}">`
    + `<script>window.__livecraftAtlas=${
      inlineJson({ storage, hostOrigin })
    };${frameRuntime}</script>`
  const head = /<head(\s[^>]*)?>/i.exec(html)
  return head
    ? html.slice(0, head.index + head[0].length) + prelude + html.slice(head.index + head[0].length)
    : `<!doctype html><head>${prelude}</head>${html}`
}
