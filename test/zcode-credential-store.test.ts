import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir, platform, userInfo } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readZcodeCredential, type ZcodeKeyStore } from '../pi-extensions/zcode-credential-store.ts'

const fallbackSecret = `zcode-credential-fallback:${platform()}:${homedir()}:${userInfo().username}`
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest()

/** Encrypts like ZCode: AES-256-GCM over a fresh 12-byte IV, base64url `iv.tag.ciphertext`. */
function seal(plain: string, key: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('.')
}

const fingerprint = (key: Buffer) => sha256(key).toString('hex').slice(0, 24)

function keyStore(key: string | null | Error): ZcodeKeyStore {
  return {
    async read() {
      if (key instanceof Error) throw key
      return key
    },
  }
}

async function withStore<T>(
  records: Record<string, string>,
  run: (file: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'zcode-credentials-'))
  const file = join(dir, 'credentials.json')
  await writeFile(file, JSON.stringify(records), 'utf-8')
  try {
    return await run(file)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const signedIn = { zcodejwttoken: 'jwt-token', 'oauth:zai:access_token': 'oauth-token' }
const emptyEnv = {}

test('ZCode credential store is absent when ZCode is not signed in', async () => {
  assert.equal(
    await readZcodeCredential('/nonexistent/credentials.json', keyStore(null), emptyEnv),
    undefined,
  )
  assert.equal(await readZcodeCredential('', keyStore(null), emptyEnv), undefined)
  await withStore({ 'oauth:active_provider': 'zai' }, async (file) => {
    assert.equal(await readZcodeCredential(file, keyStore(null), emptyEnv), undefined)
  })
})

test('reads plain ZCode tokens into the headers its reset service expects', async () => {
  await withStore(signedIn, async (file) => {
    assert.deepEqual(await readZcodeCredential(file, keyStore(null), emptyEnv), {
      headers: {
        Authorization: 'Bearer jwt-token',
        'X-Bigmodel-Authorization': 'oauth-token',
        'Bigmodel-Target-Type': 'PERSONAL',
      },
    })
  })
})

test('decrypts legacy enc:v1 records with the configured or fallback secret', async () => {
  const records = (secret: string) => ({
    zcodejwttoken: `enc:v1:${seal('jwt-token', sha256(secret))}`,
    'oauth:zai:access_token': `enc:v1:${seal('oauth-token', sha256(secret))}`,
  })
  await withStore(records('configured-secret'), async (file) => {
    const credential = await readZcodeCredential(file, keyStore(null), {
      ZCODE_CREDENTIAL_SECRET: 'configured-secret',
    })
    assert.deepEqual(credential?.headers, {
      Authorization: 'Bearer jwt-token',
      'X-Bigmodel-Authorization': 'oauth-token',
      'Bigmodel-Target-Type': 'PERSONAL',
    })
  })
  // Without the configured secret, the store opens through the deterministic fallback key.
  await withStore(records(fallbackSecret), async (file) => {
    const credential = await readZcodeCredential(file, keyStore(null), emptyEnv)
    assert.equal(credential?.headers.Authorization, 'Bearer jwt-token')
    assert.equal(credential?.headers['X-Bigmodel-Authorization'], 'oauth-token')
  })
})

test('decrypts enc:v2 records with the key ZCode keeps in the OS keyring', async () => {
  const key = randomBytes(32).toString('base64url')
  const keyBuffer = Buffer.from(key, 'base64url')
  await withStore({
    zcodejwttoken: `enc:v2:os:${fingerprint(keyBuffer)}:${seal('jwt-token', keyBuffer)}`,
    'oauth:zai:access_token': `enc:v2:os:${fingerprint(keyBuffer)}:${
      seal('oauth-token', keyBuffer)
    }`,
  }, async (file) => {
    const credential = await readZcodeCredential(file, keyStore(key), emptyEnv)
    assert.equal(credential?.headers.Authorization, 'Bearer jwt-token')
    assert.equal(credential?.headers['X-Bigmodel-Authorization'], 'oauth-token')
  })
})

test('reports an unreadable OS keyring instead of hiding the sign-in', async () => {
  const key = randomBytes(32)
  const record = `enc:v2:os:${fingerprint(key)}:${seal('jwt-token', key)}`
  await withStore({ ...signedIn, zcodejwttoken: record }, async (file) => {
    await assert.rejects(
      readZcodeCredential(file, keyStore(new Error('Secret Service is not running')), emptyEnv),
      /OS keyring holding the ZCode sign-in key is unavailable to Pi \(Secret Service is not running\)/,
    )
    await assert.rejects(
      readZcodeCredential(file, keyStore(null), emptyEnv),
      /OS keyring no longer holds the key/,
    )
    await assert.rejects(
      readZcodeCredential(file, keyStore(randomBytes(32).toString('base64url')), emptyEnv),
      /encrypted with a key this machine no longer holds/,
    )
  })
})

test('decrypts enc:v2 records whose key derives from a managed secret', async () => {
  const record = (secret: string) =>
    `enc:v2:env:${fingerprint(sha256(secret))}:${seal('jwt-token', sha256(secret))}`
  await withStore({ ...signedIn, zcodejwttoken: record('env-secret') }, async (file) => {
    const credential = await readZcodeCredential(file, keyStore(null), {
      ZCODE_CREDENTIAL_SECRET: 'env-secret',
    })
    assert.equal(credential?.headers.Authorization, 'Bearer jwt-token')
  })
  await withStore({ ...signedIn, zcodejwttoken: record('file-secret') }, async (file) => {
    await writeFile(join(file, '..', 'credential-secret'), 'file-secret', 'utf-8')
    const credential = await readZcodeCredential(file, keyStore(null), emptyEnv)
    assert.equal(credential?.headers.Authorization, 'Bearer jwt-token')
  })
  await withStore({ ...signedIn, zcodejwttoken: record('file-secret') }, async (file) => {
    await assert.rejects(
      readZcodeCredential(file, keyStore(null), emptyEnv),
      /secret that decrypts the ZCode sign-in is not configured/,
    )
  })
})

test('rejects records it cannot make sense of', async () => {
  await withStore({ ...signedIn, zcodejwttoken: 'enc:v3:abc:def.ghi.jkl' }, async (file) => {
    await assert.rejects(
      readZcodeCredential(file, keyStore(null), emptyEnv),
      /encryption format Pi does not know/,
    )
  })
  await withStore({ ...signedIn, zcodejwttoken: 'enc:v2:os:not-a-fingerprint' }, async (file) => {
    await assert.rejects(readZcodeCredential(file, keyStore(null), emptyEnv), /record is malformed/)
  })
  await withStore({
    ...signedIn,
    zcodejwttoken: `enc:v1:${seal('jwt-token', sha256('other-secret'))}`,
  }, async (file) => {
    await assert.rejects(readZcodeCredential(file, keyStore(null), emptyEnv), /cannot be decrypted/)
  })
})
