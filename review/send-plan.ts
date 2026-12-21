import type { Target } from '../forge/locate.ts'
import type { ChangeState } from '../forge/read.ts'

import { short, type Comment, type Draft, type Verdict } from './shape.ts'

/**
 * Sending a draft: a PLAN that is pure, and an EXECUTOR that is the only thing
 * here that talks to a tracker.
 *
 * ## Why two halves
 *
 * What gets posted under somebody's name should be decidable by reading a
 * value. `plan` turns a draft and a few facts about the change into the exact
 * requests — path and JSON body — and does nothing else, so a test can assert
 * on every byte that would leave this machine without anything leaving it.
 * `execute` runs those requests through a `Runner`; the tests give it a fake,
 * and no test and no build step has ever given it the real one.
 *
 * ## The hard part: which commit, which side, which line
 *
 * A comment is anchored in a FRAME (`shape.ts`): the whole change's diff at a
 * head, or one commit's own diff. A tracker accepts a comment only where it
 * can find the line in a diff IT computes. Mapping one to the other is the
 * job, and it differs per tracker.
 *
 * ### GitHub
 *
 * A review carries one `commit_id`, and a comment in it is a `(side, line)`
 * that must lie inside the pull request's diff as of that commit — the diff
 * from the merge base to `commit_id`, NOT that commit's own diff. `RIGHT` is
 * the file at `commit_id`; `LEFT` is the file at the merge base.
 *
 * - all-changes comment at head H: `(H, RIGHT|LEFT, line)`. That is the frame
 *   it was written in, exactly.
 * - commit-view comment on the NEW side of commit C: line L is line L of the
 *   file at C, so `(C, RIGHT, L)`.
 * - commit-view comment on the OLD side of C (something C removed): that line
 *   exists in C's parent P and nowhere at C. `(C, LEFT, L)` would be line L of
 *   the merge base — a different file unless P IS the merge base. So: when P is
 *   itself a commit of the pull request, the line is `(P, RIGHT, L)`, the file
 *   as it stood just before C; when P is not (C is the first commit, so P is
 *   the merge base), it is `(C, LEFT, L)`.
 *
 * And then GitHub only takes lines INSIDE its diff for that commit_id. A line
 * C touched is usually in merge-base..C too, but not always: a commit that
 * restores a line to what the base had leaves it out of the cumulative diff,
 * and a line C removed that the base already had is not in merge-base..P at
 * all. Those comments are correct and cannot be placed. GitHub answers 422 for
 * the whole review, and the comments are not lost: they are FOLDED — written
 * into the final review's body as text, with the path, the line, the commit
 * and the quoted source — and marked `folded` so the page can say that they
 * went out, and where.
 *
 * Reviews for commits other than the head go first, as plain `COMMENT`
 * reviews; the final review is at the head and carries the verdict, the
 * summary, the head's own comments and anything folded. The verdict goes LAST
 * so that an approval is never on the tracker while half the reasons are not.
 *
 * ### GitLab
 *
 * No batch: one discussion per comment, each with a `position` naming three
 * commits and the line. For an all-changes comment the three are the merge
 * request's `diff_refs` (or those of the older diff version it was written
 * against). For a commit-view comment they are `(parent, parent, commit)`
 * with `commit_id` beside them, which is how GitLab's own page files a comment
 * made while looking at one commit. An unchanged line needs both numbers; an
 * added line only the new, a removed line only the old. A multi-line comment
 * is anchored at its LAST line — `line_range` wants a line code per end, a
 * hash this app would have to reimplement — and the quote in the draft still
 * shows the whole range.
 *
 * The summary is a note. `approve` is its own call, pinned to the head sha so
 * GitLab refuses (409) if somebody pushed in the meantime. "Request changes"
 * has no REST call this app can rely on across the GitLab versions in use, so
 * the note is prefixed to say so and the result says plainly that GitLab was
 * not asked to set a reviewer state.
 */

/** What has to be known about the change at the moment of sending. Read fresh; see `gather`. */
export interface Facts {
  head: string
  /** Open, closed or merged, as the forge said just now. */
  state?: ChangeState
  base: string
  start: string
  /** The change's commits, with parents: what decides how an old-side commit comment maps on GitHub. */
  commits: { sha: string; parents: string[] }[]
  /** GitLab's earlier diff versions, read only when a comment was written against an older head. */
  versions?: { head: string; base: string; start: string }[]
}

/** One comment as a tracker wants it, with the draft id it came from so it can be stamped. */
export interface Inline {
  id: string
  payload: Record<string, unknown>
}

export type GithubEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'

export type Step =
  /** A `COMMENT` review at a commit that is not the head. */
  | { kind: 'github-review'; path: string; commitId: string; inline: Inline[] }
  /** The review at the head: verdict, summary, the head's comments, and whatever was folded on the way. */
  | { kind: 'github-final'; path: string; commitId: string; event: GithubEvent; summary: string; inline: Inline[] }
  | { kind: 'gitlab-thread'; path: string; inline: Inline }
  /** The summary as a note, with whatever was folded. `prefix` is how "request changes" is said. */
  | { kind: 'gitlab-note'; path: string; summary: string; prefix: string }
  | { kind: 'gitlab-approve'; path: string; payload: { sha: string } }

export interface Plan {
  forge: Target['forge']
  verdict: Verdict
  head: string
  steps: Step[]
  /** Comments known in advance to have no place on the tracker, with why. They go straight into the summary. */
  fold: { id: string; why: string }[]
  /** The ids this plan sends, in order. Exactly the unsent comments that were asked for. */
  ids: string[]
}

export type Planned = { ok: true; plan: Plan } | { ok: false; error: string }

const GITHUB_EVENT: Record<Verdict, GithubEvent> = { approve: 'APPROVE', 'request-changes': 'REQUEST_CHANGES', comment: 'COMMENT' }

/** How GitLab is told changes are wanted: in words, at the top of the note, since there is no state to set. */
export const CHANGES_REQUESTED = '**Changes requested.**'

/* ------------------------------------------------------------------ *
 * Placing one comment
 * ------------------------------------------------------------------ */

const parentOf = (comment: Comment, facts: Facts): string | null =>
  comment.parent ?? facts.commits.find((c) => c.sha === comment.commit)?.parents[0] ?? null

/** Where GitHub should be told a comment is. See the essay at the top for why each branch is what it is. */
export function githubPlace(comment: Comment, facts: Facts): { commitId: string; side: 'RIGHT' | 'LEFT' } {
  if (comment.view === 'all') return { commitId: comment.commit, side: comment.side === 'new' ? 'RIGHT' : 'LEFT' }
  if (comment.side === 'new') return { commitId: comment.commit, side: 'RIGHT' }
  const parent = parentOf(comment, facts)
  const parentIsInTheChange = parent !== null && facts.commits.some((c) => c.sha === parent)
  return parentIsInTheChange ? { commitId: parent, side: 'RIGHT' } : { commitId: comment.commit, side: 'LEFT' }
}

function githubInline(comment: Comment, side: 'RIGHT' | 'LEFT'): Inline {
  return {
    id: comment.id,
    payload: {
      path: comment.path,
      line: comment.line,
      side,
      /* Both ends of a range are on one side here: the anchoring rule only
         ever makes a range within one column of one hunk. */
      ...(comment.startLine !== undefined ? { start_line: comment.startLine, start_side: side } : {}),
      body: comment.body,
    },
  }
}

function gitlabInline(comment: Comment, facts: Facts): Inline | { fold: string } {
  let refs: { base: string; start: string; head: string }
  let commitId: string | undefined
  if (comment.view === 'all') {
    if (comment.commit === facts.head) refs = { base: facts.base, start: facts.start, head: facts.head }
    else {
      /* Written against a head the merge request has since moved past. Its
         line numbers are from THAT diff, so it must be filed against that
         diff's three commits or not placed at all — never against today's,
         where the same numbers are other lines. */
      const version = facts.versions?.find((v) => v.head === comment.commit)
      if (!version) return { fold: `it was written against ${short(comment.commit)}, a version of the merge request GitLab no longer lists` }
      refs = version
    }
  } else {
    const parent = parentOf(comment, facts)
    if (!parent) return { fold: `the parent of ${short(comment.commit)} is not known, and a position on one commit’s diff needs it` }
    refs = { base: parent, start: parent, head: comment.commit }
    commitId = comment.commit
  }
  /* Which numbers to send is decided by what kind of line it is, as GitLab's
     documentation puts it: added — new only; removed — old only; unchanged —
     both. `otherLine` is present exactly when the line is unchanged. */
  const lines =
    comment.otherLine !== undefined
      ? comment.side === 'new'
        ? { new_line: comment.line, old_line: comment.otherLine }
        : { old_line: comment.line, new_line: comment.otherLine }
      : comment.side === 'new'
        ? { new_line: comment.line }
        : { old_line: comment.line }
  return {
    id: comment.id,
    payload: {
      body: comment.body,
      ...(commitId ? { commit_id: commitId } : {}),
      position: {
        position_type: 'text',
        base_sha: refs.base,
        start_sha: refs.start,
        head_sha: refs.head,
        old_path: comment.oldPath ?? comment.path,
        new_path: comment.path,
        ...lines,
      },
    },
  }
}

/* ------------------------------------------------------------------ *
 * The plan
 * ------------------------------------------------------------------ */

export const gitlabProject = (target: Target) => `projects/${encodeURIComponent(target.repo)}/merge_requests/${target.number}`

/**
 * The requests that sending this draft would make. Pure.
 *
 * `ids` is what the person was shown in the confirmation. Only those are sent,
 * and only the ones still unsent: a comment an agent added between the two
 * presses is not swept along, and a comment already on the tracker is never
 * posted a second time however often Send is pressed.
 */
export function plan(target: Target, draft: Draft, facts: Facts, ids?: readonly string[]): Planned {
  const verdict = draft.verdict
  if (!verdict) return { ok: false, error: 'Choose a verdict first: comment, approve or request changes.' }

  const wanted = ids ? new Set(ids) : null
  const sending = draft.comments.filter((c) => !c.sent && (wanted === null || wanted.has(c.id)))
  const summary = draft.summary.trim()

  if (!sending.length && !summary && verdict === 'comment') {
    return { ok: false, error: 'There is nothing to send: no unsent comments, no summary, and no verdict beyond “comment”.' }
  }

  const fold: Plan['fold'] = []
  const steps: Step[] = []

  if (target.forge === 'github') {
    /* GitHub's own rule, said here rather than learned from a 422 after the
       per-commit reviews have already gone out. */
    if (verdict === 'request-changes' && !summary) {
      return { ok: false, error: 'GitHub does not accept a request for changes without a summary saying what should change. Write one first.' }
    }
    const path = `repos/${target.repo}/pulls/${target.number}/reviews`
    const groups = new Map<string, Inline[]>()
    for (const comment of sending) {
      const place = githubPlace(comment, facts)
      const group = groups.get(place.commitId) ?? []
      group.push(githubInline(comment, place.side))
      groups.set(place.commitId, group)
    }
    /* Oldest commit first, the order the change was written in. A commit the
       change no longer lists (a head from before a force-push) goes before
       them all: it is the oldest thing here in every sense that matters. */
    const order = (sha: string) => facts.commits.findIndex((c) => c.sha === sha)
    const others = [...groups.keys()].filter((sha) => sha !== facts.head).sort((a, b) => order(a) - order(b))
    for (const commitId of others) steps.push({ kind: 'github-review', path, commitId, inline: groups.get(commitId)! })
    steps.push({ kind: 'github-final', path, commitId: facts.head, event: GITHUB_EVENT[verdict], summary, inline: groups.get(facts.head) ?? [] })
  } else {
    const base = gitlabProject(target)
    for (const comment of sending) {
      const made = gitlabInline(comment, facts)
      if ('fold' in made) fold.push({ id: comment.id, why: made.fold })
      else steps.push({ kind: 'gitlab-thread', path: `${base}/discussions`, inline: made })
    }
    steps.push({ kind: 'gitlab-note', path: `${base}/notes`, summary, prefix: verdict === 'request-changes' ? CHANGES_REQUESTED : '' })
    /* Last, and pinned to the head that was just read: an approval is of
       particular commits, and GitLab answers 409 rather than approve ones
       pushed since. */
    if (verdict === 'approve') steps.push({ kind: 'gitlab-approve', path: `${base}/approve`, payload: { sha: facts.head } })
  }

  return { ok: true, plan: { forge: target.forge, verdict, head: facts.head, steps, fold, ids: sending.map((c) => c.id) } }
}

/* ------------------------------------------------------------------ *
 * Folding
 * ------------------------------------------------------------------ */

/**
 * A comment the tracker would not put on its line, as text for the summary.
 *
 * Everything a reader needs to find the place by hand: the file, the line (or
 * range) and which column it is from, the commit whose diff it was written
 * against, and the source itself, quoted. Then the comment.
 */
export function foldText(comment: Comment): string {
  const lines = comment.startLine !== undefined ? `lines ${comment.startLine}–${comment.line}` : `line ${comment.line}`
  const where = comment.view === 'all' ? `in the whole change at \`${short(comment.commit)}\`` : `in commit \`${short(comment.commit)}\``
  const quote = comment.quote
    ? `${comment.quote
        .split('\n')
        .slice(0, 12)
        .map((line) => `> \`${line.slice(0, 200).replace(/`/g, 'ˋ')}\``)
        .join('\n')}\n\n`
    : ''
  return `**\`${comment.path}\`, ${lines}** (${comment.side === 'old' ? 'old side, removed' : 'new side'}) ${where}\n\n${quote}${comment.body}`
}

/** The body of the final review or note: the summary, then every folded comment, each under a rule. */
export function composeBody(summary: string, folded: readonly Comment[], prefix = ''): string {
  const parts: string[] = []
  const head = [prefix, summary.trim()].filter(Boolean).join('\n\n')
  if (head) parts.push(head)
  if (folded.length) {
    parts.push(
      `_${folded.length === 1 ? 'One comment' : `${folded.length} comments`} could not be attached to ${folded.length === 1 ? 'its line' : 'their lines'} by the tracker, so ${folded.length === 1 ? 'it is' : 'they are'} written out here._`,
    )
    for (const comment of folded) parts.push(foldText(comment))
  }
  return parts.join('\n\n---\n\n')
}
