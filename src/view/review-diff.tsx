import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { plan } from '@/diff/budget'
import type { PatchHandle } from '@/diff/patch'

import type { Thread } from '../../forge/threads.ts'
import type { Comment, Proof, ReplyDraft, Side } from '../../review/shape.ts'

import { Composer } from './comment.tsx'
import { FileReview, type Pick } from './file-review.tsx'
import { asksOf, fileFor, place, steady, type Pinned } from './placed.ts'
import { placeLabel, type Place, type Spot } from './where.ts'

/**
 * The change's diff with the review's points in it: every file listed, each point under its line,
 * and a new point written by pressing a line number. Points that are not on a line of this diff are
 * listed after it, folded, each with the reason (`placed.ts`).
 */
export function ReviewDiff({
  handle,
  head,
  comments,
  proofs,
  canWrite,
  asked,
  onAsked,
  onAdd,
  renderCard,
  threads = NO_THREADS,
  replies = NO_REPLIES,
  renderThread,
  autoApproved = false,
  spot = null,
}: {
  /** Lines another module pointed at to be shown: their file opens, they are marked and scrolled to. */
  spot?: Spot | null
  /** Auto-approve is on for this change (it changes what every agent card says). */
  autoApproved?: boolean
  handle: PatchHandle
  /** The head the diff is of. */
  head: string
  comments: readonly Comment[]
  proofs: readonly Proof[]
  /** Whether points can be written: there is a project to keep them in. */
  canWrite: boolean
  /** A place somebody asked for a point at (`context.location`, intent `comment`). */
  asked: Place | null
  onAsked(): void
  onAdd(place: Place, body: string): Promise<void>
  /** One point's card. Stable: the same function for the life of the review. */
  renderCard(comment: Comment, proofs: Proof[], why: string | null): ReactNode
  /** The threads the change has on the tracker, and the replies drafted or posted to them. */
  threads?: readonly Thread[]
  replies?: readonly ReplyDraft[]
  /** One thread's card. Stable, as `renderCard` is. */
  renderThread(thread: Thread, replies: ReplyDraft[], why: string | null): ReactNode
}) {
  /* ---- which older-head points still say what they quoted: asked of the parser, off the page's thread ---- */
  const { ids, asks } = useMemo(() => asksOf(comments, head), [comments, head])
  const asksKey = JSON.stringify(asks)
  const [still, setStill] = useState<ReadonlyMap<string, boolean>>(new Map())
  useEffect(() => {
    if (!ids.length) return
    let live = true
    handle
      .check(asks)
      .then((said) => live && setStill(new Map(ids.map((id, at) => [id, said[at] === true]))))
      .catch(() => live && setStill(new Map(ids.map((id) => [id, false]))))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is everything the asks say
  }, [handle, asksKey])

  /* ---- where every point is; the same object per file while its points do not change ---- */
  const was = useRef<Map<number, Pinned> | null>(null)
  const placed = useMemo(() => place(comments, proofs, handle.index, head, still, threads, replies), [comments, proofs, handle.index, head, still, threads, replies])
  const onFile = useMemo(() => steady(was.current, placed.onFile), [placed])
  was.current = onFile

  /* ---- which files are open: the plan, with every file that has points, under what the reader pressed ---- */
  const pinnedKey = [...onFile.keys()].sort((a, b) => a - b).join(',')
  const opening = useMemo(() => plan(handle.index, new Set(onFile.keys())), [handle.index, pinnedKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const [moved, setMoved] = useState<Record<number, boolean>>({})
  const openingRef = useRef(opening)
  openingRef.current = opening
  const onToggle = useCallback((at: number) => setMoved((m) => ({ ...m, [at]: !(m[at] ?? openingRef.current.open.has(at)) })), [])

  /* ---- "show here": the file pointed at opens, every time it is pointed at (`at`) ---- */
  const spotted = spot ? (fileFor(handle.index, { path: spot.path })?.at ?? -1) : -1
  useEffect(() => {
    if (spotted >= 0) setMoved((m) => (m[spotted] === true ? m : { ...m, [spotted]: true }))
  }, [spotted, spot?.at])

  /* ---- picking lines for a new point ---- */
  const [pick, setPick] = useState<Pick | null>(null)
  const fromAsk = useRef(false)
  const onPick = useCallback((file: number, side: Side, line: number, extend: boolean) => {
    fromAsk.current = false
    setPick((was) =>
      /* Shift extends a pick in the same column of the same file, either way. */
      extend && was && was.file === file && was.side === side
        ? { file, side, start: Math.min(was.start, line), line: Math.max(was.line, line) }
        : { file, side, start: line, line },
    )
  }, [])

  /* A place somebody asked for a point at, in another module: opened here, under its line. */
  const [notHere, setNotHere] = useState<string | null>(null)
  const told = useRef(onAsked)
  told.current = onAsked
  useEffect(() => {
    if (!asked) return
    const file = fileFor(handle.index, { path: asked.path })
    if (!file) {
      setNotHere(`${placeLabel(asked)} was asked for, and ${asked.path} is not in this diff.`)
      told.current()
      return
    }
    setNotHere(null)
    fromAsk.current = true
    setMoved((m) => ({ ...m, [file.at]: true }))
    setPick({ file: file.at, side: asked.side, start: asked.start, line: asked.line })
  }, [asked, handle.index])

  const done = () => {
    setPick(null)
    if (fromAsk.current) told.current()
    fromAsk.current = false
  }
  const picked = pick ? handle.index[pick.file] : undefined
  const at: Place | null = pick && picked ? { path: picked.path, side: pick.side, start: pick.start, line: pick.line } : null
  const target = at ? `new:${at.side}:${at.start}:${at.line}:${at.path}` : ''
  const composer = at ? (
    <div className="min-w-0" data-testid="new-point" data-place={placeLabel(at)}>
      <Composer
        key={target}
        label={`New point at ${placeLabel(at)}`}
        saveLabel="Add to review"
        held={{ target, aim: `a new point at ${placeLabel(at)}` }}
        onCancel={done}
        onSave={(body) => onAdd(at, body).then(done)}
      />
    </div>
  ) : null

  const cards = useCallback((comment: Comment, own: Proof[]) => renderCard(comment, own, null), [renderCard])
  const talks = useCallback((thread: Thread, own: ReplyDraft[]) => renderThread(thread, own, null), [renderThread])
  const repliesOf = (thread: Thread) => replies.filter((r) => r.thread === thread.id)
  const apartCount = placed.apart.length + placed.threadsApart.length
  const talkCount = placed.conversation.reduce((n, t) => n + t.notes.length, 0)

  const drafts = comments.filter((c) => !c.sent && !c.declined).length
  const sent = comments.length - drafts
  const added = handle.index.reduce((n, f) => n + f.added, 0)
  const removed = handle.index.reduce((n, f) => n + f.removed, 0)

  return (
    <section className="flex min-w-0 flex-col gap-1" aria-label="The change and its points">
      <p className="flex flex-wrap items-center gap-1 text-[0.7rem] leading-4 text-muted-foreground" data-testid="diff-sum">
        <span>
          {handle.index.length} {handle.index.length === 1 ? 'file' : 'files'}
        </span>
        <span className="rounded-sm bg-add px-1 text-add-mark">+{added}</span>
        <span className="rounded-sm bg-del px-1 text-del-mark">−{removed}</span>
        {canWrite ? (
          <span>
            · {drafts} draft {drafts === 1 ? 'point' : 'points'}
            {sent ? `, ${sent} sent` : ''}
          </span>
        ) : null}
      </p>
      {canWrite ? (
        <p className="text-[0.7rem] leading-4 text-muted-foreground">Press a line number to write a point there; shift-press a second for a range.</p>
      ) : null}
      {opening.closed ? (
        <p className="text-[0.7rem] leading-4 text-muted-foreground">
          {`${opening.closed} ${opening.closed === 1 ? 'file is' : 'files are'} closed to start with, holding ${opening.heldBack} lines. Open any of them below; nothing is missing from this list.`}
        </p>
      ) : null}
      {handle.truncated ? (
        <p className="rounded-md border border-del-mark/50 bg-del px-2 py-1 text-[0.7rem] leading-4">
          This diff was longer than this app reads into memory and was cut off part-way. Every file below is real, and there may be files after them that
          never arrived.
        </p>
      ) : null}
      {notHere ? <p className="text-[0.7rem] leading-4 text-muted-foreground">{notHere}</p> : null}
      {!handle.index.length ? (
        <p className="text-[0.7rem] leading-4 text-muted-foreground">The tracker answered with an empty diff: the change has no commits against its base yet.</p>
      ) : null}

      {handle.index.map((file) => (
        <FileReview
          key={file.at}
          head={file}
          open={moved[file.at] ?? opening.open.has(file.at)}
          onToggle={onToggle}
          load={handle.file}
          pinned={onFile.get(file.at)}
          pick={pick && pick.file === file.at ? pick : null}
          onPick={canWrite ? onPick : null}
          composer={pick && pick.file === file.at ? composer : null}
          renderCard={cards}
          renderThread={talks}
          autoApproved={autoApproved}
          spot={spotted === file.at ? spot : null}
        />
      ))}

      {apartCount ? (
        <details className="min-w-0 rounded-md border bg-card px-2 py-1 text-[0.7rem] leading-4" data-testid="apart">
          <summary className="cursor-pointer text-muted-foreground">
            {apartCount}{' '}
            {placed.threadsApart.length === 0
              ? apartCount === 1 ? 'point is' : 'points are'
              : placed.apart.length === 0
                ? apartCount === 1 ? 'thread is' : 'threads are'
                : 'points and threads are'}{' '}
            not on a line of this diff
          </summary>
          <ul className="flex min-w-0 flex-col gap-1.5 pt-1">
            {placed.threadsApart.map(({ thread, why }) => (
              <li key={thread.id} className="min-w-0">
                {renderThread(thread, repliesOf(thread), why)}
              </li>
            ))}
            {placed.apart.map(({ comment, why }) => (
              <li key={comment.id} className="min-w-0">
                {renderCard(
                  comment,
                  proofs.filter((p) => p.point === comment.id),
                  why,
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {placed.conversation.length ? (
        <details className="min-w-0 rounded-md border bg-card px-2 py-1 text-[0.7rem] leading-4" data-testid="conversation" open={placed.conversation.some((t) => !t.resolved && repliesOf(t).some((r) => !r.sent))}>
          <summary className="cursor-pointer text-muted-foreground">
            The conversation — {talkCount} {talkCount === 1 ? 'comment' : 'comments'} on the change as a whole
          </summary>
          <ul className="flex min-w-0 flex-col gap-1.5 pt-1">
            {placed.conversation.map((thread) => (
              <li key={thread.id} className="min-w-0">
                {renderThread(thread, repliesOf(thread), null)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}

const NO_THREADS: Thread[] = []
const NO_REPLIES: ReplyDraft[] = []
