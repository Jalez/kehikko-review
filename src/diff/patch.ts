import { HeldPatch, type Ask, type FileHead } from './held.ts'
import type { FileDiff } from './parse.ts'

/**
 * The diff of a change at one head, as the page holds it: parsed once, off the page's thread
 * where a worker can be started, and drawn a file at a time.
 *
 * - `index` is every file's header, at once: what a change touched is always listed whole.
 * - `file(at)` is one file's lines, asked when that file is opened, and kept.
 * - `check(asks)` says which points written against an older head still say what they quoted.
 *
 * One handle per change and head (`key`), kept for the page's life and bounded: a change pushed to
 * is a new key, so there is nothing to invalidate.
 */
export interface PatchHandle {
  key: string
  index: FileHead[]
  /** The server's byte cap cut the patch short: files after the last one listed never arrived. */
  truncated: boolean
  file(at: number): Promise<FileDiff>
  check(asks: readonly Ask[]): Promise<boolean[]>
}

/** Parse one patch's text into a handle. */
export type Parser = (key: string, text: string, truncated: boolean) => Promise<PatchHandle>

/** In the page's own thread: for a page with no workers, and for tests. */
export const inThread: Parser = async (key, text, truncated) => {
  const held = new HeldPatch(text)
  return {
    key,
    index: held.index,
    truncated,
    file: async (at) => {
      const file = held.file(at)
      if (!file) throw new Error('That file is not in this diff.')
      return file
    },
    check: async (asks) => held.check(asks),
  }
}

/** The smallest piece of a `Worker` this uses, so a test can stand one in. */
export interface Port {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  addEventListener(type: 'error', listener: (event: Event) => void): void
}

/**
 * Through a worker. Each question is a numbered message and its answer comes back under the same
 * number. If the worker dies, every open question is answered with a failure, and the next parse
 * falls back to the page's thread: slower, never stuck.
 */
export function throughWorker(make: () => Port): Parser {
  let port: Port | null = null
  let dead = false
  let next = 0
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()

  const start = (): Port | null => {
    if (port || dead) return port
    try {
      port = make()
    } catch {
      dead = true
      return null
    }
    port.addEventListener('message', (event: MessageEvent) => {
      const said = event.data as { id: number; ok: boolean; value?: unknown; error?: string }
      const one = waiting.get(said?.id)
      if (!one) return
      waiting.delete(said.id)
      if (said.ok) one.resolve(said.value)
      else one.reject(new Error(said.error ?? 'The diff could not be read.'))
    })
    port.addEventListener('error', () => {
      dead = true
      port = null
      for (const one of waiting.values()) one.reject(new Error('The diff reader stopped. Reload the page to read the diff again.'))
      waiting.clear()
    })
    return port
  }

  const ask = <T,>(message: Record<string, unknown>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const to = start()
      if (!to) return reject(new Error('The diff reader could not start.'))
      next += 1
      waiting.set(next, { resolve: resolve as (value: unknown) => void, reject })
      to.postMessage({ id: next, ...message })
    })

  return async (key, text, truncated) => {
    if (!start()) return inThread(key, text, truncated)
    const index = await ask<FileHead[]>({ kind: 'parse', key, text })
    const files = new Map<number, Promise<FileDiff>>()
    return {
      key,
      index,
      truncated,
      file: (at) => {
        const had = files.get(at)
        if (had) return had
        const asked = ask<FileDiff | null>({ kind: 'file', key, at }).then((file) => {
          if (!file) throw new Error('That file is not in this diff.')
          return file
        })
        files.set(at, asked)
        /* A failure is not kept: opening the file again asks again. */
        asked.catch(() => files.delete(at))
        return asked
      },
      check: (asks) => (asks.length ? ask<boolean[]>({ kind: 'check', key, asks }) : Promise.resolve([])),
    }
  }
}

/** The page's parser: a worker where the page can start one, its own thread otherwise. */
export function pageParser(): Parser {
  if (typeof Worker !== 'function') return inThread
  return throughWorker(() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }))
}

/** How many changes' patches the page keeps parsed. A person moves between a handful. */
export const KEEP = 8

/**
 * One handle per key, fetched and parsed once: a second ask for the same change at the same head
 * (another render, the person switching back) gets the same promise. A failed read is not kept.
 */
export function patchCache(parse: Parser) {
  const held = new Map<string, Promise<PatchHandle>>()
  return (key: string, read: () => Promise<{ text: string; truncated: boolean }>): Promise<PatchHandle> => {
    const had = held.get(key)
    if (had) return had
    const made = read().then(({ text, truncated }) => parse(key, text, truncated))
    held.set(key, made)
    made.catch(() => held.delete(key))
    while (held.size > KEEP) {
      const oldest = held.keys().next()
      if (oldest.done) break
      held.delete(oldest.value)
    }
    return made
  }
}
