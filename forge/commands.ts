import type { Target } from './locate.ts'
import type { Run } from './run.ts'

/**
 * What a commit id looks like, and the only thing allowed into argv as one.
 *
 * Lowercase hex, seven to sixty-four characters: an abbreviation git would
 * print, up to a full SHA-256. A sha reaches this file from a query string, an
 * MCP argument and a draft on disk, and it is spliced into an API PATH — so a
 * value like `abc/../../user` would be a different endpoint, not a different
 * commit. Matched against what it is rather than scanned for what it must not
 * contain, for the reason `locate.ts` gives.
 */
export const SHA = /^[0-9a-f]{7,64}$/

export const isSha = (value: unknown): value is string => typeof value === 'string' && SHA.test(value)

/** How many commits of one change are listed. The trackers page at 100 and a review of more is not a review. */
export const MAX_COMMITS = 100

export const MAX_NOTES = 100

/** Which diff: everything the change does, or what one commit did. */
export type Range = { view: 'all'; sha: string } | { view: 'commit'; sha: string }

/* ------------------------------------------------------------------ *
 * The command lines
 * ------------------------------------------------------------------ */

/**
 * GitLab's name for a project inside an API path: the namespace path,
 * URL-encoded, so `group/sub/project` is ONE path segment.
 *
 * `encodeURIComponent` is not decoration here. `locate` already limits a
 * segment to letters, digits, dot, dash and underscore, so the only character
 * this ever escapes is the slash — and that one has to be escaped or the path
 * means something else.
 */
const project = (target: Target): string => `projects/${encodeURIComponent(target.repo)}`

/** `glab api <path>` on the right host. Exported for `send.ts`, which posts through the same door. */
export function glabApi(target: Target, path: string, more: string[] = []): Run {
  /* `--hostname` rather than `GITLAB_HOST`: `glab api` resolves its host from
     the current directory's remote first, and this server's directory is this
     module's own repository — which is on GitHub. Saying the host on the
     command line is the one spelling that cannot be overridden by where the
     process happens to be standing. */
  return { cmd: 'glab', args: ['api', path, ...more, ...(target.host ? ['--hostname', target.host] : [])] }
}

export function ghApi(path: string, more: string[] = []): Run {
  return { cmd: 'gh', args: ['api', path, ...more] }
}

/** GitHub's media type for "this resource, as a unified diff". */
const GITHUB_DIFF = ['-H', 'Accept: application/vnd.github.diff']

export function describeCommand(target: Target): Run {
  return target.forge === 'github'
    ? ghApi(`repos/${target.repo}/pulls/${target.number}`)
    : glabApi(target, `${project(target)}/merge_requests/${target.number}`)
}

export function commitsCommand(target: Target): Run {
  return target.forge === 'github'
    ? ghApi(`repos/${target.repo}/pulls/${target.number}/commits?per_page=${MAX_COMMITS}`)
    : glabApi(target, `${project(target)}/merge_requests/${target.number}/commits?per_page=${MAX_COMMITS}`)
}

/** GitHub: the pull request's reviews (decisions). GitLab: its approvals; its reviewers come with the merge request itself. */
export function reviewsCommand(target: Target): Run {
  return target.forge === 'github'
    ? ghApi(`repos/${target.repo}/pulls/${target.number}/reviews?per_page=100`)
    : glabApi(target, `${project(target)}/merge_requests/${target.number}/approvals`)
}

/** The change's conversation, oldest first: where before/after pictures are posted when they are not in the description. */
export function notesCommand(target: Target): Run {
  return target.forge === 'github'
    ? ghApi(`repos/${target.repo}/issues/${target.number}/comments?per_page=${MAX_NOTES}`)
    : glabApi(target, `${project(target)}/merge_requests/${target.number}/notes?per_page=${MAX_NOTES}&sort=asc`)
}

/**
 * How many files of one GitLab commit are read. The endpoint pages; a commit
 * touching more than a page is drawn with what arrived and marked truncated.
 */
export const GITLAB_COMMIT_FILES = 100

/**
 * The command for one diff, or `null` when the sha is not a sha.
 *
 * `null` rather than a throw, and checked HERE rather than by each caller, so
 * that there is exactly one place where a commit id becomes part of a command
 * and it is the place that refuses.
 */
export function diffCommand(target: Target, range: Range): Run | null {
  if (!SHA.test(range.sha)) return null
  if (target.forge === 'github') {
    return range.view === 'all'
      ? ghApi(`repos/${target.repo}/pulls/${target.number}`, GITHUB_DIFF)
      : ghApi(`repos/${target.repo}/commits/${range.sha}`, GITHUB_DIFF)
  }
  if (range.view === 'all') {
    /*
     * `glab mr diff --raw`. `--raw` is not optional:
     * without it glab prints a diff dressed for a terminal, and the parser
     * reads unified diff and nothing else. `--color=never` is the same
     * argument about escape codes. This subcommand has no `--hostname`; it
     * reads `GITLAB_HOST`.
     */
    return {
      cmd: 'glab',
      args: ['mr', 'diff', String(target.number), '--repo', target.repo, '--raw', '--color=never'],
      ...(target.host ? { env: { GITLAB_HOST: target.host } } : {}),
    }
  }
  /* GitLab has no "this commit as a patch" in its API: it answers with JSON, a
     record per file, and `assemblePatch` below turns that back into a patch. */
  return glabApi(target, `${project(target)}/repository/commits/${range.sha}/diff?per_page=${GITLAB_COMMIT_FILES}`)
}
