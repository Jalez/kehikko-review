import type { Ask, FileHead } from '../diff/held.ts'

import type { Thread } from '../../forge/threads.ts'
import { short, type Comment, type Proof, type ReplyDraft } from '../../review/shape.ts'

/**
 * Which points sit on a line of the diff on screen, and which do not — pure, so the rule is a table
 * in a test.
 *
 * The diff on screen is the whole change at its head. A point sits under its line when:
 *
 * - it was written in that diff (the whole change, at this head) — it was checked against exactly
 *   these lines when it was written; or
 * - it was written in the whole change at an older head, and its lines in this diff still say
 *   exactly what it quoted (`stillSays`, asked of the parser off the page's thread).
 *
 * Every other point is listed apart, with the reason in words: written on one commit's own diff,
 * written against an older head whose lines have changed since, on a file this diff no longer has.
 * A point is never moved and never hidden: the list apart is folded, not dropped.
 */

/** The points and their evidence on one file: what one file's drawing depends on, and nothing else. */
export interface Pinned {
  comments: Comment[]
  proofs: Proof[]
  /** Threads other people started on the tracker, on this file's lines. */
  threads: Thread[]
  /** The replies drafted or posted to those threads. */
  replies: ReplyDraft[]
}

export interface Apart {
  comment: Comment
  why: string
}

export interface ThreadApart {
  thread: Thread
  why: string
}

export interface Placed {
  /** By the file's place in the patch. */
  onFile: Map<number, Pinned>
  apart: Apart[]
  /** Threads on a file and line this diff does not show now. */
  threadsApart: ThreadApart[]
  /** Threads on the change as a whole: the conversation. */
  conversation: Thread[]
}

/**
 * Where a tracker's thread sits: on its line when the tracker says that line is in the diff at this
 * head (GitHub's `line`, null once outdated; GitLab's position counted at this head). Otherwise it
 * is listed apart, with the reason; a thread with no file is the conversation.
 */
function placeThread(thread: Thread, index: readonly FileHead[], head: string): { at: number } | { why: string } | null {
  if (!thread.path) return null
  const file = fileFor(index, { path: thread.path })
  if (!file) return { why: `On ${thread.path}, which is not in the diff of the change at ${short(head)}.` }
  if (thread.outdated || thread.line === undefined) return { why: 'On a line of an older version of the change: the tracker says it is outdated.' }
  if (thread.commit !== undefined && thread.commit !== head) return { why: `Written on ${short(thread.commit)}, an older version of the change; its line may have moved since.` }
  return { at: file.at }
}

/** The file a point is on, by the path it names — its new path, or its old one on a renamed file. */
export function fileFor(index: readonly FileHead[], comment: Pick<Comment, 'path' | 'oldPath'>): FileHead | null {
  return (
    index.find((f) => f.path === comment.path) ??
    index.find((f) => f.from !== undefined && (f.from === comment.path || f.from === comment.oldPath)) ??
    null
  )
}

/** The points written against an older head, as questions for the parser: do their lines still say this? */
export function asksOf(comments: readonly Comment[], head: string): { ids: string[]; asks: Ask[] } {
  const ids: string[] = []
  const asks: Ask[] = []
  for (const c of comments) {
    if (c.view !== 'all' || c.commit === head) continue
    ids.push(c.id)
    asks.push({ path: c.path, side: c.side, start: c.startLine ?? c.line, line: c.line, quote: c.quote })
  }
  return { ids, asks }
}

export function place(
  comments: readonly Comment[],
  proofs: readonly Proof[],
  index: readonly FileHead[],
  head: string,
  /** What the parser said of the older-head points, by id. Not asked yet is not on a line yet. */
  still: ReadonlyMap<string, boolean>,
  threads: readonly Thread[] = [],
  replies: readonly ReplyDraft[] = [],
): Placed {
  const onFile = new Map<number, Pinned>()
  const apart: Apart[] = []
  const threadsApart: ThreadApart[] = []
  const conversation: Thread[] = []
  const blank = (): Pinned => ({ comments: [], proofs: [], threads: [], replies: [] })
  for (const thread of threads) {
    const where = placeThread(thread, index, head)
    if (!where) conversation.push(thread)
    else if ('why' in where) threadsApart.push({ thread, why: where.why })
    else {
      const pinned = onFile.get(where.at) ?? blank()
      pinned.threads.push(thread)
      pinned.replies.push(...replies.filter((r) => r.thread === thread.id))
      onFile.set(where.at, pinned)
    }
  }
  for (const comment of comments) {
    if (comment.view === 'commit') {
      apart.push({
        comment,
        why: `Written on commit ${short(comment.commit)}’s own diff, where its line numbers count. This is the whole change, so it is listed here instead of on a line.`,
      })
      continue
    }
    const file = fileFor(index, comment)
    if (!file) {
      apart.push({ comment, why: `${comment.path} is not in the diff of the change at ${short(head)}.` })
      continue
    }
    if (comment.commit !== head && still.get(comment.id) !== true) {
      apart.push({
        comment,
        why: still.has(comment.id)
          ? `Written against ${short(comment.commit)}, an older head, and those lines have changed since. It is not moved; it is sent against the commit it was written on.`
          : `Written against ${short(comment.commit)}, an older head: checking whether its lines still say the same.`,
      })
      continue
    }
    const pinned = onFile.get(file.at) ?? blank()
    pinned.comments.push(comment)
    onFile.set(file.at, pinned)
  }
  for (const pinned of onFile.values()) {
    const ids = new Set(pinned.comments.map((c) => c.id))
    pinned.proofs = proofs.filter((p) => p.point !== undefined && ids.has(p.point))
  }
  return { onFile, apart, threadsApart, conversation }
}

const signature = (pinned: Pinned): string => JSON.stringify(pinned)

/**
 * The same objects as last time for every file whose points did not change, so that a file whose
 * drawing depends only on its own points is drawn again only when they change: a new point redraws
 * its own file and no other. Every re-read of the review is a fresh parse of the file, so without
 * this every point would be a new object every time.
 */
export function steady(was: ReadonlyMap<number, Pinned> | null, now: Map<number, Pinned>): Map<number, Pinned> {
  if (!was) return now
  const kept = new Map<number, Pinned>()
  for (const [at, pinned] of now) {
    const before = was.get(at)
    kept.set(at, before && signature(before) === signature(pinned) ? before : pinned)
  }
  return kept
}
