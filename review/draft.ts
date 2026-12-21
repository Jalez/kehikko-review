import type { Anchored } from './anchor.ts'
import {
  DRAFT_VERSION,
  MAX_BODY,
  MAX_DECLINE_REASON,
  MAX_COMMENTS,
  MAX_PATH,
  MAX_SENT_LOG,
  MAX_SUMMARY,
  MAX_PROOFS,
  MAX_REPLIES,
  VERDICTS,
  type By,
  type ChangeRef,
  type Changed,
  type Comment,
  type Draft,
  type Meta,
  type Proof,
  type ReplyDraft,
  type Sent,
  type SentRecord,
  type View,
} from './shape.ts'

import { RUN_SAYS, runOf } from './run-input.ts'

export { readDraft } from './legacy-draft.ts'
export { RUN_SAYS, runOf, metaOf, proposalOf, proposalBody, proposeReview, takeProposal, type ProposalInput } from './run-input.ts'
export type { Changed } from './shape.ts'

/**
 * Everything that may happen to a draft, as functions from a draft to a draft.
 *
 * No file, no clock and no randomness of their own: the store reads and
 * writes, and `now` and `id` are handed in. So the rules — a sent comment is
 * never edited, a body has a length, a draft has a size — are in one place,
 * and the page's press and an agent's tool call cannot be told two different
 * things about the same act.
 */

export const emptyDraft = (change: ChangeRef): Draft => ({
  version: DRAFT_VERSION,
  change,
  comments: [],
  summary: '',
  verdict: null,
  sent: [],
  evidence: [],
  replies: [],
})

/** Whether a comment is one a run wrote: an agent's, unsent, with that run's meta. What a run's send posts. */
export const ofRun = (comment: Comment, run: string): boolean => comment.by === 'agent' && !comment.sent && comment.meta?.run === run

/** Whether a re-run may replace it: one of the run's own points that the person has not kept. */
export const replaceable = (comment: Comment, run: string): boolean => ofRun(comment, run) && !comment.kept && !comment.declined

/**
 * A re-run's clean slate: that run's unsent agent comments the person has not kept go, with the
 * evidence an agent attached to them or collected for that run, and nothing else — not the
 * person's comments (whatever a file says about them), not a kept one, not a sent one, not another
 * run's, not the person's evidence, not the summary. The files of the evidence dropped are named in
 * `gone`, for the store to delete once the review no longer names them.
 */
export function dropRunComments(draft: Draft, run: unknown): Changed & { gone?: string[] } {
  const id = runOf(run)
  if (!id) return { ok: false, error: RUN_SAYS }
  const dropped = new Set(draft.comments.filter((c) => replaceable(c, id)).map((c) => c.id))
  const goes = (proof: Proof) => proof.by === 'agent' && (proof.run === id || (proof.point !== undefined && dropped.has(proof.point)))
  return {
    ok: true,
    draft: { ...draft, comments: draft.comments.filter((c) => !dropped.has(c.id)), evidence: draft.evidence.filter((p) => !goes(p)) },
    gone: draft.evidence.filter(goes).map((p) => p.file),
  }
}

/* ------------------------------------------------------------------ *
 * Changing it
 * ------------------------------------------------------------------ */

/** A body, trimmed, or the sentence saying why it is not one. */
export function bodyOf(value: unknown): { ok: true; body: string } | { ok: false; error: string } {
  if (typeof value !== 'string') return { ok: false, error: 'A comment needs a body: the words to post.' }
  const body = value.trim()
  if (!body) return { ok: false, error: 'An empty comment says nothing, so it was not kept.' }
  if (body.length > MAX_BODY) return { ok: false, error: `A comment is at most ${MAX_BODY} characters; that one is ${body.length}.` }
  return { ok: true, body }
}

export const unsent = (draft: Draft): Comment[] => draft.comments.filter((c) => !c.sent)

export function addComment(
  draft: Draft,
  place: { view: View; commit: string; parent?: string; anchor: Anchored },
  body: string,
  by: By,
  now: string,
  id: string,
  meta?: Meta,
): Changed {
  /* Counted over what is still to be sent. Sent comments are history, and a
     long-running review should not be refused its fifth round because the
     first four were thorough. */
  if (unsent(draft).length >= MAX_COMMENTS) {
    return { ok: false, error: `This draft already holds ${MAX_COMMENTS} unsent comments. Send or drop some before adding more.` }
  }
  const { anchor } = place
  /* A point the person declined does not come back from an agent, on a re-run or otherwise. */
  if (by === 'agent') {
    const like = declinedLike(draft, { path: anchor.path, side: anchor.side, line: anchor.line, startLine: anchor.startLine, quote: anchor.quote })
    if (like) return { ok: false, error: DECLINED(like.declined?.reason) }
  }
  const comment: Comment = {
    id,
    view: place.view,
    commit: place.commit,
    ...(place.parent ? { parent: place.parent } : {}),
    path: anchor.path.slice(0, MAX_PATH),
    ...(anchor.oldPath ? { oldPath: anchor.oldPath.slice(0, MAX_PATH) } : {}),
    side: anchor.side,
    line: anchor.line,
    ...(anchor.startLine !== undefined ? { startLine: anchor.startLine } : {}),
    ...(anchor.otherLine !== undefined ? { otherLine: anchor.otherLine } : {}),
    quote: anchor.quote,
    body,
    by,
    at: now,
    /* Only an agent's comment is a run's point: the person's words are never filed under a run. */
    ...(meta && by === 'agent' ? { meta } : {}),
  }
  return { ok: true, draft: { ...draft, comments: [...draft.comments, comment] } }
}

/**
 * What both "reword" and "drop" say about a comment that has gone out.
 *
 * It is on the tracker now, under somebody's name, where people may already
 * have read and answered it. Changing the copy here would make this file
 * disagree with what was actually said, and the record of what was sent is the
 * one thing in a draft that must stay true.
 */
const ALREADY_SENT = 'That comment has already been sent, so it is on the tracker now and is not changed from here. Edit or delete it there.'

const find = (draft: Draft, id: unknown): Comment | null =>
  typeof id === 'string' ? (draft.comments.find((c) => c.id === id) ?? null) : null

const NO_SUCH = (id: unknown) => `There is no comment "${String(id).slice(0, 40)}" in this draft.`

/**
 * What an agent is told about a comment the person wrote. Their words go out under their name, and
 * an agent rewording or removing them is the one change a person would not see coming.
 */
export const PERSONS_OWN =
  'That comment is the person’s own, so an agent may not reword or remove it. Say what you would change in a comment of your own.'

/** What an agent is told about a point the person kept: keeping it made it their decision. */
export const PERSONS_KEPT =
  'The person kept that point, so it is theirs now and an agent may not reword or remove it. Say what you would change in a comment of your own.'

export function rewordComment(draft: Draft, id: unknown, body: string, now: string, who: By = 'person'): Changed {
  const was = find(draft, id)
  if (!was) return { ok: false, error: NO_SUCH(id) }
  if (was.sent) return { ok: false, error: ALREADY_SENT }
  if (who === 'agent' && was.by === 'person') return { ok: false, error: PERSONS_OWN }
  if (who === 'agent' && was.kept) return { ok: false, error: PERSONS_KEPT }
  if (was.declined) return { ok: false, error: who === 'agent' ? DECLINED(was.declined.reason) : 'That point is declined. Undo it first.' }
  /* The person editing an agent's words is the person deciding to keep the point, in their words. */
  const kept = who === 'person' && was.by === 'agent' && !was.kept ? { kept: now } : {}
  return { ok: true, draft: { ...draft, comments: draft.comments.map((c) => (c === was ? { ...c, body, editedAt: now, ...kept } : c)) } }
}

export function dropComment(draft: Draft, id: unknown, who: By = 'person'): Changed & { gone?: string[] } {
  const was = find(draft, id)
  if (!was) return { ok: false, error: NO_SUCH(id) }
  if (was.sent) return { ok: false, error: ALREADY_SENT }
  if (who === 'agent' && was.by === 'person') return { ok: false, error: PERSONS_OWN }
  if (who === 'agent' && was.kept) return { ok: false, error: PERSONS_KEPT }
  /* The record of a decline is the person's: an agent does not remove it. */
  if (who === 'agent' && was.declined) return { ok: false, error: DECLINED(was.declined.reason) }
  /* Evidence an agent attached to the point goes with it; the person's own evidence stays, unattached. */
  const goes = (p: Proof) => p.point === was.id && p.by === 'agent'
  return {
    ok: true,
    draft: {
      ...draft,
      comments: draft.comments.filter((c) => c !== was),
      evidence: draft.evidence.filter((p) => !goes(p)).map((p) => (p.point === was.id ? withoutPoint(p) : p)),
    },
    gone: draft.evidence.filter(goes).map((p) => p.file),
  }
}

const withoutPoint = (proof: Proof): Proof => {
  const { point: _point, ...rest } = proof
  return rest
}

/** The person keeps an agent's unsent point: their press. Only the person's send posts an agent point, and only a kept one. */
export function keepComment(draft: Draft, id: unknown, now: string): Changed {
  const was = find(draft, id)
  if (!was) return { ok: false, error: NO_SUCH(id) }
  if (was.sent) return { ok: false, error: ALREADY_SENT }
  if (was.by === 'person') return { ok: false, error: 'That point is your own; there is nothing to keep.' }
  if (was.kept) return { ok: true, draft }
  if (was.declined) return { ok: false, error: 'That point is declined. Undo it first.' }
  return { ok: true, draft: { ...draft, comments: draft.comments.map((c) => (c === was ? { ...c, kept: now } : c)) } }
}

/** The person marks a sent point resolved, or opens it again (`resolved: false`). */
export function resolveComment(draft: Draft, id: unknown, resolved: boolean, now: string): Changed {
  const was = find(draft, id)
  if (!was) return { ok: false, error: NO_SUCH(id) }
  if (!was.sent) return { ok: false, error: 'Only a point that has been sent can be resolved: a draft is kept or dropped.' }
  const next: Comment = resolved ? { ...was, resolved: was.resolved ?? now } : (({ resolved: _r, ...rest }) => rest)(was)
  return { ok: true, draft: { ...draft, comments: draft.comments.map((c) => (c === was ? next : c)) } }
}

/**
 * Whether the person's send may post this comment: unsent, not declined, and theirs, kept by them,
 * or an agent's while they have auto-approve on for this change.
 */
export const personMaySend = (comment: Comment, draft?: Pick<Draft, 'autoApprove'>): boolean =>
  !comment.sent && !comment.declined && (comment.by === 'person' || Boolean(comment.kept) || (comment.by === 'agent' && Boolean(draft?.autoApprove)))

/** What an agent is told about a point the person declined. */
export const DECLINED = (reason: string | undefined): string =>
  `The person declined that point${reason ? `: “${reason}”` : ' (they gave no reason)'}. Do not raise it again; read_review lists what was declined.`

/**
 * The person declines an agent's point: it is not sent, leaves the diff, and stays in the file as the
 * record an agent reads. The reason is optional. Only an agent's unsent point that was not approved:
 * the person's own is removed instead.
 */
export function declineComment(draft: Draft, id: unknown, reason: unknown, now: string): Changed {
  const was = find(draft, id)
  if (!was) return { ok: false, error: NO_SUCH(id) }
  if (was.sent) return { ok: false, error: ALREADY_SENT }
  if (was.by === 'person') return { ok: false, error: 'That point is your own: remove it instead.' }
  if (was.kept) return { ok: false, error: 'You approved that point. Remove it, or edit it.' }
  const said = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim() : ''
  if (said.length > MAX_DECLINE_REASON) return { ok: false, error: `A reason is one line, at most ${MAX_DECLINE_REASON} characters.` }
  const declined = { at: was.declined?.at ?? now, ...(said ? { reason: said } : {}) }
  return { ok: true, draft: { ...draft, comments: draft.comments.map((c) => (c === was ? { ...c, declined } : c)) } }
}

/** Undo a decline: the point is a draft again, under its line. */
export function undeclineComment(draft: Draft, id: unknown): Changed {
  const was = find(draft, id)
  if (!was) return { ok: false, error: NO_SUCH(id) }
  if (!was.declined) return { ok: true, draft }
  const { declined: _d, ...rest } = was
  return { ok: true, draft: { ...draft, comments: draft.comments.map((c) => (c === was ? rest : c)) } }
}

/** The person switches auto-approve on or off for this change. */
export const setAutoApprove = (draft: Draft, on: unknown, now: string): Changed => {
  if (typeof on !== 'boolean') return { ok: false, error: 'Auto-approve is on or off.' }
  if (on) return { ok: true, draft: draft.autoApprove ? draft : { ...draft, autoApprove: now } }
  const { autoApprove: _a, ...rest } = draft
  return { ok: true, draft: rest }
}

/** A declined point an agent's new one repeats: the same file, side, lines and quoted code. */
export const declinedLike = (draft: Draft, anchor: Pick<Comment, 'path' | 'side' | 'line' | 'startLine' | 'quote'>): Comment | null =>
  draft.comments.find(
    (c) =>
      c.declined &&
      c.path === anchor.path &&
      c.side === anchor.side &&
      c.line === anchor.line &&
      (c.startLine ?? c.line) === (anchor.startLine ?? anchor.line) &&
      c.quote === anchor.quote,
  ) ?? null

/* ------------------------------------------------------------------ *
 * Evidence
 * ------------------------------------------------------------------ */

/** Add a piece of evidence the store has already written to disk. A point it names must be in the review. */
export function addProof(draft: Draft, proof: Proof): Changed {
  if (draft.evidence.length >= MAX_PROOFS) return { ok: false, error: `This review already holds ${MAX_PROOFS} pieces of evidence. Remove some first.` }
  if (proof.point !== undefined && !draft.comments.some((c) => c.id === proof.point)) {
    return { ok: false, error: `There is no point "${proof.point.slice(0, 40)}" in this review to attach evidence to. read_review lists the points with their ids.` }
  }
  return { ok: true, draft: { ...draft, evidence: [...draft.evidence, proof] } }
}

/** Remove a piece of evidence. An agent may remove only an agent's. The store deletes the file afterwards. */
export function dropProof(draft: Draft, id: unknown, who: By = 'person'): Changed & { gone?: string[] } {
  const was = typeof id === 'string' ? draft.evidence.find((p) => p.id === id) : undefined
  if (!was) return { ok: false, error: `There is no evidence "${String(id).slice(0, 40)}" in this review.` }
  if (who === 'agent' && was.by === 'person') return { ok: false, error: 'That evidence is the person’s own, so an agent may not remove it.' }
  return { ok: true, draft: { ...draft, evidence: draft.evidence.filter((p) => p !== was) }, gone: [was.file] }
}

/* ------------------------------------------------------------------ *
 * Replies
 * ------------------------------------------------------------------ */

export function addReply(draft: Draft, reply: ReplyDraft): Changed {
  if (draft.replies.filter((r) => !r.sent).length >= MAX_REPLIES) return { ok: false, error: `This review already holds ${MAX_REPLIES} unsent replies.` }
  /* One reply per thread: a second draft for a thread replaces the agent's unsent one, never the person's. */
  const same = draft.replies.find((r) => r.thread === reply.thread && !r.sent)
  if (same && (same.by === 'person' || same.editedAt) && reply.by === 'agent') {
    return { ok: false, error: 'The person has a reply drafted for that thread already, and it is theirs. Leave it.' }
  }
  const replies = same ? draft.replies.map((r) => (r === same ? reply : r)) : [...draft.replies, reply]
  return { ok: true, draft: { ...draft, replies } }
}

const findReply = (draft: Draft, id: unknown): ReplyDraft | null => (typeof id === 'string' ? (draft.replies.find((r) => r.id === id) ?? null) : null)

/** The person rewords a reply (and what to change). It is theirs from then on. */
export function rewordReply(draft: Draft, id: unknown, body: string, todo: string | undefined, now: string): Changed {
  const was = findReply(draft, id)
  if (!was) return { ok: false, error: `There is no reply "${String(id).slice(0, 40)}" in this review.` }
  if (was.sent) return { ok: false, error: 'That reply has been posted, so it is not changed from here.' }
  return { ok: true, draft: { ...draft, replies: draft.replies.map((r) => (r === was ? { ...r, body, ...(todo !== undefined ? { todo } : {}), editedAt: now } : r)) } }
}

/** The person approves an agent's reply as it is: it is theirs from then on, and goes out with the review. */
export function keepReply(draft: Draft, id: unknown, now: string): Changed {
  const was = findReply(draft, id)
  if (!was) return { ok: false, error: `There is no reply "${String(id).slice(0, 40)}" in this review.` }
  if (was.sent) return { ok: false, error: 'That reply has been posted.' }
  if (was.kept) return { ok: true, draft }
  return { ok: true, draft: { ...draft, replies: draft.replies.map((r) => (r === was ? { ...r, kept: now } : r)) } }
}

/** Whether the person's send may post a reply: theirs, or an agent's they approved or edited. */
export const replyMaySend = (reply: ReplyDraft, draft?: Pick<Draft, 'autoApprove'>): boolean =>
  !reply.sent && (reply.by === 'person' || Boolean(reply.kept) || Boolean(reply.editedAt) || Boolean(draft?.autoApprove))

export function dropReply(draft: Draft, id: unknown): Changed {
  const was = findReply(draft, id)
  if (!was) return { ok: false, error: `There is no reply "${String(id).slice(0, 40)}" in this review.` }
  if (was.sent) return { ok: false, error: 'That reply has been posted, so it is not removed from here.' }
  return { ok: true, draft: { ...draft, replies: draft.replies.filter((r) => r !== was) } }
}

export function stampReply(draft: Draft, id: string, sent: { at: string; url?: string }): Draft {
  return { ...draft, replies: draft.replies.map((r) => (r.id === id && !r.sent ? { ...r, sent } : r)) }
}

/** The head the forge named when something was last written against it. */
export const atHead = (draft: Draft, head: string): Draft => (draft.head === head ? draft : { ...draft, head })

/**
 * Set the verdict, the summary, or both.
 *
 * `undefined` leaves a field alone and `null` clears the verdict, so the page
 * can save the summary on its own as it is typed without re-asserting a
 * verdict the person has not chosen.
 */
export function setVerdict(draft: Draft, verdict: unknown, summary: unknown, who: By = 'person'): Changed {
  let next = draft
  if (verdict !== undefined) {
    const known = verdict === null ? null : VERDICTS.find((v) => v === verdict)
    if (known === undefined) return { ok: false, error: `A verdict is one of ${VERDICTS.join(', ')} — or null for none yet.` }
    if (known !== draft.verdict) {
      if (who === 'agent' && draft.verdict !== null && (draft.verdictBy ?? 'person') === 'person') return { ok: false, error: THEIRS('verdict') }
      next = { ...next, verdict: known, verdictBy: who }
    }
  }
  if (summary !== undefined) {
    if (typeof summary !== 'string') return { ok: false, error: 'A summary is text.' }
    if (summary.length > MAX_SUMMARY) return { ok: false, error: `A summary is at most ${MAX_SUMMARY} characters; that one is ${summary.length}.` }
    if (summary !== draft.summary) {
      if (who === 'agent' && draft.summary.trim() && (draft.summaryBy ?? 'person') === 'person') return { ok: false, error: THEIRS('summary') }
      next = { ...next, summary, summaryBy: who }
    } else if (who === 'person') next = { ...next, summaryBy: 'person' }
  }
  return { ok: true, draft: next }
}

const THEIRS = (what: 'summary' | 'verdict') =>
  `The ${what} is the person’s own, so an agent may not replace it. A review run proposes its summary and verdict with propose_review, beside the person’s.`

/** Mark comments as posted. Only ever sets `sent` on a comment that has none: a stamp is not rewritten. */
export function stamp(draft: Draft, ids: readonly string[], sent: Sent): Draft {
  const which = new Set(ids)
  return { ...draft, comments: draft.comments.map((c) => (which.has(c.id) && !c.sent ? { ...c, sent } : c)) }
}

/* ------------------------------------------------------------------ *
 * What is already on the tracker
 * ------------------------------------------------------------------ */

/** A note the tracker already has, as read with its threads (`postedOf` in forge/threads.ts). */
export interface Posted {
  id: string
  body: string
  /** When the tracker says it was written. */
  at: string
  /** The file and line numbers of a note that starts an inline thread. A reply or a conversation note has none. */
  path?: string
  lines: number[]
  url?: string
}

/** Two bodies are the same words when they are equal once line endings and the ends are evened out. Any other edit is a different comment. */
const sameWords = (a: string, b: string): boolean => a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim()

const sentAs = (note: Posted, now: string): Sent => ({ at: (note.at || now).slice(0, 40), ...(note.url ? { url: note.url } : {}) })

/**
 * Mark as sent the draft points the tracker already has, whoever posted them: one that went out
 * another way (an agent with `glab`, the person on the forge's own page) is not a draft any more,
 * and the page must not say it is. A point matches a note that starts an inline thread on the same
 * file and line with the same words; each note settles one point at most, and a note a sent point
 * already links to settles none. Whose point it is does not matter: this records what the tracker
 * says, it decides nothing. Pure; `matched` names the points it marked.
 */
export function reconcile(draft: Draft, posted: readonly Posted[], now: string): { draft: Draft; matched: string[] } {
  const taken = new Set(draft.comments.flatMap((c) => (c.sent?.url ? [c.sent.url] : [])))
  const stamps = new Map<string, Sent>()
  for (const comment of draft.comments) {
    if (comment.sent) continue
    const note = posted.find(
      (n) =>
        !taken.has(n.id)
        && !(n.url && taken.has(n.url))
        && n.path !== undefined
        && (n.path === comment.path || n.path === comment.oldPath)
        && n.lines.includes(comment.line)
        && sameWords(n.body, comment.body),
    )
    if (!note) continue
    taken.add(note.id)
    if (note.url) taken.add(note.url)
    stamps.set(comment.id, sentAs(note, now))
  }
  if (!stamps.size) return { draft, matched: [] }
  return { draft: { ...draft, comments: draft.comments.map((c) => (stamps.has(c.id) ? { ...c, sent: stamps.get(c.id)! } : c)) }, matched: [...stamps.keys()] }
}

/** Why an agent may not mark this point sent, or null when it may: its own unsent point that the person has not kept. */
export function mayMarkSent(draft: Draft, id: unknown): string | null {
  const was = find(draft, id)
  if (!was) return NO_SUCH(id)
  if (was.sent) return 'That point is already marked sent.'
  if (was.by === 'person') return 'That point is the person’s own, so an agent does not mark it sent. read_threads marks it sent when the same words are on its line.'
  if (was.kept) return 'The person kept that point, so it is theirs and an agent does not mark it sent. read_threads marks it sent when the same words are on its line.'
  return null
}

/**
 * An agent says it posted its own point itself, and names the note. The doors find that note on the
 * tracker first, so `note` is something the tracker has, not a claim. The person's own point and a
 * point they kept are theirs: an agent does not mark those (a matching note still does, through `reconcile`).
 */
export function markSent(draft: Draft, id: unknown, note: Posted, now: string): Changed {
  const refused = mayMarkSent(draft, id)
  if (refused) return { ok: false, error: refused }
  const was = find(draft, id)!
  const linked = note.url ?? note.id
  if (draft.comments.some((c) => c.sent?.url && c.sent.url === linked)) return { ok: false, error: `Another point is already marked sent as note ${note.id}.` }
  return { ok: true, draft: { ...draft, comments: draft.comments.map((c) => (c === was ? { ...c, sent: sentAs(note, now) } : c)) } }
}

/** File one send in the draft's own history. `settled` also clears the summary and verdict that went out with it. */
export function logSend(draft: Draft, entry: SentRecord, settled: boolean): Draft {
  return {
    ...draft,
    ...(settled ? { summary: '', verdict: null } : {}),
    sent: [...draft.sent, entry].slice(-MAX_SENT_LOG),
  }
}
