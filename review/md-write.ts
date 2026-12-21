import {
  spell,
  stateOf,
  type Comment,
  type Draft,
  type Proof,
} from './shape.ts'

export const FORMAT = 1

/* ------------------------------------------------------------------ *
 * Values
 * ------------------------------------------------------------------ */

const PLAIN = /^[^\s"\\\u0000-\u001f\u007f][^\\\u0000-\u001f\u007f]*$/u

/** A value as it is written after `Key: `: itself when it is one plain line, else a JSON string. */
export function inline(value: string): string {
  return PLAIN.test(value) && !/\s$/u.test(value) ? value : JSON.stringify(value)
}

/** Text as a fenced block: info string `text <name>`, a fence longer than any run of backticks inside. */
function fence(name: string, text: string): string[] {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const ticks = '`'.repeat(Math.max(3, longest + 1))
  return [`${ticks}text ${name}`, ...(text === '' ? [] : text.split('\n')), ticks]
}

/** What the folder of a review's evidence is called, relative to the review file. */
export const evidenceFolder = (key: string): string => key

/* ------------------------------------------------------------------ *
 * Writing
 * ------------------------------------------------------------------ */

export type Status = 'empty' | 'draft' | 'sent'

/** Where the review stands, in one word, for the front matter. Derived; never read back as data. */
export function statusOf(draft: Draft): Status {
  const waiting = draft.comments.some((c) => !c.sent && !c.declined) || draft.replies.some((r) => !r.sent) || draft.summary.trim() !== '' || draft.verdict !== null
  if (waiting) return 'draft'
  if (draft.sent.length || draft.comments.some((c) => c.sent) || draft.replies.some((r) => r.sent)) return 'sent'
  return draft.evidence.length ? 'draft' : 'empty'
}

/** A comment's code reference, link-like: `path:line@commit`, or `path:first-last@commit`. */
export function codeRef(comment: Pick<Comment, 'path' | 'line' | 'startLine' | 'commit'>): string {
  return `${comment.path}:${comment.startLine !== undefined ? `${comment.startLine}-${comment.line}` : comment.line}@${comment.commit}`
}

const yesNo = (value: boolean) => (value ? 'yes' : 'no')

type Output = { out: string[]; bullet(name: string, value: string): void }

/** The review as Markdown. `key` names the folder its evidence is in (`<key>/`), beside it. */
export function writeReview(draft: Draft, key: string): string {
  const out: string[] = []
  const bullet = (name: string, value: string) => out.push(`- ${name}: ${inline(value)}`)
  const output = { out, bullet }
  writeSummary(output, draft)
  writePoints(output, draft)
  writeEvidence(output, draft, key)
  writeReplies(output, draft)
  writeSent(output, draft)

  out.push('')
  return out.join('\n')
}

function writeSummary({ out, bullet }: Output, draft: Draft) {
  const blank = () => out.push('')

  const p = draft.proposal
  out.push('---', `review: ${FORMAT}`, `change: ${inline(draft.change.url)}`)
  if (draft.head) out.push(`head: ${draft.head}`)
  out.push(`verdict: ${draft.verdict ?? 'none'}`)
  if (draft.verdictBy) out.push(`verdict-by: ${draft.verdictBy}`)
  if (draft.summaryBy) out.push(`summary-by: ${draft.summaryBy}`)
  if (draft.autoApprove) out.push(`auto-approve: ${draft.autoApprove}`)
  if (p) out.push(`door: ${p.door}`, `uiux: ${yesNo(p.uiux)}`)
  out.push(`status: ${statusOf(draft)}`, '---', '', `# Review of ${inline(spell(draft.change))}`, '')

  /* ---- Summary ---- */
  out.push('## Summary', '', ...fence('summary', draft.summary))
  if (p) {
    blank()
    out.push(`### Proposed by run ${p.run}`, '')
    bullet('Verdict', p.verdict)
    bullet('Head', p.head)
    bullet('At', p.at)
    if (p.taken?.summary !== undefined) bullet('Taken summary', p.taken.summary)
    if (p.taken?.verdict !== undefined) bullet('Taken verdict', p.taken.verdict)
    if (p.sent) {
      bullet('Sent', p.sent.at)
      bullet('Sent at head', p.sent.head)
    }
    blank()
    out.push(...fence('proposal', p.summary))
    if (p.pathToSuccess.length) {
      out.push('', 'To get this approved:', '')
      p.pathToSuccess.forEach((step, at) => out.push(`${at + 1}. ${inline(step)}`))
    }
  }
}

function writePoints({ out, bullet }: Output, draft: Draft) {
  /* ---- Points ---- */
  out.push('', '## Points')
  if (!draft.comments.length) out.push('', 'None.')
  for (const c of draft.comments) {
    out.push('', `### ${inline(c.id)}`, '')
    bullet('Code', codeRef(c))
    bullet('Side', c.side)
    bullet('Diff', c.view === 'all' ? 'whole change' : 'commit')
    if (c.parent) bullet('Parent', c.parent)
    if (c.oldPath) bullet('Was', c.oldPath)
    if (c.otherLine !== undefined) bullet('Other line', String(c.otherLine))
    bullet('By', c.by)
    bullet('At', c.at)
    if (c.editedAt !== undefined) bullet('Edited', c.editedAt)
    bullet('State', stateOf(c))
    if (c.kept !== undefined) bullet('Kept', c.kept)
    if (c.sent) {
      bullet('Sent', c.sent.at)
      if (c.sent.url !== undefined) bullet('Sent to', c.sent.url)
      if (c.sent.folded) bullet('Folded', 'yes')
    }
    if (c.resolved !== undefined) bullet('Resolved', c.resolved)
    if (c.declined) {
      bullet('Declined', c.declined.at)
      if (c.declined.reason !== undefined) bullet('Declined because', c.declined.reason)
    }
    const m = c.meta
    if (m) {
      bullet('Severity', m.severity)
      bullet('Ruling', m.ruling)
      bullet('Reason', m.reason)
      bullet('Run', m.run)
      if (m.head) bullet('Read at', m.head)
      for (const e of m.evidence) {
        out.push(`- Evidence: ${e.kind} ${inline(e.ref)}`)
        if (e.quote !== undefined) out.push(`  - Quote: ${inline(e.quote)}`)
      }
      if (m.challenge !== undefined) bullet('Challenge', m.challenge)
      for (const item of m.checklist ?? []) bullet('Checklist', item)
    }
    out.push('', ...fence('quote', c.quote), '', ...fence('body', c.body))
  }
}

function writeEvidence({ out, bullet }: Output, draft: Draft, key: string) {
  /* ---- Evidence ---- */
  out.push('', '## Evidence')
  if (!draft.evidence.length) out.push('', 'None.')
  for (const e of draft.evidence) {
    out.push('', `### ${e.id}`, '')
    bullet('Kind', e.kind)
    bullet('Caption', e.caption)
    bullet('File', e.file)
    bullet('Size', `${e.bytes} bytes`)
    if (e.point !== undefined) bullet('Point', e.point)
    if (e.run !== undefined) bullet('Run', e.run)
    bullet('By', e.by)
    bullet('At', e.at)
    out.push('', proofLink(e, key))
  }
}

function writeReplies({ out, bullet }: Output, draft: Draft) {
  /* ---- Replies ---- */
  out.push('', '## Replies')
  if (!draft.replies.length) out.push('', 'None.')
  for (const r of draft.replies) {
    out.push('', `### ${r.id}`, '')
    bullet('Thread', r.thread)
    bullet('Where', r.where)
    bullet('From', r.from)
    bullet('By', r.by)
    bullet('At', r.at)
    if (r.editedAt !== undefined) bullet('Edited', r.editedAt)
    if (r.kept !== undefined) bullet('Kept', r.kept)
    bullet('State', r.sent ? 'sent' : 'draft')
    if (r.sent) {
      bullet('Sent', r.sent.at)
      if (r.sent.url !== undefined) bullet('Sent to', r.sent.url)
    }
    out.push('', ...fence('said', r.said), '', ...fence('reply', r.body), '', ...fence('change', r.todo))
  }
}

function writeSent({ out, bullet }: Output, draft: Draft) {
  /* ---- Sent ---- */
  out.push('', '## Sent')
  if (!draft.sent.length) out.push('', 'None.')
  for (const s of draft.sent) {
    out.push('', `### Sent ${inline(s.at)}`, '')
    bullet('Verdict', s.verdict)
    bullet('Head', s.head)
    bullet('Comments', String(s.comments))
    for (const note of s.notes) bullet('Note', note)
    out.push('', ...fence('summary', s.summary))
  }
}

/** The line that shows a piece of evidence where Markdown is rendered: a picture, or a link to the text. */
export const proofLink = (e: Pick<Proof, 'kind' | 'file'>, key: string): string =>
  e.kind === 'screenshot' ? `![screenshot](${evidenceFolder(key)}/${e.file})` : `[${e.file}](${evidenceFolder(key)}/${e.file})`
