import { locate } from '../forge/locate.ts'
import { isSha } from '../forge/read.ts'

import {
  DRAFT_VERSION,
  MAX_BODY,
  MAX_COMMENTS,
  MAX_PATH,
  MAX_QUOTE,
  MAX_SENT_LOG,
  MAX_SUMMARY,
  VERDICTS,
  changeOf,
  type Comment,
  type Draft,
  type Meta,
  type Proposal,
  type Sent,
  type SentRecord,
  type View,
} from './shape.ts'

import { metaOf, proposalOf, record } from './run-input.ts'

/* ------------------------------------------------------------------ *
 * Reading what is on disk
 * ------------------------------------------------------------------ */

const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '')
const int = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null)

function readSent(value: unknown): Sent | undefined {
  const one = record(value)
  if (!one || typeof one.at !== 'string') return undefined
  return { at: str(one.at, 40), ...(typeof one.url === 'string' ? { url: str(one.url, 600) } : {}), ...(one.folded === true ? { folded: true } : {}) }
}

function readComment(value: unknown): Comment | null {
  const one = record(value)
  if (!one) return null
  const line = int(one.line)
  if (!line || typeof one.id !== 'string' || !isSha(one.commit) || typeof one.path !== 'string' || !one.path) return null
  const view: View = one.view === 'commit' ? 'commit' : 'all'
  const startLine = int(one.startLine)
  const otherLine = int(one.otherLine)
  const sent = readSent(one.sent)
  return {
    id: str(one.id, 40),
    view,
    commit: one.commit,
    ...(isSha(one.parent) ? { parent: one.parent } : {}),
    path: str(one.path, MAX_PATH),
    ...(typeof one.oldPath === 'string' && one.oldPath ? { oldPath: str(one.oldPath, MAX_PATH) } : {}),
    side: one.side === 'old' ? 'old' : 'new',
    line,
    ...(startLine && startLine < line ? { startLine } : {}),
    ...(otherLine ? { otherLine } : {}),
    quote: str(one.quote, MAX_QUOTE),
    body: str(one.body, MAX_BODY),
    by: one.by === 'agent' ? 'agent' : 'person',
    at: str(one.at, 40),
    ...(typeof one.editedAt === 'string' ? { editedAt: str(one.editedAt, 40) } : {}),
    ...(sent ? { sent } : {}),
    ...readMeta(one.meta),
  }
}

/** A meta from disk: the same rules as one from a tool call, plus the server's own `head`. Broken, it is dropped and the comment kept. */
function readMeta(value: unknown): { meta?: Meta } {
  const got = metaOf(value)
  if (!got.ok) return {}
  const head = record(value)?.head
  return { meta: { ...got.meta, ...(isSha(head) ? { head } : {}) } }
}

function readProposal(value: unknown): { proposal?: Proposal } {
  const got = proposalOf(value)
  const one = record(value)
  if (!got.ok || !one || !isSha(one.head) || typeof one.at !== 'string') return {}
  const taken = record(one.taken)
  const sent = record(one.sent)
  return {
    proposal: {
      ...got.proposal,
      head: one.head,
      at: str(one.at, 40),
      ...(taken && (typeof taken.summary === 'string' || typeof taken.verdict === 'string')
        ? { taken: { ...(typeof taken.summary === 'string' ? { summary: str(taken.summary, 40) } : {}), ...(typeof taken.verdict === 'string' ? { verdict: str(taken.verdict, 40) } : {}) } }
        : {}),
      ...(sent && typeof sent.at === 'string' && isSha(sent.head) ? { sent: { at: str(sent.at, 40), head: sent.head } } : {}),
    },
  }
}

function readRecord(value: unknown): SentRecord | null {
  const one = record(value)
  if (!one || typeof one.at !== 'string') return null
  const verdict = VERDICTS.find((v) => v === one.verdict)
  if (!verdict) return null
  return {
    at: str(one.at, 40),
    verdict,
    head: str(one.head, 64),
    comments: typeof one.comments === 'number' && one.comments >= 0 ? Math.floor(one.comments) : 0,
    summary: str(one.summary, MAX_SUMMARY),
    notes: Array.isArray(one.notes) ? one.notes.filter((n): n is string => typeof n === 'string').slice(0, 40).map((n) => n.slice(0, 1000)) : [],
  }
}

/**
 * A draft out of whatever JSON was in the file, or `null`.
 *
 * The file is in somebody's project, where a person, a merge or another
 * program can have been at it, so it is read as a stranger's and not as this
 * program's own output. Field by field, bounded, with anything that is not
 * what it should be dropped.
 *
 * The one thing it will NOT do is trust the file about which change it is. The
 * `change.url` is put back through `locate`, and the address the draft is used
 * for is the one `locate` returns: a hand-edited `repo` field must never be
 * able to send somebody's comments to a different repository than the URL
 * beside it says.
 */
export function readDraft(value: unknown): Draft | null {
  const one = record(value)
  if (!one || one.version !== DRAFT_VERSION) return null
  const target = locate(record(one.change)?.url)
  if (!target) return null
  return {
    version: DRAFT_VERSION,
    change: changeOf(target),
    comments: (Array.isArray(one.comments) ? one.comments : [])
      .slice(0, MAX_COMMENTS * 2)
      .map(readComment)
      .filter((c): c is Comment => c !== null),
    summary: str(one.summary, MAX_SUMMARY),
    verdict: VERDICTS.find((v) => v === one.verdict) ?? null,
    sent: (Array.isArray(one.sent) ? one.sent : []).map(readRecord).filter((r): r is SentRecord => r !== null).slice(-MAX_SENT_LOG),
    ...(one.summaryBy === 'person' || one.summaryBy === 'agent' ? { summaryBy: one.summaryBy } : {}),
    ...(one.verdictBy === 'person' || one.verdictBy === 'agent' ? { verdictBy: one.verdictBy } : {}),
    ...readProposal(one.proposal),
    /* A JSON draft is from before evidence and replies were kept. */
    evidence: [],
    replies: [],
  }
}
