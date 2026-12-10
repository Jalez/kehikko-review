import type { Ask, FileHead } from '../diff/held.ts'

import { short, type Comment, type Proof } from '../../review/shape.ts'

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
}

export interface Apart {
  comment: Comment
  why: string
}

export interface Placed {
  /** By the file's place in the patch. */
  onFile: Map<number, Pinned>
  apart: Apart[]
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
): Placed {
  const onFile = new Map<number, Pinned>()
  const apart: Apart[] = []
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
    const pinned = onFile.get(file.at) ?? { comments: [], proofs: [] }
    pinned.comments.push(comment)
    onFile.set(file.at, pinned)
  }
  for (const pinned of onFile.values()) {
    const ids = new Set(pinned.comments.map((c) => c.id))
    pinned.proofs = proofs.filter((p) => p.point !== undefined && ids.has(p.point))
  }
  return { onFile, apart }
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
