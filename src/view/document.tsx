import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { PatchHandle } from '@/diff/patch'
import type { Confirmed } from '@/wire/api'

import { personMaySend, proposalBody, replyMaySend } from '../../review/draft.ts'
import type { Report } from '../../review/send.ts'
import { MAX_SUMMARY, short, type Comment, type Draft, type Proof, type Proposal, type ReplyDraft, type Verdict } from '../../review/shape.ts'

import { PointCard, SMALL } from './comment.tsx'
import { EvidenceList, type EvidenceAccess } from './evidence.tsx'
import { useHolding } from './holding.ts'
import { Replies } from './replies.tsx'
import { ThreadCard, type ThreadActions } from './thread.tsx'
import type { Thread } from '../../forge/threads.ts'
import { ReviewDiff } from './review-diff.tsx'
import { codeLabel, type Place, type Spot } from './where.ts'

/**
 * The review, as one container: what a person reads top to bottom and sends once.
 *
 * 1. **Verdict and summary**, with a review run's proposal beside them ("To get this approved:"),
 *    then **Send review**: two presses, the first showing exactly what would be posted.
 * 2. **The diff**, every file of the change, with each point under the line it is on, as a tracker
 *    shows it: an agent's with Approve, Edit and Remove, the person's own with Edit and Remove, a
 *    sent one with Mark resolved. A line number pressed (shift-pressed for a range) opens a new
 *    point there. Points not on a line of this diff are folded after it, each with the reason.
 * 3. **Evidence**: screenshots, run logs and test output kept beside the review.
 * 4. **Replies** whose thread is not drawn. Every other reply sits under its thread, and all go
 *    out with the review, on Send.
 *
 * The file behind it is `.kehikot/review/<key>.md`; this page is how a person reads and changes it.
 *
 * ## Only what the person decided is sent
 *
 * An agent's point is a draft until the person approves it (Approve, or by editing its words). The
 * send posts the person's own points and the ones they approved, and says how many agent points
 * stay behind.
 * The ids, verdict and summary shown are sent along and the server refuses if the review has changed
 * since (`send` in doors.ts), so what was read is what goes out.
 */

const VERDICT_WORD: Record<Verdict, string> = { comment: 'Comment', approve: 'Approve', 'request-changes': 'Request changes' }

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The diff the points are drawn in: being read, failed (in the tracker's words), or held. */
export type DiffState = { at: 'loading' } | { at: 'error'; error: string } | { at: 'ok'; value: PatchHandle }

export interface DocumentActions {
  onLocate(comment: Comment): Promise<string | null>
  onAddPoint(place: Place, body: string): Promise<void>
  onReword(id: string, body: string): Promise<void>
  onDrop(id: string): Promise<void>
  onKeep(id: string): Promise<void>
  /** Decline an agent's point (a reason, or none), and take it back. */
  onDecline(id: string, reason?: string): Promise<void>
  onUndecline(id: string): Promise<void>
  /** Switch auto-approve on or off for this change. */
  onAutoApprove(on: boolean): Promise<void>
  onResolve(id: string, resolved: boolean): Promise<void>
  onDropEvidence(id: string): Promise<void>
  onSummary(summary: string): Promise<void>
  onVerdict(verdict: Verdict): Promise<void>
  /** The confirmation has opened: the moment to find out whose login this is. */
  onConfirming(): void
  onSend(confirmed: Confirmed): Promise<Report>
  /** The person takes a review run's proposed summary or verdict. Absent, the proposal is shown and cannot be taken. */
  onTake?(which: 'summary' | 'verdict', run: string): Promise<void>
  onReplyReword(id: string, body: string, todo: string): Promise<void>
  onReplyDrop(id: string): Promise<void>
  /** The person approves an agent's reply as it is. */
  onReplyKeep(id: string): Promise<void>
  /** The person drafts a reply to a thread on the tracker. */
  onDraftReply(thread: string, body: string): Promise<void>
}

export function ReviewDocument({
  draft,
  head,
  commits,
  tracker,
  refName,
  login,
  access,
  diff,
  onDiffAgain,
  threads = null,
  spot = null,
  asked,
  onAsked,
  actions,
}: {
  draft: Draft
  /** The change's head now. A whole-change point written at another head is marked. */
  head: string
  /** The change's commits now. A commit's point whose commit has gone is marked. */
  commits: readonly string[]
  tracker: 'GitHub' | 'GitLab'
  refName: string
  /** Whose login it would go out under, when known. */
  login: string | null
  access: EvidenceAccess
  /** The diff of the whole change at `head`. */
  diff: DiffState
  onDiffAgain(): void
  /** The threads the change has on the tracker, once read; null while they are not. */
  threads?: readonly Thread[] | null
  /** Lines another module pointed at to be shown: their file opens, they are marked and scrolled to. */
  spot?: Spot | null
  /** A place somebody asked for a comment at (`context.location`, intent `comment`). */
  asked: Place | null
  /** The new point at `asked` was saved or cancelled. */
  onAsked(): void
  actions: DocumentActions
}) {
  /*
   * The summary is saved when the box is left, so words typed and not yet left are only here — and
   * a page that reloads under them (it does, when it finds it is older than its server) would lose
   * them. They are held as they are typed (`holding.ts`) and come back in the box, still counted as
   * unsaved, so the next blur or Send saves them.
   */
  const holding = useHolding()
  const heldSummary = useRef(holding.read('summary')).current
  const [summaryFrom, setSummaryFrom] = useState<string | null>(heldSummary?.base ?? null)
  const [summary, setSummary] = useState(heldSummary?.text ?? draft.summary)
  /* Whether the box holds words the server has not got yet. While it does, a re-read of the review
     (the slow interval, an agent's write) must not replace what the person is in the middle of typing. */
  const dirty = useRef(heldSummary !== null)
  useEffect(() => {
    if (!dirty.current) setSummary(draft.summary)
  }, [draft.summary])

  const [confirming, setConfirming] = useState<Confirmed | null>(null)
  const [sending, setSending] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)

  const waiting = draft.comments.filter((c) => !c.sent && !c.declined)
  const sendable = draft.comments.filter((c) => personMaySend(c, draft))
  const notKept = waiting.length - sendable.length
  const cli = tracker === 'GitHub' ? 'gh' : 'glab'
  const labels = new Map(draft.comments.map((c) => [c.id, codeLabel(c)]))

  const staleness = (comment: Comment, head: string, commits: readonly string[]): string | null => {
    if (comment.sent) return null
    if (comment.view === 'all' && comment.commit !== head) {
      return `Written against ${short(comment.commit)}, an older head: the change has been pushed to since. It is not moved; it will be sent against the commit it was written on.`
    }
    if (comment.view === 'commit' && !commits.includes(comment.commit)) {
      return `Written on commit ${short(comment.commit)}, which is no longer one of this change’s commits. The tracker may not be able to place it, and it would then go into the summary as text.`
    }
    return null
  }

  const saveSummary = async () => {
    if (!dirty.current) return
    await actions.onSummary(summary)
    dirty.current = false
    holding.keep('summary', null)
    setSummaryFrom(null)
  }

  const begin = () => {
    setError(null)
    setReport(null)
    /* The summary is saved first, so that the review the server compares the confirmation against is the one on screen. */
    saveSummary()
      .then(() => {
        const replies = draft.replies.filter((r) => replyMaySend(r, draft)).map((r) => ({ id: r.id, body: r.body }))
        const review = sendable.length > 0 || summary.trim() !== '' || (draft.verdict !== null && draft.verdict !== 'comment')
        if (!draft.verdict && (review || !replies.length)) return setError('Choose a verdict first: Comment, Approve or Request changes.')
        setConfirming({ ids: sendable.map((c) => c.id), verdict: draft.verdict, summary, replies })
        actions.onConfirming()
      })
      .catch((e: unknown) => setError(say(e)))
  }

  const post = () => {
    if (!confirming || sending) return
    setSending(true)
    setError(null)
    actions
      .onSend(confirming)
      .then((made) => {
        setReport(made)
        setConfirming(null)
      })
      .catch((e: unknown) => {
        setError(say(e))
        setConfirming(null)
      })
      .finally(() => setSending(false))
  }

  const byAgent = confirming ? sendable.filter((c) => confirming.ids.includes(c.id) && c.by === 'agent').length : 0
  const repliesReady = draft.replies.filter((r) => replyMaySend(r, draft))
  const repliesWaiting = draft.replies.filter((r) => !r.sent && !replyMaySend(r, draft)).length
  const nothing = !sendable.length && !repliesReady.length && !summary.trim() && (!draft.verdict || draft.verdict === 'comment')

  /*
   * One point's card, drawn by the file it sits in. The same function for the life of the review
   * (what it calls is read through refs at the press), so a file whose points did not change is not
   * drawn again because something else on the page did.
   */
  const now = useRef({ actions, access, head, commits, auto: Boolean(draft.autoApprove) })
  now.current = { actions, access, head, commits, auto: Boolean(draft.autoApprove) }
  const renderCard = useCallback((comment: Comment, proofs: Proof[], why: string | null): ReactNode => {
    const { access: files, head: at, commits: listed } = now.current
    return (
      <PointCard
        comment={comment}
        stale={why ?? staleness(comment, at, listed)}
        quoted={why !== null}
        evidence={proofs.length ? <EvidenceList proofs={proofs} access={files} small /> : null}
        onLocate={() => now.current.actions.onLocate(comment)}
        onReword={(id, body) => now.current.actions.onReword(id, body)}
        onDrop={(id) => now.current.actions.onDrop(id)}
        onKeep={(id) => now.current.actions.onKeep(id)}
        onDecline={(id, reason) => now.current.actions.onDecline(id, reason)}
        onUndecline={(id) => now.current.actions.onUndecline(id)}
        autoApproved={now.current.auto}
        onResolve={(id, resolved) => now.current.actions.onResolve(id, resolved)}
      />
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read through `now` at the press
  }, [])

  /* A thread somebody else started on the tracker, and the replies to it. Stable, as `renderCard` is. */
  const threadActions: ThreadActions = {
    onDraftReply: (thread, body) => now.current.actions.onDraftReply(thread, body),
    onReword: (id, body, todo) => now.current.actions.onReplyReword(id, body, todo),
    onDrop: (id) => now.current.actions.onReplyDrop(id),
    onKeep: (id) => now.current.actions.onReplyKeep(id),
  }
  const acts = useRef(threadActions).current
  const renderThread = useCallback(
    (thread: Thread, replies: ReplyDraft[], why: string | null): ReactNode => <ThreadCard thread={thread} replies={replies} tracker={tracker} why={why} actions={acts} />,
    [tracker, acts],
  )

  return (
    <article className="flex min-w-0 flex-col gap-3 text-[0.7rem] leading-4" aria-label="The review">
      {/* ---- 1. verdict and summary ---- */}
      <section className="flex min-w-0 flex-col gap-1.5 rounded-md border bg-card p-2" aria-label="Verdict and summary">
        <h3 className="text-[0.75rem] font-semibold">Verdict and summary</h3>
        <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="Verdict">
          {(Object.keys(VERDICT_WORD) as Verdict[]).map((verdict) => (
            <Button
              key={verdict}
              type="button"
              role="radio"
              aria-checked={draft.verdict === verdict}
              variant={draft.verdict === verdict ? 'default' : 'outline'}
              size="sm"
              className={SMALL}
              disabled={sending || confirming !== null}
              onClick={() => void actions.onVerdict(verdict).catch((e: unknown) => setError(say(e)))}
            >
              {VERDICT_WORD[verdict]}
            </Button>
          ))}
        </div>
        <label htmlFor="summary" className="text-muted-foreground">
          Summary — the review’s overall comment
        </label>
        <textarea
          id="summary"
          value={summary}
          rows={3}
          maxLength={MAX_SUMMARY}
          disabled={sending || confirming !== null}
          onChange={(event) => {
            dirty.current = true
            setSummary(event.target.value)
            const base = summaryFrom ?? draft.summary
            if (summaryFrom === null) setSummaryFrom(base)
            holding.keep('summary', { base, text: event.target.value, aim: 'the review’s summary' })
          }}
          /* Saved when the box is left, not on every key: each save is a write to a file in the
             project, and an agent reading the review mid-word gains nothing from half a sentence. */
          onBlur={() => void saveSummary().catch((e: unknown) => setError(say(e)))}
          className="w-full min-w-0 resize-y rounded-md border bg-background px-2 py-1 text-[0.75rem] leading-snug outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        {dirty.current && summaryFrom !== null && summaryFrom !== draft.summary ? (
          <p data-testid="summary-stale" className="rounded-md border border-del-mark/50 bg-del px-2 py-1">
            The saved summary was changed after these words were typed. It now says: “
            {draft.summary.length > 160 ? `${draft.summary.slice(0, 159)}…` : draft.summary}” — leaving this box, or sending, replaces that.
          </p>
        ) : null}
        {draft.proposal ? (
          <ProposalBox
            proposal={draft.proposal}
            yours={summary}
            disabled={sending || confirming !== null || !actions.onTake}
            onTake={async (which) => {
              await actions.onTake!(which, draft.proposal!.run)
              if (which === 'summary') {
                /* Taken on purpose, so whatever was being typed is replaced, held copy and all. */
                dirty.current = false
                holding.keep('summary', null)
                setSummaryFrom(null)
                setSummary(proposalBody(draft.proposal!))
              }
            }}
          />
        ) : null}
      </section>

      {/* ---- 1b. send: right under the verdict and summary it posts ---- */}
      <section className="flex min-w-0 flex-col gap-1.5 rounded-md border bg-card p-2" aria-label="Send">
        {confirming ? (
          <div className="flex flex-col gap-1 rounded-md border border-ring bg-background p-2" data-testid="confirm">
            <p className="font-semibold">Nothing has been posted yet. This is what will be:</p>
            <ul className="list-disc pl-4">
              <li>
                To <span className="font-mono">{refName}</span> on {tracker}, through your own <code>{cli}</code> login
                {login ? (
                  <>
                    {' '}
                    — as <span className="font-mono">{login}</span>
                  </>
                ) : null}
                .
              </li>
              <li>
                {confirming.ids.length} {confirming.ids.length === 1 ? 'point' : 'points'}
                {byAgent ? `, ${byAgent} of them drafted by an agent and ${draft.autoApprove ? 'auto-approved' : 'approved by you'}, posted under your name` : ''}.
              </li>
              {notKept ? (
                <li>
                  {notKept} agent {notKept === 1 ? 'point you have not approved stays' : 'points you have not approved stay'} here as {notKept === 1 ? 'a draft' : 'drafts'}, unsent.
                </li>
              ) : null}
              {confirming.replies.length ? (
                <li>
                  {confirming.replies.length} {confirming.replies.length === 1 ? 'reply' : 'replies'} to {confirming.replies.length === 1 ? 'its thread' : 'their threads'}, posted after the review.
                </li>
              ) : null}
              {repliesWaiting ? (
                <li>
                  {repliesWaiting} agent {repliesWaiting === 1 ? 'reply you have not approved stays' : 'replies you have not approved stay'} here, unsent.
                </li>
              ) : null}
              <li>{confirming.summary.trim() ? `A summary of ${confirming.summary.trim().length} characters.` : 'No summary.'}</li>
              {confirming.verdict ? (
                <li>
                  Verdict: <strong>{VERDICT_WORD[confirming.verdict]}</strong>
                  {tracker === 'GitLab' && confirming.verdict === 'request-changes'
                    ? ' — said in words at the top of the summary; GitLab is not asked to set a reviewer state.'
                    : '.'}
                </li>
              ) : (
                <li>No review: only the replies are posted.</li>
              )}
            </ul>
            <p className="text-muted-foreground">
              A point the tracker will not attach to its line is not dropped: it is written into the summary, with its file, line and quoted source.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-1">
              <Button type="button" variant="ghost" size="sm" className={SMALL} onClick={() => setConfirming(null)} disabled={sending}>
                Not yet
              </Button>
              <Button type="button" size="sm" className={SMALL} onClick={post} disabled={sending}>
                {sending ? 'Posting…' : `Post it to ${tracker}`}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="min-w-0 text-muted-foreground">
              Only you send. Nothing is posted until you confirm{notKept ? `; ${notKept} agent ${notKept === 1 ? 'point is' : 'points are'} not approved yet` : ''}.
            </span>
            <Button type="button" size="sm" className={SMALL} onClick={begin} disabled={nothing || sending}>
              Send review…
            </Button>
          </div>
        )}
        {/* Auto-approve: the person's switch alone (no agent tool reaches it). Send stays their press. */}
        <label className="flex min-w-0 items-start gap-1.5 text-muted-foreground" data-testid="auto-approve">
          <input
            type="checkbox"
            className="mt-0.5 shrink-0"
            checked={Boolean(draft.autoApprove)}
            disabled={sending || confirming !== null}
            onChange={(e) => void actions.onAutoApprove(e.target.checked).catch((error: unknown) => setError(say(error)))}
          />
          <span className="min-w-0">
            Auto-approve agents’ points and replies on this change.
            {draft.autoApprove ? ' On: they go out with your review without each being approved. You still press Send and confirm; Decline still keeps one out.' : ''}
          </span>
        </label>
        {error ? (
          /* The tracker's own words where it said any: "gh auth login" and "Can not approve your own
             pull request" are worth more than a paraphrase. */
          <p role="alert" className="rounded-md border border-del-mark/50 bg-del px-2 py-1">
            {error}
          </p>
        ) : null}
        {report ? (
          <div
            className={cn('flex flex-col gap-1 rounded-md border px-2 py-1', report.complete ? 'border-add-mark/50 bg-add' : 'border-del-mark/50 bg-del')}
            role="status"
            data-testid="report"
          >
            <p className="font-semibold">{report.complete ? 'Sent.' : 'Sending stopped part-way.'}</p>
            <ul className="list-disc pl-4">
              {report.notes.map((note, at) => (
                <li key={at}>{note}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
      {/* ---- 2. the diff, with the points under their lines ---- */}
      {diff.at === 'ok' ? (
        <ReviewDiff
          handle={diff.value}
          head={head}
          comments={draft.comments}
          proofs={draft.evidence}
          canWrite
          asked={asked}
          onAsked={onAsked}
          onAdd={actions.onAddPoint}
          renderCard={renderCard}
          threads={threads ?? undefined}
          replies={draft.replies}
          renderThread={renderThread}
          autoApproved={Boolean(draft.autoApprove)}
          spot={spot}
        />
      ) : (
        <section className="flex min-w-0 flex-col gap-1.5" aria-label="Points">
          {diff.at === 'loading' ? (
            <p className="text-muted-foreground">Reading the diff…</p>
          ) : (
            <div className="flex flex-col gap-1">
              <p role="alert" className="rounded-md border border-del-mark/50 bg-del px-2 py-1 font-mono">
                {diff.error}
              </p>
              <p>
                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[0.7rem]" onClick={onDiffAgain}>
                  Read the diff again
                </Button>
              </p>
            </div>
          )}
          {/* Without the diff there are no lines to put them on: every point is still here, as a list. */}
          {draft.comments.length ? (
            <ul className="flex min-w-0 flex-col gap-1.5">
              {draft.comments.map((comment) => (
                <li key={comment.id} className="min-w-0">
                  {renderCard(
                    comment,
                    draft.evidence.filter((p) => p.point === comment.id),
                    staleness(comment, head, commits),
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      )}

      {/* ---- 3. evidence ---- */}
      {draft.evidence.length ? (
        <details className="min-w-0" aria-label="Evidence">
          <summary className="cursor-pointer text-[0.75rem] font-semibold">
            Evidence
            <span className="font-normal text-muted-foreground">
              {' '}
              — {draft.evidence.length} {draft.evidence.length === 1 ? 'screenshot, log or test output' : 'screenshots, logs and test outputs'}
            </span>
          </summary>
          <div className="pt-1">
            <EvidenceList proofs={draft.evidence} access={access} onDrop={actions.onDropEvidence} points={labels} />
          </div>
        </details>
      ) : null}

      {/* ---- 4. replies ---- */}
      {/* Replies whose thread is not drawn: the threads are not read (yet), or the thread is gone. */}
      <Replies
        replies={diff.at === 'ok' && threads ? draft.replies.filter((r) => !threads.some((t) => t.id === r.thread)) : draft.replies}
        tracker={tracker}
        onReword={actions.onReplyReword}
        onDrop={actions.onReplyDrop}
        onKeep={actions.onReplyKeep}
      />

    </article>
  )
}

/** A place out of what the person typed, or null while it is not one yet. */
export function parseLines(path: string, lines: string, side: 'new' | 'old'): Place | null {
  const m = /^\s*([1-9][0-9]{0,9})(?:\s*[-–]\s*([1-9][0-9]{0,9}))?\s*$/.exec(lines)
  const file = path.trim()
  if (!m || !file) return null
  const start = Number(m[1])
  const end = m[2] ? Number(m[2]) : start
  if (end < start) return null
  return { path: file, side, start, line: end }
}

/**
 * A review run's proposed summary and verdict, BESIDE the person's: never written into theirs except
 * by their own press. "Use this summary" asks first when their box has words in it.
 */
function ProposalBox({ proposal, yours, disabled, onTake }: { proposal: Proposal; yours: string; disabled: boolean; onTake(which: 'summary' | 'verdict'): Promise<void> }) {
  const [armed, setArmed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const body = proposalBody(proposal)
  const asks = yours.trim() !== '' && yours !== body
  const take = (which: 'summary' | 'verdict') => {
    setError(null)
    setArmed(false)
    onTake(which).catch((e: unknown) => setError(say(e)))
  }
  return (
    <div data-testid="proposal" className="flex min-w-0 flex-col gap-1 rounded-md border border-agent/50 bg-background p-2">
      <p className="font-semibold">
        Proposed by review run {proposal.run}
        <span className="font-normal text-muted-foreground"> — at {short(proposal.head)}, beside your summary and verdict</span>
      </p>
      <p>
        Verdict: <strong>{VERDICT_WORD[proposal.verdict]}</strong>
      </p>
      <p className="text-muted-foreground">
        {proposal.door === 'one-way' ? 'One-way: hard or impossible to undo, so it waits for you.' : 'Two-way: cheap to undo.'}
        {proposal.uiux ? ' It touches what people see, so it waits for you.' : ''}
      </p>
      <p className="min-w-0 whitespace-pre-wrap text-[0.75rem] leading-snug [overflow-wrap:anywhere]">{proposal.summary}</p>
      {proposal.pathToSuccess.length ? (
        <>
          <p className="font-semibold">To get this approved:</p>
          <ol className="list-decimal pl-4">
            {proposal.pathToSuccess.map((step, at) => (
              <li key={at} className="[overflow-wrap:anywhere]">
                {step}
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {proposal.sent ? (
        <p>
          Sent by an automated run at {proposal.sent.at}, at {short(proposal.sent.head)}.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-md border border-del-mark/50 bg-del px-2 py-1">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(SMALL, armed && 'text-destructive')}
          disabled={disabled}
          onBlur={() => setArmed(false)}
          onClick={() => (asks && !armed ? setArmed(true) : take('summary'))}
        >
          {armed ? 'Replace your summary?' : 'Use this summary'}
        </Button>
        <Button type="button" variant="outline" size="sm" className={SMALL} disabled={disabled} onClick={() => take('verdict')}>
          Use this verdict
        </Button>
      </div>
    </div>
  )
}
