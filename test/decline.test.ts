import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answer, type Deps } from '../doors.ts'
import { locate } from '../forge/locate.ts'
import { forget } from '../forge/read.ts'
import type { Run } from '../forge/run.ts'
import { keyOf } from '../review/key.ts'
import { readReview, writeReview } from '../review/md.ts'
import type { Draft } from '../review/shape.ts'
import { readDraftFor } from '../store.ts'

import { GH_URL, fake, githubReads, isPost, pathOf, sentBody } from './fake.ts'

/**
 * Decline (with Undo, and an optional reason the agent reads) and auto-approve, through the doors.
 * The runner is a function: nothing reaches a tracker.
 */

const home = mkdtempSync(join(tmpdir(), 'kehikko-review-decline-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
let n = 0
const project = (): string => mkdtempSync(join(home, `p${(n += 1)}-`))
const none = new URLSearchParams()
const gh = locate(GH_URL)!

function world() {
  const runner = fake((run: Run) => (isPost(run) ? JSON.stringify({ id: 1, html_url: `${GH_URL}#pullrequestreview-1` }) : githubReads(run)))
  let id = 0
  const deps: Deps = { run: runner.run, now: () => '2026-12-10T12:00:00.000Z', id: () => `c-${(id += 1).toString(16).padStart(12, '0')}` }
  const post = (path: string, body: Record<string, unknown>) => answer('POST', path, none, body, TICKET, deps)
  const tool = async (name: string, args: Record<string, unknown>) => {
    const reply = await answer('POST', '/mcp', none, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null, deps)
    const got = (reply?.body as { result?: { content?: { text: string }[]; isError?: boolean } }).result
    return { text: got?.content?.[0]?.text ?? '', isError: got?.isError === true }
  }
  const tools = async () => {
    const reply = await answer('POST', '/mcp', none, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, null, deps)
    return ((reply?.body as { result?: { tools?: { name: string; description: string }[] } }).result?.tools ?? [])
  }
  return { runner, post, tool, tools }
}

const draftOf = (dir: string): Draft => {
  const read = readDraftFor(dir, gh)
  if (!read.ok) throw new Error(read.error)
  return read.value
}

beforeEach(forget)

const point = { change: GH_URL, path: 'src/one.ts', line: 11, body: 'This is wrong.' }

describe('decline', () => {
  test('the person declines an agent’s point with a reason; the agent reads it, and the same point is refused on a re-run', async () => {
    const dir = project()
    const { post, tool } = world()
    expect((await tool('add_comment', { project: dir, ...point })).isError).toBe(false)
    const id = draftOf(dir).comments[0]!.id
    expect((await post('/api/comment/decline', { projectPath: dir, url: GH_URL, id, reason: 'It is on purpose.' }))?.status).toBe(200)
    expect(draftOf(dir).comments[0]!.declined).toEqual({ at: '2026-12-10T12:00:00.000Z', reason: 'It is on purpose.' })

    const review = (await tool('read_review', { project: dir, change: GH_URL })).text
    expect(review).toContain('1 point the person DECLINED')
    expect(review).toContain('because: “It is on purpose.”')
    const again = await tool('add_comment', { project: dir, ...point, body: 'Reworded, same point.' })
    expect(again.isError).toBe(true)
    expect(again.text).toContain('The person declined that point: “It is on purpose.”')
    /* Another line is another point. */
    expect((await tool('add_comment', { project: dir, ...point, line: 12 })).isError).toBe(false)
    /* The agent cannot remove the record, reword it, or clear it with a re-run. */
    expect((await tool('drop_comment', { project: dir, change: GH_URL, id })).isError).toBe(true)
    expect((await tool('reword_comment', { project: dir, change: GH_URL, id, body: 'x' })).isError).toBe(true)
  })

  test('a reason is optional; Undo makes it a draft again; the person’s own point and an approved one are not declined', async () => {
    const dir = project()
    const { post, tool } = world()
    await tool('add_comment', { project: dir, ...point })
    const id = draftOf(dir).comments[0]!.id
    expect((await post('/api/comment/decline', { projectPath: dir, url: GH_URL, id }))?.status).toBe(200)
    expect(draftOf(dir).comments[0]!.declined).toEqual({ at: '2026-12-10T12:00:00.000Z' })
    expect((await post('/api/comment/keep', { projectPath: dir, url: GH_URL, id }))?.status).toBe(400)
    expect((await post('/api/comment/undecline', { projectPath: dir, url: GH_URL, id }))?.status).toBe(200)
    expect(draftOf(dir).comments[0]!.declined).toBeUndefined()
    await post('/api/comment/keep', { projectPath: dir, url: GH_URL, id })
    expect((await post('/api/comment/decline', { projectPath: dir, url: GH_URL, id }))?.status).toBe(400)
    await post('/api/comment', { projectPath: dir, url: GH_URL, view: 'all', path: 'src/one.ts', side: 'new', line: 12, body: 'Mine.' })
    const mine = draftOf(dir).comments.find((c) => c.by === 'person')!.id
    expect((await post('/api/comment/decline', { projectPath: dir, url: GH_URL, id: mine }))?.status).toBe(400)
  })

  test('a declined point is written to the review file and read back', async () => {
    const dir = project()
    const { post, tool } = world()
    await tool('add_comment', { project: dir, ...point })
    const id = draftOf(dir).comments[0]!.id
    await post('/api/comment/decline', { projectPath: dir, url: GH_URL, id, reason: 'On purpose.' })
    const draft = draftOf(dir)
    const text = writeReview(draft, keyOf(gh))
    expect(text).toContain('- State: declined')
    expect(text).toContain('- Declined because: On purpose.')
    const back = readReview(text)
    if (!back.ok) throw new Error(back.error)
    expect(back.draft.comments[0]!.declined).toEqual({ at: '2026-12-10T12:00:00.000Z', reason: 'On purpose.' })
  })
})

describe('auto-approve', () => {
  test('only the page switches it; no tool does; with it on, an agent’s points go out on the person’s send, a declined one never', async () => {
    const dir = project()
    const { post, tool, tools, runner } = world()
    expect((await tools()).some((t) => /auto.?approve/i.test(t.name))).toBe(false)
    await tool('add_comment', { project: dir, ...point })
    await tool('add_comment', { project: dir, ...point, line: 12, body: 'Declined one.' })
    const [a, b] = draftOf(dir).comments.map((c) => c.id) as [string, string]
    await post('/api/comment/decline', { projectPath: dir, url: GH_URL, id: b })
    await post('/api/verdict', { projectPath: dir, url: GH_URL, verdict: 'comment', summary: 'Two things.' })
    const send = (ids: string[]) => post('/api/send', { projectPath: dir, url: GH_URL, ids, verdict: 'comment', summary: 'Two things.' })
    expect((await send([a]))?.status).toBe(409)
    expect((await post('/api/auto-approve', { projectPath: dir, url: GH_URL, on: 'yes' }))?.status).toBe(400)
    expect((await post('/api/auto-approve', { projectPath: dir, url: GH_URL, on: true }))?.status).toBe(200)
    expect(draftOf(dir).autoApprove).toBe('2026-12-10T12:00:00.000Z')
    expect((await tool('read_review', { project: dir, change: GH_URL })).text).toContain('Auto-approve is ON')
    expect((await send([a, b]))?.status).toBe(409)
    expect((await send([a]))?.status).toBe(200)
    const review = runner.calls.filter(isPost).find((run) => pathOf(run) === 'repos/o/r/pulls/46/reviews')!
    expect((sentBody(review).comments as { body: string }[]).map((c) => c.body)).toEqual(['This is wrong.'])
    expect((await post('/api/auto-approve', { projectPath: dir, url: GH_URL, on: false }))?.status).toBe(200)
    expect(draftOf(dir).autoApprove).toBeUndefined()
  })
})
