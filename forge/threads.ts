import type { Posted } from '../review/draft.ts'
import { MAX_BODY, THREAD } from '../review/shape.ts'
import { post } from '../review/send.ts'

import type { Target } from './locate.ts'
import { ghApi, glabApi, notesCommand, reviewsCommand, type Read } from './read.ts'
import { MAX_ITEMS, MAX_PAGES, everyPage } from './pages.ts'
import type { Ran, Run, Runner } from './run.ts'

/**
 * The review comments a change has RECEIVED, as threads, and the one way to answer one.
 *
 * For `/review-reply`: the person authored the change, people reviewed it, and an agent drafts a
 * reply per thread for the person to read, edit and post. Reading is ungated like every other read
 * here; posting a reply is the page's alone (`/api/reply/send`, with its ticket), one reply at a
 * time, after the person was shown it.
 *
 * - GitHub: each review comment's thread (`pulls/{n}/comments`, grouped under the comment that
 *   started it) is answered under it (`…/comments/{id}/replies`); the review summaries and the
 *   conversation are one thread, `gh-conversation`, answered with a comment there.
 * - GitLab: each discussion (`merge_requests/{n}/discussions`) is a thread, answered in it.
 */

export interface ThreadNote {
  author: string
  body: string
  at: string
  /** The forge's id for this note (GitHub comment or review id, GitLab note id), when it said one. */
  id?: string
  /** Where the forge shows it, when it said (GitHub's `html_url`). GitLab's is made from the change's URL. */
  url?: string
}

export interface Thread {
  /** What `draft_reply` and the send name it by (`THREAD`). */
  id: string
  /** `path:line`, or `the conversation`. */
  where: string
  notes: ThreadNote[]
  /** Whether it is resolved: GitLab's discussions say; on GitHub it is read through GraphQL (`reviewThreads`). */
  resolved?: boolean
  /** An inline thread's file and every line number its first note names: what a draft point is matched against. */
  path?: string
  lines?: number[]
  /**
   * Where an inline thread sits in the diff of the whole change, for the page to draw it under its
   * line: the column (`new` for the change's side, `old` for a removed line), its last line and the
   * first line of a range.
   */
  side?: 'new' | 'old'
  line?: number
  startLine?: number
  /**
   * The head the thread's line was counted at (GitLab's `position.head_sha`). Absent on GitHub,
   * whose `line` is already counted at the current head and is null once the line is gone.
   */
  commit?: string
  /** GitHub says the thread's line is no longer in the diff (`line: null`, or `isOutdated`). */
  outdated?: boolean
}

/** A forge's note id as text, or undefined. */
const noteId = (value: unknown): string | undefined => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? String(value) : undefined)
const https = (value: unknown): string | undefined => (typeof value === 'string' && /^https:\/\//.test(value) ? value.slice(0, 600) : undefined)
/**
 * One note. The body is kept up to a draft comment's own ceiling (`MAX_BODY`), not cut at what a
 * reply quotes (`MAX_SAID`): a point already on the tracker is recognised by its whole words.
 */
const noteOf = (id: unknown, author: unknown, body: unknown, at: unknown, url?: unknown): ThreadNote => {
  const known = noteId(id)
  const where = https(url)
  return { author: text(author, MAX_PERSON), body: text(body, MAX_BODY), at: text(at, 40), ...(known ? { id: known } : {}), ...(where ? { url: where } : {}) }
}
const numbers = (...values: unknown[]): number[] => [...new Set(values.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0))]

/** Every thread a paged read can hold (`pages.ts`): a busy change has hundreds, system notes included. */
export const MAX_THREADS = MAX_ITEMS
const PAGE = 100
const JSON_BYTES = 4_000_000
const MAX_PERSON = 100

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '')
const parse = (answer: string): unknown => {
  try {
    return JSON.parse(answer)
  } catch {
    return null
  }
}
const failed = (ran: Extract<Ran, { ok: false }>): { ok: false; error: string } => ({ ok: false, error: ran.error })
const NOT_JSON = 'The tracker’s command line answered with something that is not JSON.'
const project = (target: Target): string => `projects/${encodeURIComponent(target.repo)}`

export function inlineThreadsCommand(target: Target): Run {
  return target.forge === 'github'
    ? ghApi(`repos/${target.repo}/pulls/${target.number}/comments?per_page=${PAGE}`)
    : glabApi(target, `${project(target)}/merge_requests/${target.number}/discussions?per_page=${PAGE}`)
}

/** GitHub's review comments, grouped into threads under the comment that started each. */
export function readGithubInline(answer: string): Read<Thread[]> {
  const body = parse(answer)
  if (!Array.isArray(body)) return { ok: false, error: NOT_JSON }
  const threads = new Map<string, Thread>()
  for (const raw of body.slice(0, MAX_ITEMS)) {
    const one = record(raw)
    if (!one || typeof one.id !== 'number' || typeof one.body !== 'string') continue
    const root = typeof one.in_reply_to_id === 'number' ? one.in_reply_to_id : one.id
    const id = `gh-comment:${root}`
    if (!THREAD.test(id)) continue
    const line = typeof one.line === 'number' ? one.line : typeof one.original_line === 'number' ? one.original_line : null
    const path = text(one.path, 1000)
    const thread = threads.get(id) ?? { id, where: `${path}${line ? `:${line}` : ''}`, notes: [] }
    if (root === one.id && path) {
      thread.path = path
      thread.lines = numbers(one.line, one.original_line)
      /* `line` is counted at the current head and null once the line has left the diff. */
      const now = typeof one.line === 'number' && one.line > 0 ? one.line : null
      thread.side = one.side === 'LEFT' ? 'old' : 'new'
      if (now !== null) {
        thread.line = now
        if (typeof one.start_line === 'number' && one.start_line > 0 && one.start_line < now) thread.startLine = one.start_line
      } else thread.outdated = true
    }
    thread.notes.push(noteOf(one.id, record(one.user)?.login, one.body, one.created_at, one.html_url))
    threads.set(id, thread)
  }
  return { ok: true, value: [...threads.values()].slice(0, MAX_THREADS) }
}

/** GitHub's review summaries and conversation comments, as one thread, oldest first. */
export function readGithubConversation(reviews: string, comments: string): Read<Thread | null> {
  const a = parse(reviews)
  const b = parse(comments)
  if (!Array.isArray(a) || !Array.isArray(b)) return { ok: false, error: NOT_JSON }
  const notes: ThreadNote[] = []
  for (const raw of [...a, ...b].slice(0, MAX_ITEMS * 2)) {
    const one = record(raw)
    if (!one || typeof one.body !== 'string' || !one.body.trim()) continue
    notes.push(noteOf(one.id, record(one.user)?.login, one.body, one.submitted_at ?? one.created_at, one.html_url))
  }
  notes.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0))
  return { ok: true, value: notes.length ? { id: 'gh-conversation', where: 'the conversation', notes } : null }
}

/** GitLab's discussions, without the system notes ("added 1 commit"). */
export function readGitlabDiscussions(answer: string): Read<Thread[]> {
  const body = parse(answer)
  if (!Array.isArray(body)) return { ok: false, error: NOT_JSON }
  const threads: Thread[] = []
  for (const raw of body.slice(0, MAX_ITEMS)) {
    const one = record(raw)
    const id = `gl-discussion:${text(one?.id, 64)}`
    if (!one || !THREAD.test(id) || !Array.isArray(one.notes)) continue
    const notes = one.notes.map(record).filter((n): n is Record<string, unknown> => n !== null && n.system !== true && typeof n.body === 'string')
    if (!notes.length) continue
    const position = record(notes[0]!.position)
    const path = text(position?.new_path ?? position?.old_path, 1000)
    const line = typeof position?.new_line === 'number' ? position.new_line : typeof position?.old_line === 'number' ? position.old_line : null
    const resolvable = notes.some((n) => n.resolvable === true)
    /* A line on the change's side (added or unchanged) counts `new_line`; only a removed one has `old_line` alone. */
    const side: 'new' | 'old' = typeof position?.new_line === 'number' ? 'new' : 'old'
    const head = typeof position?.head_sha === 'string' && /^[0-9a-f]{7,64}$/.test(position.head_sha) ? position.head_sha : undefined
    const range = record(position?.line_range)
    const start = record(range?.start)
    const first = side === 'new' ? start?.new_line : start?.old_line
    threads.push({
      id,
      where: path ? `${path}${line ? `:${line}` : ''}` : 'the conversation',
      notes: notes.map((n) => noteOf(n.id, record(n.author)?.username, n.body, n.created_at)),
      ...(resolvable ? { resolved: notes.every((n) => n.resolvable !== true || n.resolved === true) } : {}),
      ...(path ? { path, lines: numbers(position?.new_line, position?.old_line) } : {}),
      ...(path && line !== null
        ? { side, line, ...(typeof first === 'number' && first > 0 && first < line ? { startLine: first } : {}), ...(head ? { commit: head } : {}) }
        : {}),
    })
  }
  return { ok: true, value: threads.slice(0, MAX_THREADS) }
}

/**
 * GitHub's review threads through GraphQL: the one answer that says whether a thread is resolved
 * and whether its line has left the diff. Keyed by the database id of each thread's first comment,
 * which is what the REST answer groups a thread under. Variables are passed as fields, never
 * written into the query.
 */
export const RESOLVED_QUERY =
  'query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { isResolved isOutdated comments(first: 1) { nodes { databaseId } } } } } } }'

/** The query for one page of review threads: the first, or the one after `after` (the previous page's `endCursor`). */
export function resolvedCommand(target: Target, after?: string): Run | null {
  const [owner, name] = target.repo.split('/')
  if (!owner || !name || target.forge !== 'github') return null
  return ghApi('graphql', [
    '-f', `query=${RESOLVED_QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `number=${target.number}`,
    /* `-f`: a cursor is a string, never read as a number or a file. */
    ...(after ? ['-f', `after=${after}`] : []),
  ])
}

/** Where the next page of review threads starts, or null when this was the last. */
export function nextCursor(answer: string): string | null {
  const info = record(record(record(record(record(record(parse(answer))?.data)?.repository)?.pullRequest)?.reviewThreads)?.pageInfo)
  return info?.hasNextPage === true && typeof info.endCursor === 'string' && /^[A-Za-z0-9+/=_:-]{1,200}$/.test(info.endCursor) ? info.endCursor : null
}

/** Every page of review threads' states, following the cursor; a page that fails leaves the rest unsaid. */
export async function readAllResolved(run: Runner, target: Target): Promise<Map<string, { resolved: boolean; outdated: boolean }>> {
  const out = new Map<string, { resolved: boolean; outdated: boolean }>()
  let after: string | undefined
  for (let n = 0; n < MAX_PAGES; n += 1) {
    const command = resolvedCommand(target, after)
    if (!command) break
    const ran = await run({ ...command, maxBytes: JSON_BYTES })
    if (!ran.ok) break
    for (const [id, state] of readResolved(ran.text)) out.set(id, state)
    const next = nextCursor(ran.text)
    if (!next) break
    after = next
  }
  return out
}

/** Each GitHub thread's state, by its first comment's id. */
export function readResolved(answer: string): Map<string, { resolved: boolean; outdated: boolean }> {
  const out = new Map<string, { resolved: boolean; outdated: boolean }>()
  const nodes = record(record(record(record(parse(answer))?.data)?.repository)?.pullRequest)?.reviewThreads
  const list = record(nodes)?.nodes
  if (!Array.isArray(list)) return out
  for (const raw of list.slice(0, PAGE)) {
    const one = record(raw)
    const commentNodes = record(one?.comments)?.nodes
    const first = Array.isArray(commentNodes) ? record(commentNodes[0]) : null
    const id = noteId(first?.databaseId)
    if (id) out.set(id, { resolved: one?.isResolved === true, outdated: one?.isOutdated === true })
  }
  return out
}

/** Every thread on the change, as the forge has them now. */
export async function threads(run: Runner, target: Target): Promise<Read<Thread[]>> {
  /* Every page of every list (`pages.ts`): a thread on page five is as much the change's as one on page one. */
  if (target.forge === 'gitlab') {
    const got = await everyPage(run, inlineThreadsCommand(target), JSON_BYTES)
    return got.ok ? readGitlabDiscussions(JSON.stringify(got.items)) : got
  }
  const [inline, reviews, comments, state] = await Promise.all([
    everyPage(run, inlineThreadsCommand(target), JSON_BYTES),
    everyPage(run, reviewsCommand(target), JSON_BYTES),
    everyPage(run, notesCommand(target), JSON_BYTES),
    /* A GraphQL read that failed leaves every thread's resolved state unsaid, not the threads unread. */
    readAllResolved(run, target),
  ])
  if (!inline.ok) return inline
  if (!reviews.ok) return reviews
  if (!comments.ok) return comments
  const found = readGithubInline(JSON.stringify(inline.items))
  if (!found.ok) return found
  const conversation = readGithubConversation(JSON.stringify(reviews.items), JSON.stringify(comments.items))
  if (!conversation.ok) return conversation
  const inlineThreads = found.value.map((thread) => {
    const known = state.get(thread.id.slice('gh-comment:'.length))
    if (!known) return thread
    return { ...thread, resolved: known.resolved, ...(known.outdated ? { outdated: true } : {}) }
  })
  return { ok: true, value: [...(conversation.value ? [conversation.value] : []), ...inlineThreads] }
}

/**
 * Every note on the change with an id, as `reconcile` and `markSent` read them. Only the first note
 * of an inline thread carries its file and lines: a draft point starts a thread, it never replies in
 * one. GitLab's notes are linked through the change's own URL, as a send links them.
 */
export function postedOf(found: readonly Thread[], changeUrl: string): Posted[] {
  const out: Posted[] = []
  for (const thread of found) {
    thread.notes.forEach((note, at) => {
      if (!note.id) return
      const url = note.url ?? (thread.id.startsWith('gl-') ? `${changeUrl}#note_${note.id}` : undefined)
      const first = at === 0 && thread.path
      out.push({ id: note.id, body: note.body, at: note.at, lines: first ? (thread.lines ?? []) : [], ...(first ? { path: thread.path } : {}), ...(url ? { url } : {}) })
    })
  }
  return out
}

/** The request that posts a reply to one thread, or `null` for a thread this module cannot answer. */
export function replyCommand(target: Target, thread: string, body: string): Run | null {
  if (!THREAD.test(thread) || !body.trim() || body.length > MAX_BODY) return null
  const [kind, id] = thread.split(':') as [string, string | undefined]
  if (target.forge === 'github') {
    if (kind === 'gh-comment') return post(target, `repos/${target.repo}/pulls/${target.number}/comments/${id}/replies`, { body })
    if (kind === 'gh-conversation') return post(target, `repos/${target.repo}/issues/${target.number}/comments`, { body })
    return null
  }
  if (kind === 'gl-discussion') return post(target, `${project(target)}/merge_requests/${target.number}/discussions/${id}/notes`, { body })
  return null
}

/** Post one reply. Where the forge put it, when it said. */
export async function postReply(run: Runner, target: Target, changeUrl: string, thread: string, body: string): Promise<Read<{ url?: string }>> {
  const command = replyCommand(target, thread, body)
  if (!command) return { ok: false, error: 'That thread is not one this app can answer on this tracker.' }
  const ran = await run({ ...command, maxBytes: 1_000_000 })
  if (!ran.ok) return failed(ran)
  const said = record(parse(ran.text))
  const url = typeof said?.html_url === 'string' ? said.html_url : typeof said?.id === 'number' ? `${changeUrl}#note_${said.id}` : undefined
  return { ok: true, value: url && /^https:\/\//.test(url) ? { url: url.slice(0, 600) } : {} }
}
