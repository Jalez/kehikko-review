import { describe, expect, test } from 'bun:test'

import { plan } from '../src/diff/budget.ts'
import { HeldPatch, stillSays } from '../src/diff/held.ts'
import { inThread, patchCache, throughWorker, type Port } from '../src/diff/patch.ts'
import { asksOf, place, steady } from '../src/view/placed.ts'
import type { Comment, Proof } from '../review/shape.ts'

import { FIRST, HEAD, MERGE_BASE, PATCH } from './fake.ts'

/**
 * The diff the points are drawn in: parsed once and held (`diff/held.ts`), handed over a file at a
 * time (`diff/patch.ts`), and which points sit on a line of it (`view/placed.ts`).
 */

const AT = '2026-10-07T10:00:00.000Z'
const comment = (over: Partial<Comment> & { id: string }): Comment => ({
  view: 'all',
  commit: HEAD,
  path: 'src/one.ts',
  side: 'new',
  line: 11,
  quote: 'is this',
  body: `words of ${over.id}`,
  by: 'agent',
  at: AT,
  ...over,
})

const held = new HeldPatch(PATCH)

describe('the held patch', () => {
  test('lists every file with its counts and the width of its widest number, before any line is asked for', () => {
    expect(held.index.map(({ at, path, status, binary, added, removed, lines, widest }) => ({ at, path, status, binary, added, removed, lines, widest }))).toEqual([
      { at: 0, path: 'src/one.ts', status: 'modified', binary: false, added: 3, removed: 2, lines: 8, widest: 2 },
      { at: 1, path: 'src/gone.ts', status: 'removed', binary: false, added: 0, removed: 2, lines: 2, widest: 2 },
      { at: 2, path: 'logo.png', status: 'modified', binary: true, added: 0, removed: 0, lines: 0, widest: 2 },
    ])
    expect(held.file(0)?.hunks).toHaveLength(2)
    expect(held.file(9)).toBeNull()
  })

  test('a point’s lines still say what it quoted, or they do not', () => {
    const files = held.files
    expect(stillSays(files, { path: 'src/one.ts', side: 'new', start: 11, line: 11, quote: 'is this' })).toBe(true)
    expect(stillSays(files, { path: 'src/one.ts', side: 'new', start: 10, line: 12, quote: 'context before\nis this\nand this too' })).toBe(true)
    expect(stillSays(files, { path: 'src/one.ts', side: 'old', start: 11, line: 11, quote: 'was this' })).toBe(true)
    expect(stillSays(files, { path: 'src/one.ts', side: 'new', start: 11, line: 11, quote: 'was this' })).toBe(false)
    /* Past the end of a hunk: fewer lines than asked. */
    expect(stillSays(files, { path: 'src/one.ts', side: 'new', start: 13, line: 14, quote: 'context after\nx' })).toBe(false)
    expect(stillSays(files, { path: 'src/nope.ts', side: 'new', start: 1, line: 1, quote: '' })).toBe(false)
  })
})

describe('where the points sit', () => {
  const index = held.index

  test('a point written at this head is on its file; one on a commit’s own diff, or a file not here, is apart with the reason', () => {
    const placed = place(
      [comment({ id: 'a' }), comment({ id: 'b', view: 'commit', commit: FIRST, parent: MERGE_BASE }), comment({ id: 'c', path: 'src/other.ts' }), comment({ id: 'd', path: 'src/gone.ts', side: 'old', line: 1, quote: 'first' })],
      [],
      index,
      HEAD,
      new Map(),
    )
    expect([...placed.onFile.entries()].map(([at, p]) => [at, p.comments.map((c) => c.id)])).toEqual([
      [0, ['a']],
      [1, ['d']],
    ])
    expect(placed.apart.map((a) => a.comment.id)).toEqual(['b', 'c'])
    expect(placed.apart[0]!.why).toContain('own diff')
    expect(placed.apart[1]!.why).toContain('not in the diff')
  })

  test('a point written at an older head is on its line only when the parser said its lines still say the same', () => {
    const old = [comment({ id: 'same', commit: FIRST }), comment({ id: 'changed', commit: FIRST, quote: 'gone now' })]
    expect(asksOf(old, HEAD).ids).toEqual(['same', 'changed'])
    expect(asksOf(old, FIRST).ids).toEqual([])
    const unasked = place(old, [], index, HEAD, new Map())
    expect(unasked.apart.map((a) => a.why)).toEqual([expect.stringContaining('checking'), expect.stringContaining('checking')])
    const told = place(old, [], index, HEAD, new Map(asksOf(old, HEAD).ids.map((id, at) => [id, held.check(asksOf(old, HEAD).asks)[at]!])))
    expect(told.onFile.get(0)?.comments.map((c) => c.id)).toEqual(['same'])
    expect(told.apart.map((a) => [a.comment.id, a.why])).toEqual([['changed', expect.stringContaining('changed since')]])
  })

  test('a file’s evidence is the evidence of its own points', () => {
    const proof = (id: string, point?: string): Proof => ({ id, kind: 'log', caption: id, file: `${id}.txt`, bytes: 1, by: 'agent', at: AT, ...(point ? { point } : {}) })
    const placed = place([comment({ id: 'a' })], [proof('e-1', 'a'), proof('e-2', 'b'), proof('e-3')], index, HEAD, new Map())
    expect(placed.onFile.get(0)?.proofs.map((p) => p.id)).toEqual(['e-1'])
  })

  test('a new point redraws only its own file: every other file keeps the very same object', () => {
    const before = steady(null, place([comment({ id: 'a' }), comment({ id: 'd', path: 'src/gone.ts', side: 'old', line: 1 })], [], index, HEAD, new Map()).onFile)
    /* A re-read of the review is a fresh parse: equal points, new objects. */
    const reread = [comment({ id: 'a' }), comment({ id: 'd', path: 'src/gone.ts', side: 'old', line: 1 }), comment({ id: 'n', line: 12 })]
    const after = steady(before, place(reread, [], index, HEAD, new Map()).onFile)
    expect(after.get(1)).toBe(before.get(1)!)
    expect(after.get(0)).not.toBe(before.get(0)!)
    expect(after.get(0)?.comments.map((c) => c.id)).toEqual(['a', 'n'])
    /* Nothing changed: nothing is drawn again. */
    const again = steady(after, place(reread.map((c) => ({ ...c })), [], index, HEAD, new Map()).onFile)
    expect(again.get(0)).toBe(after.get(0)!)
  })
})

describe('which files start open', () => {
  test('within the budget from the top, the first always, and every file with points whatever its size', () => {
    const big = (at: number, lines: number) => ({ at, path: `f${at}`, status: 'modified' as const, binary: false, added: lines, removed: 0, lines, widest: 4 })
    const files = [big(0, 100), big(1, 5000), big(2, 300), big(3, 50)]
    expect([...plan(files).open]).toEqual([0, 2, 3])
    expect(plan(files)).toMatchObject({ closed: 1, heldBack: 5000 })
    expect([...plan(files, new Set([1])).open].sort()).toEqual([0, 1, 2, 3])
    /* The first opens whatever its size: a container that opens nothing looks like it failed. */
    expect([...plan([big(0, 9000), big(1, 10)]).open]).toEqual([0])
  })
})

describe('parsed once, off the page’s thread', () => {
  /** A worker stood in by the very code the worker runs, answering asynchronously as a worker does. */
  function standIn() {
    const listeners: ((event: MessageEvent) => void)[] = []
    const asked: string[] = []
    const kept = new Map<string, HeldPatch>()
    const port: Port = {
      postMessage: (message) => {
        const m = message as { id: number; kind: string; key: string; text?: string; at?: number; asks?: never[] }
        asked.push(m.kind)
        queueMicrotask(() => {
          let value: unknown
          if (m.kind === 'parse') {
            const patch = new HeldPatch(m.text!)
            kept.set(m.key, patch)
            value = patch.index
          } else if (m.kind === 'file') value = kept.get(m.key)?.file(m.at!) ?? null
          else value = kept.get(m.key)?.check(m.asks!) ?? []
          for (const l of listeners) l({ data: { id: m.id, ok: true, value } } as MessageEvent)
        })
      },
      addEventListener: (type: string, listener: (event: never) => void) => {
        if (type === 'message') listeners.push(listener as (event: MessageEvent) => void)
      },
    }
    return { port, asked }
  }

  test('the page gets the index at once and a file’s lines only when it asks, once', async () => {
    const worker = standIn()
    const handle = await throughWorker(() => worker.port)('k', PATCH, false)
    expect(handle.index.map((f) => f.path)).toEqual(['src/one.ts', 'src/gone.ts', 'logo.png'])
    expect(worker.asked).toEqual(['parse'])
    const one = await handle.file(0)
    expect(one.hunks[0]!.lines[1]).toEqual({ kind: 'del', text: 'was this', old: 11, new: null })
    expect(await handle.file(0)).toBe(one)
    expect(worker.asked).toEqual(['parse', 'file'])
    expect(await handle.check([{ path: 'src/one.ts', side: 'new', start: 11, line: 11, quote: 'is this' }])).toEqual([true])
  })

  test('a worker that cannot start leaves the page parsing in its own thread', async () => {
    const handle = await throughWorker(() => {
      throw new Error('no workers here')
    })('k', PATCH, true)
    expect(handle.truncated).toBe(true)
    expect((await handle.file(1)).path).toBe('src/gone.ts')
  })

  test('the same change at the same head is fetched and parsed once; a failed read is asked again', async () => {
    let reads = 0
    const open = patchCache(inThread)
    const read = () => (reads++, Promise.resolve({ text: PATCH, truncated: false }))
    const a = await open('u|h', read)
    const b = await open('u|h', read)
    expect(a).toBe(b)
    expect(reads).toBe(1)
    await open('u|h2', read)
    expect(reads).toBe(2)
    let fail = true
    const flaky = () => (fail ? Promise.reject(new Error('gh: HTTP 502')) : Promise.resolve({ text: PATCH, truncated: false }))
    await expect(open('u|h3', flaky)).rejects.toThrow('502')
    fail = false
    expect((await open('u|h3', flaky)).index).toHaveLength(3)
  })
})
