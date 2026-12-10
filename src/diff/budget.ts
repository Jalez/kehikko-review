import type { FileHead } from './held.ts'

/**
 * How much of a diff is drawn before the reader asks for more.
 *
 * A change that regenerates a lockfile is forty thousand lines, and forty thousand rows in a narrow
 * container lock the tab. Truncating silently would be worse: a reader who is not told believes the
 * file they worried about was not touched. So every file is always LISTED, and what is budgeted is
 * its lines:
 *
 * - `OPEN_LINES`: files open from the top until the next would take the total past it. The rest are
 *   listed closed, with their counts, and open when pressed. A file with points on it always opens:
 *   a point that is there and not on screen looks lost.
 * - `FILE_LINES`: one open file draws this many lines, then says exactly how many more there are,
 *   with a press to draw them. A file with points on it is drawn whole.
 */
export const OPEN_LINES = 1200
export const FILE_LINES = 800

export interface Plan {
  open: Set<number>
  closed: number
  heldBack: number
}

export function plan(files: readonly FileHead[], pinned: ReadonlySet<number> = new Set()): Plan {
  const open = new Set<number>()
  let spent = 0
  let closed = 0
  let heldBack = 0
  for (const file of files) {
    if (pinned.has(file.at)) {
      open.add(file.at)
      continue
    }
    if (file.at === 0 || spent + file.lines <= OPEN_LINES) {
      open.add(file.at)
      spent += file.lines
    } else {
      closed += 1
      heldBack += file.lines
    }
  }
  return { open, closed, heldBack }
}
