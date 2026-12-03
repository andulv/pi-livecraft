import { createDecipheriv, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, platform, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'

/** ZCode's per-user credential store; its reset service needs the sign-in JWT and Coding Plan token. */
export const zcodeCredentialsFile = join(homedir(), '.zcode', 'v2', 'credentials.json')

const legacyPrefix = 'enc:v1:'
const systemPrefix = 'enc:v2:'
/** ZCode labels its OS keyring item with this service and the SHA-256 of the resolved store path. */
const keyringService = 'ZCode Credential Encryption'
const legacyFallbackSecret =
  `zcode-credential-fallback:${platform()}:${homedir()}:${userInfo().username}`

/** Reads the key ZCode keeps for a credential store in the OS keyring; `null` when it holds none. */
export interface ZcodeKeyStore {
  read(): Promise<string | null>
}

export interface ZcodeCredential {
  /** The headers ZCode sends to its reset service: the sign-in JWT and the Coding Plan token. */
  headers: Record<string, string>
}

type KeySource = 'os' | 'env'

/**
 * Reads the two tokens ZCode's reset service needs, decrypting records the way ZCode does:
 * `enc:v1:` with `ZCODE_CREDENTIAL_SECRET` or its deterministic per-machine fallback key, and
 * `enc:v2:` with a random key held in the OS keyring (`os`) or derived from a managed secret
 * (`env`). Returns `undefined` when ZCode is not signed in on this machine and throws a
 * displayable message when a signed-in store cannot be read, so callers can tell the two apart.
 * Tokens are never logged.
 */
export async function readZcodeCredential(
  credentialsFile: string = zcodeCredentialsFile,
  keyStore: ZcodeKeyStore = systemKeyStore(credentialsFile),
  env: NodeJS.ProcessEnv = process.env,
): Promise<ZcodeCredential | undefined> {
  let stored: unknown
  try {
    stored = JSON.parse(await readFile(credentialsFile, 'utf-8'))
  } catch {
    return undefined
  }
  const jwt = stringField(stored, 'zcodejwttoken')
  const oauth = stringField(stored, 'oauth:zai:access_token')
  if (!jwt || !oauth) return undefined
  const secrets = new ZcodeSecrets(credentialsFile, keyStore, env)
  return {
    headers: {
      Authorization: `Bearer ${await decryptZcodeValue(jwt, secrets)}`,
      'X-Bigmodel-Authorization': await decryptZcodeValue(oauth, secrets),
      'Bigmodel-Target-Type': 'PERSONAL',
    },
  }
}

/** Reads the key through the same Secret Service item ZCode creates, so both agree on one key. */
export function systemKeyStore(credentialsFile: string): ZcodeKeyStore {
  return {
    async read() {
      // Node's own loader, not the extension loader's evaluator, so the native addon resolves.
      const require = createRequire(import.meta.url)
      const { AsyncEntry } = require('@napi-rs/keyring') as typeof import('@napi-rs/keyring')
      const account = createHash('sha256').update(resolve(credentialsFile)).digest('hex')
      return new AsyncEntry(keyringService, account, { linux: { store: 'secret-service' } })
        .getPassword()
    },
  }
}

/** Resolves each key source once per store and remembers it for both tokens. */
class ZcodeSecrets {
  readonly #credentialsFile: string
  readonly #keyStore: ZcodeKeyStore
  readonly #env: NodeJS.ProcessEnv
  readonly #keys = new Map<KeySource, Promise<Buffer>>()

  constructor(credentialsFile: string, keyStore: ZcodeKeyStore, env: NodeJS.ProcessEnv) {
    this.#credentialsFile = credentialsFile
    this.#keyStore = keyStore
    this.#env = env
  }

  legacySecret(): string {
    return this.#env.ZCODE_CREDENTIAL_SECRET || legacyFallbackSecret
  }

  key(source: KeySource): Promise<Buffer> {
    let key = this.#keys.get(source)
    if (!key) {
      key = source === 'os' ? this.systemKey() : this.managedKey()
      this.#keys.set(source, key)
    }
    return key
  }

  private async systemKey(): Promise<Buffer> {
    let stored: string | null
    try {
      stored = await this.#keyStore.read()
    } catch (error) {
      throw new Error(
        `The OS keyring holding the ZCode sign-in key is unavailable to Pi (${
          describe(error)
        }). Unlock it and refresh.`,
      )
    }
    if (!stored) throw new Error('The OS keyring no longer holds the key for the ZCode sign-in.')
    return Buffer.from(stored, 'base64url')
  }

  private async managedKey(): Promise<Buffer> {
    const secretFile = this.#env.ZCODE_CREDENTIAL_SECRET_FILE
      ?? join(dirname(this.#credentialsFile), 'credential-secret')
    const secret = this.#env.ZCODE_CREDENTIAL_SECRET
      ?? await readFile(secretFile, 'utf-8').catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      })
    if (!secret) throw new Error('The secret that decrypts the ZCode sign-in is not configured.')
    return createHash('sha256').update(secret).digest()
  }
}

async function decryptZcodeValue(value: string, secrets: ZcodeSecrets): Promise<string> {
  if (!value.startsWith('enc:')) return value
  if (value.startsWith(legacyPrefix)) {
    const key = createHash('sha256').update(secrets.legacySecret()).digest()
    return openRecord(value.slice(legacyPrefix.length), key)
  }
  if (!value.startsWith(systemPrefix)) {
    throw new Error('The ZCode sign-in uses an encryption format Pi does not know yet.')
  }
  const parts = value.slice(systemPrefix.length).split(':')
  const [source, fingerprint, blob] = parts
  if (parts.length !== 3 || (source !== 'os' && source !== 'env') || !fingerprint || !blob) {
    throw new Error('The ZCode sign-in record is malformed.')
  }
  const key = await secrets.key(source)
  if (fingerprintOf(key) !== fingerprint) {
    throw new Error('The ZCode sign-in was encrypted with a key this machine no longer holds.')
  }
  return openRecord(blob, key)
}

/** Opens one AES-256-GCM record: base64url `iv.tag.ciphertext`. */
function openRecord(blob: string, key: Buffer): string {
  const [ivPart, tagPart, dataPart] = blob.split('.')
  if (!ivPart || !tagPart || !dataPart) throw new Error('The ZCode sign-in record is malformed.')
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart, 'base64url'))
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'))
    return Buffer
      .concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()])
      .toString('utf-8')
  } catch {
    throw new Error('The ZCode sign-in cannot be decrypted with the key this machine holds.')
  }
}

function fingerprintOf(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 24)
}

function stringField(value: unknown, key: string): string | undefined {
  const field = (value as Record<string, unknown> | null | undefined)?.[key]
  return typeof field === 'string' && field ? field : undefined
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 200) || 'unknown error'
}
