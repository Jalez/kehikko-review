import { parseDiff, type DiffLine, type FileDiff } from './parse.ts'

/**
 * One patch, parsed once and held: what the page lists at once (every file's header) and what it
 * draws only when a file is opened (its hunks).
 *
 * This is the half that does the work, with no idea where it runs. `worker.ts` runs it off the
 * page's thread, and `patch.ts` runs it in the page when a worker cannot be started. Pure, so a
 * test holds it directly.
 *
 * ## Why the index and the files are two answers
 *
 * A lockfile change is forty thousand lines. Parsing it is the slow part, and it happens here,
 * once per head. Handing all forty thousand parsed lines back to the page would still be a long
 * stall on the page's thread (every object is copied across), for files nobody has opened. So the
 * page gets the index — paths, status, counts — and asks for one file's lines when that file is
 * opened.
 */

/** One file as the list shows it, closed or open: everything but its lines. */
export interface FileHead {
  /** Its place in the patch: a malformed patch can name one path twice, so this, not the path, is its identity. */
  at: number
  path: string
  from?: string
  status: FileDiff['status']
  binary: boolean
  added: number
  removed: number
  /** How many lines its hunks hold: what opening it costs. */
  lines: number
  /** How many digits its widest line number has: the gutters' width, known before it is drawn. */
  widest: number
}

/** Where a point would sit in this patch, asked of a point written against another head. */
export interface Ask {
  path: string
  side: 'new' | 'old'
  start: number
  line: number
  /** The text of the lines when the point was written. */
  quote: string
}

const on = (line: DiffLine, side: 'new' | 'old'): number | null => (side === 'new' ? line.new : line.old)

export function headOf(file: FileDiff, at: number): FileHead {
  let widest = 2
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      const most = Math.max(line.old ?? 0, line.new ?? 0)
      if (most > 0) widest = Math.max(widest, String(most).length)
    }
  }
  return {
    at,
    path: file.path,
    ...(file.from && file.from !== file.path ? { from: file.from } : {}),
    status: file.status,
    binary: file.binary,
    added: file.added,
    removed: file.removed,
    lines: file.lines,
    widest,
  }
}

/**
 * Whether the lines a point names still say what they said when it was written.
 *
 * A point is never moved. One written against an older head is shown on its line only when that
 * line, in this patch, on its side, still holds exactly the text it quoted — then it is about the
 * code on screen. Otherwise it is not on any line of this diff, and the page lists it apart.
 */
export function stillSays(files: readonly FileDiff[], ask: Ask): boolean {
  const file = files.find((f) => f.path === ask.path) ?? files.find((f) => f.from === ask.path)
  if (!file) return false
  for (const hunk of file.hunks) {
    const first = hunk.lines.findIndex((l) => l.kind !== 'note' && on(l, ask.side) === ask.start)
    if (first < 0) continue
    const covered: string[] = []
    for (const line of hunk.lines.slice(first)) {
      if (line.kind === 'note') continue
      const n = on(line, ask.side)
      if (n === null) continue
      if (n > ask.line) break
      covered.push(line.text)
    }
    /* A point recorded on the new side of unchanged lines may have been asked on the old: both say the same. */
    return covered.length === ask.line - ask.start + 1 && covered.join('\n') === ask.quote
  }
  return false
}

/** A parsed patch, held: its index once, a file's lines on request. */
export class HeldPatch {
  readonly files: FileDiff[]
  readonly index: FileHead[]

  constructor(text: string) {
    this.files = parseDiff(text)
    this.index = this.files.map(headOf)
  }

  file(at: number): FileDiff | null {
    return this.files[at] ?? null
  }

  check(asks: readonly Ask[]): boolean[] {
    return asks.map((ask) => stillSays(this.files, ask))
  }
}
