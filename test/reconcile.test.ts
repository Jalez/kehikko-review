import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answer, type Deps } from '../doors.ts'
import { locate } from '../forge/locate.ts'
import { forget } from '../forge/read.ts'
import type { Run } from '../forge/run.ts'
import { postedOf, readGithubInline, readGitlabDiscussions } from '../forge/threads.ts'
import { emptyDraft, markSent, reconcile, type Posted } from '../review/draft.ts'
import { changeOf, type Comment, type Draft } from '../review/shape.ts'
import { readDraftFor } from '../store.ts'

import { GH_URL, GL_URL, HEAD, fake, githubReads, isPost, pathOf } from './fake.ts'

/**
 * Jalez/kehikko#735: an agent posted an approved review's points with `glab`, not through Send,
 * and Review still listed them as drafts. Reading the threads now marks sent what the tracker
 * already has; an agent can also mark its own point sent by the note it posted.
 */

const gl = locate(GL_URL)!
const gh = locate(GH_URL)!
const NOW = '2026-10-07T12:00:00.000Z'

const point = (over: Partial<Comment> = {}): Comment => ({
  id: 'c-1',
  view: 'all',
  commit: HEAD,
  path: 'src/one.ts',
  side: 'new',
  line: 11,
  quote: 'is this',
  body: 'Name this for what it holds.',
  by: 'agent',
  at: NOW,
  ...over,
})

const draftWith = (...comments: Comment[]): Draft => ({ ...emptyDraft(changeOf(gl)), comments })

/** A GitLab discussion as `merge_requests/{n}/discussions` answers, cut down. */
const discussion = (id: string, noteId: number, body: string, path = 'src/one.ts', line = 11) => ({
  id,
  notes: [
    {
      id: noteId,
      body,
      system: false,
      author: { username: 'agent-bot' },
      created_at: '2026-10-07T10:00:00.000Z',
      position: { new_path: path, old_path: path, new_line: line, old_line: null },
      resolvable: true,
      resolved: false,
    },
  ],
})

const postedFrom = (discussions: unknown[]): Posted[] => {
  const read = readGitlabDiscussions(JSON.stringify(discussions))
  if (!read.ok) throw new Error(read.error)
  return postedOf(read.value, GL_URL)
}

describe('reconcile: a draft point the tracker already has', () => {
  test('a note with the same words on the same file and line marks the point sent, linked to the note', () => {
    const posted = postedFrom([discussion('0123456789abcdef', 501, 'Name this for what it holds.\n')])
    const got = reconcile(draftWith(point()), posted, NOW)
    expect(got.matched).toEqual(['c-1'])
    expect(got.draft.comments[0]!.sent).toEqual({ at: '2026-10-07T10:00:00.000Z', url: `${GL_URL}#note_501` })
  })

  test('a note on another line or another file leaves the point a draft', () => {
    const posted = postedFrom([
      discussion('0123456789abcdef', 501, 'Name this for what it holds.', 'src/one.ts', 12),
      discussion('0123456789abcdee', 502, 'Name this for what it holds.', 'src/two.ts', 11),
    ])
    const draft = draftWith(point())
    const got = reconcile(draft, posted, NOW)
    expect(got.matched).toEqual([])
    expect(got.draft).toBe(draft)
    expect(got.draft.comments[0]!.sent).toBeUndefined()
  })

  test('an edited body does not match', () => {
    const posted = postedFrom([discussion('0123456789abcdef', 501, 'Name this for what it holds, please.')])
    expect(reconcile(draftWith(point()), posted, NOW).matched).toEqual([])
  })

  test('each note settles one point, and a note a sent point already links to settles none', () => {
    const posted = postedFrom([discussion('0123456789abcdef', 501, 'Name this for what it holds.')])
    const twice = reconcile(draftWith(point(), point({ id: 'c-2' })), posted, NOW)
    expect(twice.matched).toEqual(['c-1'])
    const linked = draftWith(point({ sent: { at: NOW, url: `${GL_URL}#note_501` } }), point({ id: 'c-2' }))
    expect(reconcile(linked, posted, NOW).matched).toEqual([])
  })

  test('a reply in a thread never settles a point: a point starts its own thread', () => {
    const one = discussion('0123456789abcdef', 501, 'Something else.')
    one.notes.push({ ...one.notes[0]!, id: 502, body: 'Name this for what it holds.' })
    expect(reconcile(draftWith(point()), postedFrom([one]), NOW).matched).toEqual([])
  })

  test('the person’s point is marked sent too when its words are there: that is what the tracker says', () => {
    const posted = postedFrom([discussion('0123456789abcdef', 501, 'Name this for what it holds.')])
    expect(reconcile(draftWith(point({ by: 'person' })), posted, NOW).matched).toEqual(['c-1'])
  })

  test('GitHub inline comments are matched by their path and line, and linked by html_url', () => {
    const read = readGithubInline(
      JSON.stringify([{ id: 77, user: { login: 'bot' }, body: 'Name this for what it holds.', path: 'src/one.ts', line: 11, html_url: `${GH_URL}#discussion_r77`, created_at: 'x' }]),
    )
    if (!read.ok) throw new Error(read.error)
    const got = reconcile({ ...emptyDraft(changeOf(gh)), comments: [point()] }, postedOf(read.value, GH_URL), NOW)
    expect(got.draft.comments[0]!.sent).toEqual({ at: 'x', url: `${GH_URL}#discussion_r77` })
  })
})

describe('markSent: an agent marks its own point', () => {
  const note: Posted = { id: '501', body: 'whatever was posted', at: '2026-10-07T10:00:00.000Z', lines: [], url: `${GL_URL}#note_501` }

  test('its own unsent point is marked sent with the note', () => {
    const got = markSent(draftWith(point()), 'c-1', note, NOW)
    expect(got.ok && got.draft.comments[0]!.sent).toEqual({ at: '2026-10-07T10:00:00.000Z', url: `${GL_URL}#note_501` })
  })

  test('the person’s point, a kept point and a sent one are refused', () => {
    expect(markSent(draftWith(point({ by: 'person' })), 'c-1', note, NOW)).toMatchObject({ ok: false, error: expect.stringContaining('person’s own') })
    expect(markSent(draftWith(point({ kept: NOW })), 'c-1', note, NOW)).toMatchObject({ ok: false, error: expect.stringContaining('kept') })
    expect(markSent(draftWith(point({ sent: { at: NOW } })), 'c-1', note, NOW)).toMatchObject({ ok: false, error: expect.stringContaining('already') })
    expect(markSent(draftWith(point()), 'c-9', note, NOW).ok).toBe(false)
  })
})

/* ---- through the MCP door, against a fake GitHub ---- */

const home = mkdtempSync(join(tmpdir(), 'kehikko-review-reconcile-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
let n = 0
const project = (): string => mkdtempSync(join(home, `p${(n += 1)}-`))
const none = new URLSearchParams()

function world(inline: () => unknown[]) {
  const runner = fake((run: Run) => {
    const path = pathOf(run)
    if (!isPost(run) && path === 'repos/o/r/pulls/46/comments?per_page=100') return JSON.stringify(inline())
    if (!isPost(run) && path === 'repos/o/r/pulls/46/reviews?per_page=100') return '[]'
    if (!isPost(run) && path === 'repos/o/r/issues/46/comments?per_page=100') return '[]'
    return githubReads(run)
  })
  let id = 0
  const deps: Deps = { run: runner.run, now: () => NOW, id: () => `c-${(id += 1).toString(16).padStart(12, '0')}` }
  const tool = async (name: string, args: Record<string, unknown>) => {
    const reply = await answer('POST', '/mcp', none, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null, deps)
    const got = (reply?.body as { result?: { content?: { text: string }[]; isError?: boolean } }).result
    return { text: got?.content?.[0]?.text ?? '', isError: got?.isError === true }
  }
  const post = (path: string, body: Record<string, unknown>) => answer('POST', path, none, body, TICKET, deps)
  return { runner, tool, post }
}

const draftOf = (dir: string): Draft => {
  const read = readDraftFor(dir, gh)
  if (!read.ok) throw new Error(read.error)
  return read.value
}

beforeEach(forget)

describe('the doors', () => {
  test('read_threads marks sent the agent’s point that was posted another way, and leaves an edited one a draft', async () => {
    const dir = project()
    let onTracker: unknown[] = []
    const { tool, runner } = world(() => onTracker)
    const base = { project: dir, change: GH_URL }
    expect((await tool('add_comment', { ...base, path: 'src/one.ts', line: 11, body: 'Posted as written.' })).isError).toBe(false)
    expect((await tool('add_comment', { ...base, path: 'src/one.ts', line: 12, body: 'Posted after an edit.' })).isError).toBe(false)
    const [a, b] = draftOf(dir).comments
    onTracker = [
      { id: 900, user: { login: 'bot' }, body: 'Posted as written.', path: 'src/one.ts', line: 11, html_url: `${GH_URL}#discussion_r900`, created_at: '2026-10-07T11:00:00Z' },
      { id: 901, user: { login: 'bot' }, body: 'Posted after an edit, reworded.', path: 'src/one.ts', line: 12, html_url: `${GH_URL}#discussion_r901`, created_at: '2026-10-07T11:00:00Z' },
    ]
    const said = (await tool('read_threads', base)).text
    expect(said).toContain(`1 draft point was already on the tracker`)
    expect(said).toContain(a!.id)
    const after = draftOf(dir).comments
    expect(after.find((c) => c.id === a!.id)!.sent).toEqual({ at: '2026-10-07T11:00:00Z', url: `${GH_URL}#discussion_r900` })
    expect(after.find((c) => c.id === b!.id)!.sent).toBeUndefined()
    /* Reading posts nothing. */
    expect(runner.calls.filter(isPost)).toEqual([])
    /* A second read finds nothing new to mark. */
    expect((await tool('read_threads', base)).text).not.toContain('already on the tracker')
  })

  test('mark_sent marks the agent’s own point by the note it posted, after finding the note on the tracker', async () => {
    const dir = project()
    let onTracker: unknown[] = []
    const { tool, post, runner } = world(() => onTracker)
    const base = { project: dir, change: GH_URL }
    await tool('add_comment', { ...base, path: 'src/one.ts', line: 11, body: 'Mine.' })
    await post('/api/comment', { projectPath: dir, url: GH_URL, view: 'all', commit: HEAD, path: 'src/one.ts', line: 12, side: 'new', body: 'The person’s.' })
    const [mine, theirs] = draftOf(dir).comments
    expect(theirs!.by).toBe('person')

    expect((await tool('mark_sent', { ...base, id: mine!.id, note: '905' })).text).toContain('no note 905')
    expect(draftOf(dir).comments[0]!.sent).toBeUndefined()

    onTracker = [{ id: 905, user: { login: 'bot' }, body: 'Mine, as posted with other words.', path: 'src/one.ts', line: 11, html_url: `${GH_URL}#discussion_r905`, created_at: '2026-10-07T11:30:00Z' }]
    const marked = await tool('mark_sent', { ...base, id: mine!.id, note: `${GH_URL}#discussion_r905` })
    expect(marked.isError).toBe(false)
    expect(draftOf(dir).comments[0]!.sent).toEqual({ at: '2026-10-07T11:30:00Z', url: `${GH_URL}#discussion_r905` })

    const refused = await tool('mark_sent', { ...base, id: theirs!.id, note: '905' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('person’s own')
    expect(draftOf(dir).comments[1]!.sent).toBeUndefined()
    expect(runner.calls.filter(isPost)).toEqual([])
  })
})
