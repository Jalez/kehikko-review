import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answer, type Deps } from '../doors.ts'
import { locate } from '../forge/locate.ts'
import { forget } from '../forge/read.ts'
import type { Ran, Run } from '../forge/run.ts'
import { readGitlabDiscussions, readResolved, resolvedCommand, type Thread } from '../forge/threads.ts'
import { keyOf } from '../review/key.ts'
import { readReview, writeReview } from '../review/md.ts'
import type { Draft } from '../review/shape.ts'
import { readDraftFor } from '../store.ts'

import { GH_URL, HEAD, fake, githubReads, isPost, pathOf, sentBody } from './fake.ts'

/**
 * Other people's threads, read with where they sit and whether they are resolved, and the replies
 * to them, sent with the review in the one press. Nothing here reaches a tracker: the runner is a
 * function (`fake.ts`).
 */

const home = mkdtempSync(join(tmpdir(), 'kehikko-review-threads-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
let n = 0
const project = (): string => mkdtempSync(join(home, `p${(n += 1)}-`))
const none = new URLSearchParams()
const gh = locate(GH_URL)!

const INLINE = JSON.stringify([
  { id: 123, user: { login: 'ada' }, body: 'Why is this here?', path: 'src/one.ts', line: 11, side: 'RIGHT', created_at: '2026-10-07T01:00:00Z' },
  { id: 124, in_reply_to_id: 123, user: { login: 'bo' }, body: 'Good question.', path: 'src/one.ts', line: 11, created_at: '2026-10-07T02:00:00Z' },
  { id: 200, user: { login: 'bo' }, body: 'Typo here.', path: 'README.md', line: null, original_line: 3, side: 'RIGHT', created_at: '2026-10-07T03:00:00Z' },
  { id: 300, user: { login: 'cy' }, body: 'Range.', path: 'src/one.ts', line: 13, start_line: 11, side: 'RIGHT', created_at: '2026-10-07T04:00:00Z' },
  { id: 400, user: { login: 'cy' }, body: 'Gone.', path: 'src/one.ts', line: 11, side: 'LEFT', created_at: '2026-10-07T05:00:00Z' },
])
const GRAPHQL = JSON.stringify({
  data: {
    repository: {
      pullRequest: {
        reviewThreads: {
          nodes: [
            { isResolved: false, isOutdated: false, comments: { nodes: [{ databaseId: 123 }] } },
            { isResolved: true, isOutdated: false, comments: { nodes: [{ databaseId: 300 }] } },
          ],
        },
      },
    },
  },
})

function world(extra?: (run: Run) => Ran | string | undefined) {
  const runner = fake((run) => {
    const said = extra?.(run)
    if (said !== undefined) return said
    const path = pathOf(run)
    if (isPost(run)) return JSON.stringify({ id: 9, html_url: 'https://github.com/o/r/pull/46#discussion_r9' })
    if (path === 'repos/o/r/pulls/46/comments?per_page=100') return INLINE
    if (path === 'repos/o/r/pulls/46/reviews?per_page=100') return '[]'
    if (path === 'repos/o/r/issues/46/comments?per_page=100') return '[]'
    if (path === 'graphql') return GRAPHQL
    return githubReads(run)
  })
  let id = 0
  const deps: Deps = { run: runner.run, now: () => '2026-10-07T12:00:00.000Z', id: () => `c-${(id += 1).toString(16).padStart(12, '0')}` }
  const get = (path: string, query: Record<string, string>) => answer('GET', path, new URLSearchParams(query), null, null, deps)
  const post = (path: string, body: Record<string, unknown>) => answer('POST', path, none, body, TICKET, deps)
  const tool = async (name: string, args: Record<string, unknown>) => {
    const reply = await answer('POST', '/mcp', none, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null, deps)
    const got = (reply?.body as { result?: { content?: { text: string }[]; isError?: boolean } }).result
    return { text: got?.content?.[0]?.text ?? '', isError: got?.isError === true }
  }
  return { runner, get, post, tool }
}

const draftOf = (dir: string): Draft => {
  const read = readDraftFor(dir, gh)
  if (!read.ok) throw new Error(read.error)
  return read.value
}

beforeEach(forget)

describe('threads, with where they sit', () => {
  test('GitHub: side, line and range at the head; outdated when its line is gone; resolved through GraphQL', async () => {
    const { get, runner } = world()
    const reply = await get('/api/threads', { url: GH_URL, projectPath: project() })
    expect(reply?.status).toBe(200)
    const threads = (reply?.body as { threads: Thread[] }).threads
    const by = (id: string) => threads.find((t) => t.id === id)!
    expect(by('gh-comment:123')).toMatchObject({ path: 'src/one.ts', side: 'new', line: 11, resolved: false })
    expect(by('gh-comment:123').notes.map((n) => n.author)).toEqual(['ada', 'bo'])
    expect(by('gh-comment:200')).toMatchObject({ outdated: true })
    expect(by('gh-comment:200').line).toBeUndefined()
    expect(by('gh-comment:300')).toMatchObject({ line: 13, startLine: 11, resolved: true })
    expect(by('gh-comment:400')).toMatchObject({ side: 'old', line: 11 })
    /* The query is fixed text and the change is passed as fields, never written into it. */
    const graphql = runner.calls.find((run) => pathOf(run) === 'graphql')!
    expect(graphql.args).toEqual(resolvedCommand(gh)!.args)
    expect(graphql.args).toContain('owner=o')
    expect(graphql.args).toContain('number=46')
  })

  test('a GraphQL read that fails leaves the threads read, their resolved state unsaid', async () => {
    const { get } = world((run) => (pathOf(run) === 'graphql' ? ({ ok: false, status: 403, text: '', error: 'gh: forbidden' } as Ran) : undefined))
    const threads = ((await get('/api/threads', { url: GH_URL }))?.body as { threads: Thread[] }).threads
    expect(threads.find((t) => t.id === 'gh-comment:123')?.resolved).toBeUndefined()
    expect(readResolved('not json').size).toBe(0)
  })

  test('GitLab: a discussion’s side, line, range and the head it was counted at', () => {
    const read = readGitlabDiscussions(
      JSON.stringify([
        {
          id: '0123456789abcdef',
          notes: [
            {
              id: 5,
              body: 'Here.',
              author: { username: 'ada' },
              resolvable: true,
              resolved: true,
              position: { new_path: 'a.ts', old_path: 'a.ts', new_line: 9, old_line: null, head_sha: HEAD, line_range: { start: { new_line: 7 }, end: { new_line: 9 } } },
            },
          ],
        },
        { id: 'fedcba9876543210', notes: [{ id: 6, body: 'Removed.', author: { username: 'bo' }, position: { new_path: 'a.ts', old_path: 'a.ts', new_line: null, old_line: 4, head_sha: 'nope' } }] },
      ]),
    )
    if (!read.ok) throw new Error(read.error)
    expect(read.value[0]).toMatchObject({ side: 'new', line: 9, startLine: 7, commit: HEAD, resolved: true })
    expect(read.value[1]).toMatchObject({ side: 'old', line: 4 })
    expect(read.value[1]!.commit).toBeUndefined()
  })
})

describe('a reply, drafted on the page and sent with the review', () => {
  const start = async (post: ReturnType<typeof world>['post'], dir: string) => {
    expect((await post('/api/verdict', { projectPath: dir, url: GH_URL, verdict: 'comment', summary: 'Answered.' }))?.status).toBe(200)
  }

  test('the person drafts one to a thread, which the server reads for what it answers; a thread not there is refused', async () => {
    const dir = project()
    const { post } = world()
    expect((await post('/api/reply', { projectPath: dir, url: GH_URL, thread: 'gh-comment:999', body: 'x' }))?.status).toBe(409)
    expect((await post('/api/reply', { projectPath: dir, url: GH_URL, thread: 'not a thread', body: 'x' }))?.status).toBe(400)
    expect((await post('/api/reply', { projectPath: dir, url: GH_URL, thread: 'gh-comment:123', body: 'Because.' }))?.status).toBe(200)
    expect(draftOf(dir).replies[0]).toMatchObject({ thread: 'gh-comment:123', where: 'src/one.ts:11', from: 'bo', said: 'Good question.', body: 'Because.', by: 'person' })
  })

  test('Send posts the review, then each confirmed reply, and stamps them; nothing at all when a reply is not what was shown', async () => {
    const dir = project()
    const { post, runner } = world()
    await start(post, dir)
    await post('/api/reply', { projectPath: dir, url: GH_URL, thread: 'gh-comment:123', body: 'Because.' })
    const id = draftOf(dir).replies[0]!.id
    const posted = () => runner.calls.filter(isPost)

    expect((await post('/api/send', { projectPath: dir, url: GH_URL, ids: [], verdict: 'comment', summary: 'Answered.', replies: [{ id, body: 'Something else.' }] }))?.status).toBe(409)
    expect(posted()).toEqual([])

    const sent = await post('/api/send', { projectPath: dir, url: GH_URL, ids: [], verdict: 'comment', summary: 'Answered.', replies: [{ id, body: 'Because.' }] })
    expect(sent?.status).toBe(200)
    expect(posted().map(pathOf)).toEqual(['repos/o/r/pulls/46/reviews', 'repos/o/r/pulls/46/comments/123/replies'])
    expect(sentBody(posted()[1]!)).toEqual({ body: 'Because.' })
    expect(draftOf(dir).replies[0]?.sent).toEqual({ at: '2026-10-07T12:00:00.000Z', url: 'https://github.com/o/r/pull/46#discussion_r9' })
    expect((sent?.body as { report: { notes: string[] } }).report.notes.at(-1)).toBe('1 reply was posted to its thread.')
  })

  test('an agent’s reply is sent only once the person approved it; replies alone post no review', async () => {
    const dir = project()
    const { post, tool, runner } = world()
    await tool('draft_reply', { project: dir, change: GH_URL, thread: 'gh-comment:123', body: 'From the agent.' })
    const id = draftOf(dir).replies[0]!.id
    const send = () => post('/api/send', { projectPath: dir, url: GH_URL, ids: [], verdict: null, summary: '', replies: [{ id, body: 'From the agent.' }] })
    expect((await send())?.status).toBe(409)
    expect((await post('/api/reply/keep', { projectPath: dir, url: GH_URL, id }))?.status).toBe(200)
    expect(draftOf(dir).replies[0]?.kept).toBe('2026-10-07T12:00:00.000Z')
    expect((await send())?.status).toBe(200)
    expect(runner.calls.filter(isPost).map(pathOf)).toEqual(['repos/o/r/pulls/46/comments/123/replies'])
  })

  test('an approved reply is written to the review file and read back', () => {
    const draft = draftOf((() => project())())
    const reply = { id: 'r-0123456789ab', thread: 'gh-comment:1', where: 'a.ts:1', from: 'ada', said: 'Why?', body: 'Because.', todo: '', by: 'agent' as const, at: '2026-10-07T12:00:00.000Z', kept: '2026-10-07T12:05:00.000Z' }
    const text = writeReview({ ...draft, replies: [reply] }, keyOf(gh))
    expect(text).toContain('- Kept: 2026-10-07T12:05:00.000Z')
    const back = readReview(text)
    if (!back.ok) throw new Error(back.error)
    expect(back.draft.replies[0]).toEqual(reply)
  })
})
