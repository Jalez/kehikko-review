import type { FileDiff } from '../src/diff/parse.ts'

import { proposalBody } from './draft.ts'
import type { Thread } from '../forge/threads.ts'

import { short, spell, stateOf, type Comment, type Draft, type Meta } from './shape.ts'

/**
 * A diff and a draft, as text an agent reads.
 *
 * ## Why the diff is reprinted instead of handed over raw
 *
 * A unified diff does not contain line numbers. It has `@@ -12,7 +12,9 @@` and
 * then lines, and the number of any particular line has to be COUNTED from the
 * header — per side, skipping the other side's lines. A model asked to do that
 * across a two-hundred-line hunk gets it wrong often enough that every comment
 * it writes would be a coin toss against the anchoring rule.
 *
 * So each line is printed with the two numbers it actually has, in two fixed
 * columns: old, then new. A blank column means the line does not exist on that
 * side. What an agent cites is what is printed, and what is printed is what
 * the anchoring rule checks, because both come from the same parse.
 */

export const DEFAULT_DIFF_LINES = 800
export const MAX_DIFF_LINES = 4000
/** How much of one line is printed. A minified bundle is a single line of a megabyte, and nobody reviews that by reading it. */
export const MAX_LINE_CHARS = 500

const clip = (text: string): string => (text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}… (${text.length - MAX_LINE_CHARS} more characters on this line)` : text)

const STATUS: Record<FileDiff['status'], string> = { added: 'added', removed: 'deleted', renamed: 'renamed', modified: 'changed' }

/** One line per file: the answer to "what did this touch", which is most of what a first look is for. */
export function printFiles(files: readonly FileDiff[]): string {
  if (!files.length) return '(no files)'
  return files
    .map((f) => `${f.path}${f.from && f.from !== f.path ? ` (was ${f.from})` : ''} — ${STATUS[f.status]}${f.binary ? ', binary' : ''}, +${f.added} −${f.removed}`)
    .join('\n')
}

export function printDiff(files: readonly FileDiff[], options: { path?: string; maxLines?: number } = {}): string {
  const budget = Math.max(1, Math.min(options.maxLines ?? DEFAULT_DIFF_LINES, MAX_DIFF_LINES))
  const chosen = options.path ? files.filter((f) => f.path === options.path || f.from === options.path) : files
  if (options.path && !chosen.length) {
    return `No file "${options.path.slice(0, 300)}" in this diff. The files in it are:\n${printFiles(files)}`
  }

  let widest = 2
  for (const file of chosen) for (const hunk of file.hunks) for (const line of hunk.lines) widest = Math.max(widest, String(Math.max(line.old ?? 0, line.new ?? 0)).length)
  const pad = (n: number | null) => (n === null ? '' : String(n)).padStart(widest)

  const out: string[] = [`Columns: old line, new line, then the line. A blank number means the line is not on that side.`]
  let spent = 0
  let cutLines = 0
  let cutFiles = 0
  for (const file of chosen) {
    if (spent >= budget) {
      cutFiles += 1
      cutLines += file.lines
      continue
    }
    out.push('', `=== ${file.path}${file.from && file.from !== file.path ? ` (was ${file.from})` : ''} — ${STATUS[file.status]}, +${file.added} −${file.removed}`)
    if (file.binary) out.push('(binary: git printed no lines, so there is nothing to comment on)')
    for (const hunk of file.hunks) {
      if (spent >= budget) {
        cutLines += hunk.lines.length
        continue
      }
      out.push(hunk.header)
      for (const line of hunk.lines) {
        if (spent >= budget) {
          cutLines += 1
          continue
        }
        const mark = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : line.kind === 'note' ? '\\' : ' '
        out.push(`${pad(line.old)} ${pad(line.new)} ${mark}${clip(line.text)}`)
        spent += 1
      }
    }
  }
  if (cutLines) {
    /* Exact, because "truncated" with no number is a thing an agent cannot act
       on and a number is. */
    out.push(
      '',
      `${cutLines} more lines${cutFiles ? ` in ${cutFiles} more file${cutFiles === 1 ? '' : 's'}` : ''} were not printed (the limit was ${budget} lines). Ask again with path set to one file, or a larger max_lines up to ${MAX_DIFF_LINES}.`,
    )
  }
  return out.join('\n')
}

export function printComment(comment: Comment): string {
  const lines = comment.startLine !== undefined ? `${comment.startLine}–${comment.line}` : String(comment.line)
  const frame = comment.view === 'all' ? `whole change at ${short(comment.commit)}` : `commit ${short(comment.commit)}`
  const state = comment.resolved
    ? 'SENT, then resolved'
    : comment.sent
      ? comment.sent.folded
        ? 'SENT (in the summary, not on its line)'
        : 'SENT'
      : stateOf(comment) === 'kept'
        ? 'draft, KEPT by the person (theirs now: not reworded or dropped by an agent)'
        : 'draft'
  return [
    `[${comment.id}] ${comment.path}:${lines} (${comment.side} side, ${frame}) — by ${comment.by === 'agent' ? 'an agent' : 'the person'}, ${state}`,
    ...(comment.meta ? printMeta(comment.meta) : []),
    ...(comment.quote ? comment.quote.split('\n').slice(0, 6).map((l) => `    | ${l.slice(0, 160)}`) : []),
    ...comment.body.split('\n').map((l) => `  ${l}`),
  ].join('\n')
}

/** A run's point, as the lines under its heading: the ruling, the evidence, the challenge. */
export function printMeta(meta: Meta): string[] {
  return [
    `  run ${meta.run}: ${meta.severity}, ${meta.ruling} — ${meta.reason}`,
    ...meta.evidence.map((e) => `  evidence (${e.kind}): ${e.ref}${e.quote ? ` — “${e.quote.slice(0, 160)}”` : ''}`),
    ...(meta.challenge ? [`  challenged: ${meta.challenge}`] : []),
    ...(meta.checklist?.length ? [`  checklist: ${meta.checklist.join(', ')}`] : []),
    ...(meta.head ? [`  read at head ${short(meta.head)}`] : []),
  ]
}

export function printDraft(draft: Draft): string {
  const waiting = draft.comments.filter((c) => !c.sent && !c.declined)
  const gone = draft.comments.filter((c) => c.sent)
  const declined = draft.comments.filter((c) => c.declined)
  const out = [
    `Review of ${spell(draft.change)} — ${draft.change.url}`,
    `Verdict proposed: ${draft.verdict ?? 'none yet'}`,
    `Summary: ${draft.summary.trim() ? `\n${draft.summary.trim()}` : '(empty)'}`,
    '',
    `${waiting.length} draft comment${waiting.length === 1 ? '' : 's'} not yet sent${waiting.length ? ':' : '.'}`,
    ...waiting.map(printComment),
  ]
  if (draft.autoApprove) {
    out.push('', `Auto-approve is ON for this change (the person switched it on at ${draft.autoApprove}): your points and replies go out with the person’s review when THEY press Send, without a separate approval. Be as careful as if each were read; it may not be.`)
  }
  if (declined.length) {
    out.push('', `${declined.length} point${declined.length === 1 ? '' : 's'} the person DECLINED. Do not raise ${declined.length === 1 ? 'it' : 'them'} again: add_comment refuses the same file, lines and code.`)
    for (const c of declined) out.push(`- [${c.id}] ${c.path}:${c.startLine !== undefined ? `${c.startLine}-` : ''}${c.line} (${c.side}) — ${c.declined?.reason ? `because: “${c.declined.reason}”` : 'no reason given'}`, ...c.body.split('\n').map((l) => `    ${l}`))
  }
  const p = draft.proposal
  if (p) {
    out.push(
      '',
      `Proposed by run ${p.run} at head ${short(p.head)} (beside the person’s summary and verdict, not over them): verdict “${p.verdict}”, ${p.door}${p.uiux ? ', touches what people see' : ''}${p.sent ? `, SENT at ${p.sent.at}` : ''}`,
      ...proposalBody(p).split('\n').map((l) => `  ${l}`),
    )
  }
  if (gone.length) out.push('', `${gone.length} already sent (on the tracker; not editable from here):`, ...gone.map(printComment))
  if (draft.evidence.length) {
    out.push('', `Evidence (${draft.evidence.length}):`)
    for (const e of draft.evidence) {
      out.push(`- [${e.id}] ${e.kind}: ${e.caption} — ${e.file}, ${e.bytes} bytes${e.point ? `, on point ${e.point}` : ''}, by ${e.by === 'agent' ? 'an agent' : 'the person'}${e.run ? ` (run ${e.run})` : ''}`)
    }
  }
  if (draft.replies.length) {
    out.push('', `Replies to review comments received (${draft.replies.length}):`)
    for (const r of draft.replies) {
      out.push(
        `- [${r.id}] to ${r.from} on ${r.where} (${r.thread}) — by ${r.by === 'agent' ? 'an agent' : 'the person'}${r.editedAt ? ', edited by the person' : r.kept ? ', approved by the person' : ''}, ${r.sent ? 'POSTED' : 'draft'}`,
        ...r.body.split('\n').map((l) => `    ${l}`),
        ...(r.todo ? [`  to change: ${r.todo.split('\n').join(' / ')}`] : []),
      )
    }
  }
  if (draft.sent.length) {
    out.push('', 'Sends so far:')
    for (const one of draft.sent) out.push(`- ${one.at}: “${one.verdict}” at ${short(one.head)}, ${one.comments} comment${one.comments === 1 ? '' : 's'}`)
  }
  out.push('', 'Nothing here is posted until the person presses Send on the page.')
  return out.join('\n')
}

/** The threads a change received, for an agent drafting replies. */
export function printThreads(change: string, threads: readonly Thread[]): string {
  if (!threads.length) return `${change} has no review comments yet.`
  const out = [`${threads.length} thread${threads.length === 1 ? '' : 's'} on ${change}, as the tracker has them now:`]
  for (const t of threads) {
    out.push('', `[${t.id}] ${t.where}${t.resolved === undefined ? '' : t.resolved ? ' — resolved' : ' — open'}`)
    for (const n of t.notes) out.push(`  ${n.author || 'somebody'}${n.at ? ` (${n.at})` : ''}:`, ...n.body.split('\n').slice(0, 40).map((l) => `    ${l.slice(0, 300)}`))
  }
  out.push('', 'draft_reply takes a thread’s id in brackets. Nothing is posted by reading.')
  return out.join('\n')
}
