import type { Ran, Run, Runner } from './run.ts'

/**
 * Every page of a list the forge answers in pages.
 *
 * GitHub and GitLab both answer a list a page at a time: at most `per_page` items (100 at the most;
 * GitLab's default is 20), and the rest only when asked for `page=2`, `page=3`… A read that takes the
 * first page alone is wrong without saying so — a note on the fourth page "does not exist" (#780),
 * because a busy merge request's discussions include every "added 1 commit" system note.
 *
 * So a list is read page by page, with `per_page=100` and `page=N`, until a page comes back shorter
 * than a full page (which is what GitHub's `Link: rel="next"` and GitLab's `x-next-page` say, read
 * from the body instead of the headers, which `gh api` and `glab api` do not print without
 * `--include`). The first request is the command as built, so it is the same request as before;
 * the next ones add `page=N` to its path.
 *
 * Bounded: `MAX_PAGES` pages, and `more` says when there were more, for the caller to say so.
 */

export const PER_PAGE = 100
export const MAX_PAGES = 20
/** The most items a paged read holds: what every reader's own cap is set to. */
export const MAX_ITEMS = PER_PAGE * MAX_PAGES

/** The same command for page `n` (the path is the argument after `api`, for both `gh` and `glab`). */
export function pageOf(command: Run, n: number): Run {
  if (n <= 1) return command
  const args = [...command.args]
  const path = args[1] ?? ''
  args[1] = `${path}${path.includes('?') ? '&' : '?'}page=${n}`
  return { ...command, args }
}

const failed = (ran: Extract<Ran, { ok: false }>): { ok: false; error: string } => ({ ok: false, error: ran.error })

export type Paged = { ok: true; items: unknown[]; more: boolean } | { ok: false; error: string }

/** Read every page of `first` (a command answering a JSON array). */
export async function everyPage(run: Runner, first: Run, maxBytes: number): Promise<Paged> {
  const items: unknown[] = []
  for (let n = 1; n <= MAX_PAGES; n += 1) {
    const ran = await run({ ...pageOf(first, n), maxBytes })
    if (!ran.ok) return failed(ran)
    let page: unknown
    try {
      page = JSON.parse(ran.text)
    } catch {
      return { ok: false, error: 'The tracker’s command line answered with something that is not JSON.' }
    }
    if (!Array.isArray(page)) return { ok: false, error: 'The tracker’s command line answered with something that is not a list.' }
    items.push(...page)
    if (page.length < PER_PAGE) return { ok: true, items, more: false }
  }
  return { ok: true, items, more: true }
}
