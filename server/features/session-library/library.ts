import { Worker } from 'node:worker_threads'
import { sessionDirectory } from '../../pi-session-directory.ts'
import { measureOperation } from '../diagnostics/operations.ts'
import type { LibraryRequest, LibraryResponses } from '../../../shared/session-library.ts'

export class SessionLibraryError extends Error {
  readonly code: 'missing' | 'changed' | 'unsupported' | 'too-large' | 'invalid'
  constructor(code: 'missing' | 'changed' | 'unsupported' | 'too-large' | 'invalid') {
    super(
      {
        missing: 'This saved session no longer exists. Refresh the library.',
        changed: 'This saved session changed. Refresh the library.',
        unsupported: 'This Pi session format is not supported.',
        'too-large': 'This saved session exceeds the 32 MiB reader limit.',
        invalid: 'This saved session could not be read.',
      }[code],
    )
    this.code = code
  }
}

export class SessionLibrary {
  private worker?: Worker
  private sequence = 0
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listing?: Promise<LibraryResponses['catalog']>
  constructor(root = sessionDirectory) {
    this.root = root
  }
  private root: string
  close() {
    return this.worker?.terminate()
  }
  catalog() {
    return this.listing ??= this.run({ op: 'catalog' }).finally(() => {
      this.listing = undefined
    })
  }
  run<K extends LibraryRequest['op']>(q: LibraryRequest & { op: K }): Promise<LibraryResponses[K]> {
    return measureOperation(
      'session-store',
      `library-${q.op}`,
      () =>
        new Promise<LibraryResponses[K]>((resolve, reject) => {
          if (!this.worker) {
            const worker = new Worker(new URL('./library-worker.ts', import.meta.url), {
              workerData: { root: this.root },
            })
            this.worker = worker
            worker.on('message', ({ id, result, error, code }) => {
              const req = this.pending.get(id)
              this.pending.delete(id)
              if (error) req?.reject(code ? new SessionLibraryError(code) : new Error(error))
              else req?.resolve(result)
            })
            const stop = () => {
              if (this.worker !== worker) return
              this.worker = undefined
              for (const req of this.pending.values()) {
                req.reject(new Error('Library worker stopped.'))
              }
              this.pending.clear()
            }
            worker.on('error', stop)
            worker.on('exit', stop)
          }
          const id = ++this.sequence
          this.pending.set(id, { resolve: v => resolve(v as LibraryResponses[K]), reject })
          this.worker.postMessage({ id, q })
        }),
    )
  }
}
