import { ChevronRight } from 'lucide-react'
import { Fragment, memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { FILE_LINES } from '@/diff/budget'
import type { FileHead } from '@/diff/held'
import type { DiffLine, FileDiff } from '@/diff/parse'
import { cn } from '@/lib/utils'

import type { Thread } from '../../forge/threads.ts'
import type { Comment, Proof, ReplyDraft, Side } from '../../review/shape.ts'

import type { Pinned } from './placed.ts'
import type { Spot } from './where.ts'

/**
 * One file of the change, with its points under the lines they are on, as a tracker shows them.
 *
 * ## The drawing
 *
 * A header that is never conditional (path, status, both counts, for every file, open or closed: a
 * file that is absent looks exactly like a file that was not changed), a body that is its own
 * horizontal scroller, two gutters sized from the file's widest number, and a `+`/`-` in the text
 * so colour is never the only channel.
 *
 * ## The line numbers are where a point is written
 *
 * A point is anchored to a side and a line number, and the two gutters are exactly those drawn on
 * screen: press a number to write a point on that line, then shift-press another in the same column
 * to cover a range. A press, not a drag: these rows are in a horizontal scroller in a frame that is
 * itself dragged around a canvas, and a drag that sometimes selects and sometimes scrolls is worse
 * than a press that always does one thing.
 *
 * ## Drawn only when it must be
 *
 * The lines are asked of the parser when the file is first opened (`load`), not before. The whole
 * component is `memo`: its points come in as one object per file that stays the same object while
 * they do not change (`steady` in `placed.ts`), so a new point redraws its own file and no other.
 */

const STATUS: Record<FileDiff['status'], string> = {
  added: 'added',
  removed: 'deleted',
  renamed: 'renamed',
  modified: 'changed',
}

/** The lines being picked for a new point, in one column of one file. */
export interface Pick {
  /** Which file, by its place in the patch. */
  file: number
  side: Side
  start: number
  line: number
}

const on = (line: DiffLine, side: Side): number | null => (side === 'new' ? line.new : line.old)

type OnPick = (file: number, side: Side, line: number, extend: boolean) => void

function Gutter({ n, side, path, file, onPick }: { n: number | null; side: Side; path: string; file: number; onPick: OnPick | null }) {
  const shape = 'w-[var(--gutter-ch)] shrink-0 select-none pr-1 text-right text-gutter'
  /* Both gutters are always present, even when one is empty: a number that moves column with the
     kind of line is a number nobody can scan down. An empty one is not a button. */
  if (n === null || !onPick) return <span className={shape}>{n ?? ''}</span>
  return (
    <button
      type="button"
      className={cn(shape, 'cursor-pointer hover:bg-pick hover:text-foreground focus-visible:bg-pick focus-visible:outline-none')}
      aria-label={`Comment on ${side} line ${n} of ${path}`}
      title="Write a point on this line. Shift-press another line to cover a range."
      onClick={(event) => onPick(file, side, n, event.shiftKey)}
    >
      {n}
    </button>
  )
}

function Line({ line, path, file, picked, covered, located = false, onPick }: { line: DiffLine; path: string; file: number; picked: boolean; covered: boolean; located?: boolean; onPick: OnPick | null }) {
  /* A note — git's `\ No newline at end of file` — is neither side: no number, no wash, nothing to comment on. */
  const wash = picked ? 'bg-pick' : line.kind === 'add' ? 'bg-add' : line.kind === 'del' ? 'bg-del' : ''
  const mark = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : line.kind === 'note' ? '\\' : ' '
  const markTone = line.kind === 'add' ? 'text-add-mark' : line.kind === 'del' ? 'text-del-mark' : 'text-gutter'
  const pick = line.kind === 'note' ? null : onPick
  return (
    <div
      className={cn('diff-row', wash, covered && 'shadow-[inset_2px_0_0_0_var(--agent)]', located && 'outline outline-2 -outline-offset-2 outline-primary')}
      data-located={located ? 'yes' : undefined}
      data-line-old={line.old ?? undefined}
      data-line-new={line.new ?? undefined}
      data-picked={picked ? 'yes' : undefined}
      data-covered={covered ? 'yes' : undefined}
    >
      <Gutter n={line.old} side="old" path={path} file={file} onPick={pick} />
      <Gutter n={line.new} side="new" path={path} file={file} onPick={pick} />
      <span className={cn('w-[1.5ch] shrink-0 select-none', markTone)}>{mark}</span>
      <span className="pr-2">{line.text}</span>
    </div>
  )
}

/** Whether a line is one of the lines a point covers, in the point's own column. */
const covers = (comment: Comment, line: DiffLine): boolean => {
  /* A declined point's lines are not marked: it is out of the review. */
  if (line.kind === 'note' || comment.declined) return false
  const n = on(line, comment.side)
  return n !== null && n >= (comment.startLine ?? comment.line) && n <= comment.line
}

export const FileReview = memo(function FileReview({
  head,
  open,
  onToggle,
  load,
  pinned,
  pick,
  onPick,
  composer,
  renderCard,
  renderThread,
  autoApproved: _autoApproved = false,
  spot = null,
}: {
  /** Lines another module pointed at in this file, to be marked and scrolled to. */
  spot?: Spot | null
  /** Auto-approve is on: every agent card says so, so the switch redraws every file. */
  autoApproved?: boolean
  head: FileHead
  open: boolean
  onToggle(file: number): void
  /** This file's lines, asked when it is first opened. */
  load(at: number): Promise<FileDiff>
  /** The points on this file and their evidence; the same object while they do not change. */
  pinned: Pinned | undefined
  /** The lines being picked in this file, or null. */
  pick: Pick | null
  /** Null when points cannot be written (no project to keep them in). */
  onPick: OnPick | null
  /** The box for the point being written, drawn under the last picked line. */
  composer: ReactNode
  renderCard(comment: Comment, proofs: Proof[]): ReactNode
  /** A tracker's thread, with the replies to it. */
  renderThread(thread: Thread, replies: ReplyDraft[]): ReactNode
}) {
  const comments = pinned?.comments ?? NONE
  const threads = pinned?.threads ?? NO_THREADS
  const repliesTo = (thread: Thread) => (pinned?.replies ?? []).filter((r) => r.thread === thread.id)
  const [file, setFile] = useState<FileDiff | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  useEffect(() => {
    if (!open || file) return
    let live = true
    setFailed(null)
    load(head.at)
      .then((got) => live && setFile(got))
      .catch((e: unknown) => live && setFailed(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [open, file, load, head.at, round])

  /* A file with points on it is drawn whole: a point that is there and not on screen looks lost. */
  const [shown, setShown] = useState(FILE_LINES)
  const whole = comments.length > 0 || threads.length > 0 || pick !== null || spot !== null
  /* Scrolled to whenever somebody points (a repeat included), once its lines are drawn. */
  const box = useRef<HTMLDetailsElement | null>(null)
  useEffect(() => {
    if (!spot || !file) return
    ;(box.current?.querySelector('[data-located="yes"]') ?? box.current)?.scrollIntoView({ block: 'center', behavior: 'auto' })
  }, [spot?.at, spot?.from, spot?.to, spot?.side, file]) // eslint-disable-line react-hooks/exhaustive-deps
  const located = (line: DiffLine): boolean => {
    if (!spot || line.kind === 'note') return false
    const n = on(line, spot.side)
    return n !== null && n >= spot.from && n <= spot.to
  }

  const rows: ({ at: 'hunk'; header: string } | { at: 'line'; line: DiffLine })[] = []
  let cut = 0
  if (file) {
    let counted = 0
    for (const hunk of file.hunks) {
      if (!whole && counted >= shown) {
        cut += hunk.lines.length
        continue
      }
      rows.push({ at: 'hunk', header: hunk.header })
      for (const line of hunk.lines) {
        if (!whole && counted >= shown) {
          cut += 1
          continue
        }
        rows.push({ at: 'line', line })
        counted += 1
      }
    }
  }

  const drafts = comments.filter((c) => !c.sent && !c.declined).length
  const printed = (side: Side, n: number | undefined) => file !== null && file.hunks.some((h) => h.lines.some((l) => l.kind !== 'note' && on(l, side) === n))
  const lost = file ? comments.filter((c) => !printed(c.side, c.line)) : NONE
  const lostThreads = file ? threads.filter((t) => !printed(t.side ?? 'new', t.line)) : NO_THREADS
  const open_ = threads.filter((t) => !t.resolved).length

  return (
    <details
      ref={box}
      open={open}
      onToggle={(e) => {
        /* Guarded: `<details>` fires `toggle` on its first render when `open` is set, and an
           unguarded handler would close every file the plan opened. */
        if ((e.currentTarget as HTMLDetailsElement).open !== open) onToggle(head.at)
      }}
      className="min-w-0 rounded-md border bg-card"
      data-file={head.path}
      data-open={open ? 'yes' : 'no'}
    >
      {/* A flex row whose middle part carries `min-w-0`: without it the path — one unbroken
          string — sizes the row, and the whole page scrolls sideways. */}
      <summary className="flex cursor-pointer list-none flex-wrap items-start gap-1 px-2 py-1 text-[0.7rem] leading-4 hover:bg-accent marker:content-['']">
        <ChevronRight aria-hidden="true" className={cn('mt-0.5 size-3 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
        {/* At least eight rem before the counts give way: in a narrow frame they wrap under the
            path rather than squeeze it into a column of letters. */}
        <span className="min-w-0 flex-1 basis-32">
          <span className="font-mono [overflow-wrap:anywhere]">{head.path}</span>
          {head.from ? <span className="text-muted-foreground [overflow-wrap:anywhere]"> ← {head.from}</span> : null}
          <span className="ml-1 whitespace-nowrap text-muted-foreground">
            {STATUS[head.status]}
            {head.binary ? ', binary' : ''}
          </span>
        </span>
        <span className="flex shrink-0 flex-wrap items-center justify-end gap-1 whitespace-nowrap">
          {/* Where the points are is visible on a CLOSED file too, in words. */}
          {comments.length ? (
            <span className="rounded-sm bg-pick px-1" data-testid="file-comments">
              {drafts ? `${drafts} ${drafts === 1 ? 'draft' : 'drafts'}` : `${comments.length} sent`}
            </span>
          ) : null}
          {open_ ? (
            <span className="rounded-sm border border-dashed px-1" data-testid="file-threads">
              {open_} {open_ === 1 ? 'thread' : 'threads'}
            </span>
          ) : null}
          {head.added || head.removed ? (
            /* The sign is in each count, not only its colour. */
            <>
              <span className="rounded-sm bg-add px-1 text-add-mark">+{head.added}</span>
              <span className="rounded-sm bg-del px-1 text-del-mark">−{head.removed}</span>
            </>
          ) : null}
        </span>
      </summary>

      {!open ? null : head.binary ? (
        <p className="border-t px-2 py-1 text-[0.7rem] leading-4 text-muted-foreground">
          Git says this file is binary and printed no lines for it, so there is no line to write a point on. It was {STATUS[head.status]}; say what you
          think of it in the summary.
        </p>
      ) : head.lines === 0 ? (
        <p className="border-t px-2 py-1 text-[0.7rem] leading-4 text-muted-foreground">
          {head.status === 'renamed'
            ? 'Renamed, with no change to its contents — so there is no line here to write a point on.'
            : 'The diff names this file and prints no lines for it. That is usually a mode change, an empty file, or one the tracker found too large to print.'}
        </p>
      ) : failed ? (
        <p role="alert" className="border-t px-2 py-1 text-[0.7rem] leading-4">
          {failed}{' '}
          <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[0.7rem]" onClick={() => setRound((n) => n + 1)}>
            Try again
          </Button>
        </p>
      ) : !file ? (
        <p className="border-t px-2 py-1 text-[0.7rem] leading-4 text-muted-foreground">Reading its lines…</p>
      ) : (
        <div
          className="diff-scroll border-t font-mono text-[0.65rem] leading-[1.35]"
          /* One width for every gutter in this file, from its own widest number plus a space. */
          style={{ '--gutter-ch': `${head.widest + 1}ch` } as CSSProperties}
        >
          {rows.map((row, at) => {
            if (row.at === 'hunk') {
              return (
                <div key={at} className="diff-row bg-muted px-1 text-muted-foreground">
                  {row.header}
                </div>
              )
            }
            const { line } = row
            const n = pick ? on(line, pick.side) : null
            const picked = pick !== null && n !== null && line.kind !== 'note' && n >= pick.start && n <= pick.line
            /* A point is drawn under the line it is on: the row whose number in the point's own
               column is the point's (last) line. */
            const here = line.kind === 'note' ? NONE : comments.filter((c) => on(line, c.side) === c.line)
            const talk = line.kind === 'note' ? NO_THREADS : threads.filter((t) => on(line, t.side ?? 'new') === t.line)
            const composing = picked && n === pick!.line
            return (
              <Fragment key={at}>
                <Line
                  line={line}
                  path={head.path}
                  file={head.at}
                  picked={picked}
                  covered={!picked && comments.some((c) => covers(c, line))}
                  located={located(line)}
                  onPick={onPick}
                />
                {here.length || talk.length || composing ? (
                  <div className="diff-inset flex flex-col gap-1 border-y bg-background px-1 py-1">
                    {talk.map((thread) => (
                      <Fragment key={thread.id}>{renderThread(thread, repliesTo(thread))}</Fragment>
                    ))}
                    {here.map((comment) => (
                      <Fragment key={comment.id}>{renderCard(comment, pinned!.proofs)}</Fragment>
                    ))}
                    {composing ? composer : null}
                  </div>
                ) : null}
              </Fragment>
            )
          })}
        </div>
      )}

      {open && file && (lost.length || lostThreads.length) ? (
        /* A point on a line this diff does not print (the review file was edited by hand, or the
           tracker printed less than when it was written): under the file, never dropped. */
        <div className="flex flex-col gap-1 border-t bg-background px-1 py-1" data-testid="off-lines">
          <p className="px-1 text-[0.7rem] leading-4 text-muted-foreground">Not on a line this diff prints:</p>
          {lostThreads.map((thread) => (
            <Fragment key={thread.id}>{renderThread(thread, repliesTo(thread))}</Fragment>
          ))}
          {lost.map((comment) => (
            <Fragment key={comment.id}>{renderCard(comment, pinned!.proofs)}</Fragment>
          ))}
        </div>
      ) : null}

      {open && cut > 0 ? (
        /* The count is exact: a truncation a reader can undo, not one to take on trust. */
        <div className="border-t px-2 py-1 text-[0.7rem] leading-4">
          <span className="text-muted-foreground">
            {cut} more {cut === 1 ? 'line' : 'lines'} in this file are not drawn yet.{' '}
          </span>
          <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[0.7rem]" onClick={() => setShown((was) => was + FILE_LINES)}>
            Draw {Math.min(cut, FILE_LINES)} more
          </Button>
        </div>
      ) : null}
    </details>
  )
})

const NONE: Comment[] = []
const NO_THREADS: Thread[] = []
