import type { Target } from '../forge/locate.ts'
import { commits as readCommits, describe, ghApi, glabApi, isSha, type Read } from '../forge/read.ts'
import type { Ran, Run, Runner } from '../forge/run.ts'

import { short, type Comment, type Draft, type Sent } from './shape.ts'
import { composeBody, gitlabProject, type Facts, type Inline, type Plan } from './send-plan.ts'

export { CHANGES_REQUESTED, composeBody, foldText, githubPlace, plan } from './send-plan.ts'
export type { Facts, GithubEvent, Inline, Plan, Planned, Step } from './send-plan.ts'

/* ------------------------------------------------------------------ *
 * The executor
 * ------------------------------------------------------------------ */

/** A POST, with the body on stdin. The only place in this module a request that changes a tracker is built. */
export function post(target: Target, path: string, payload: unknown): Run {
  const body = JSON.stringify(payload)
  if (target.forge === 'github') return { ...ghApi(path, ['--method', 'POST', '--input', '-']), stdin: body }
  /* `glab api --input` sends the bytes as they are and does not say what they
     are; without the header GitLab reads a JSON body as a form and finds no
     parameters in it. */
  return { ...glabApi(target, path, ['--method', 'POST', '--input', '-', '-H', 'Content-Type: application/json']), stdin: body }
}

export interface Report {
  /** Comments now on the tracker on their own lines. */
  posted: string[]
  /** Comments now on the tracker as text in the summary. */
  folded: string[]
  /** Comments that were to be sent and were not. Still unsent in the draft. */
  unsent: string[]
  /** Whether the summary went out, and whether the verdict did. */
  summarySent: boolean
  verdictSent: boolean
  /** True when every step ran to its end. False means it stopped, and `error` says at what. */
  complete: boolean
  /** The tracker's own words for what stopped it. */
  error: string | null
  /** The whole outcome in sentences, for the page and for the draft's history. */
  notes: string[]
}

export interface Hooks {
  /** Record that these comments are on the tracker. Called the moment a request succeeds, not at the end. */
  stamp(ids: readonly string[], sent: Sent): void
  /** Record that the summary has been posted, so a later press does not post it again. */
  summarySent(): void
  now(): string
}

/**
 * Whether a refusal means "that comment cannot go on that line".
 *
 * GitHub says 422 for a line outside its diff. GitLab says 400 for a position
 * it cannot resolve (`line_code` invalid) and 422 on some versions. Anything
 * else — no login, no permission, no network, a server error — is a send that
 * FAILED, and folding then would rewrite somebody's inline comments into a
 * wall of text because their token expired.
 */
const unplaceable = (ran: Extract<Ran, { ok: false }>, forge: Target['forge']): boolean =>
  forge === 'github' ? ran.status === 422 : ran.status === 400 || ran.status === 422

/**
 * A failure with no HTTP status is one where nobody knows what the tracker did.
 *
 * A timeout or a dropped connection after the request left may have posted the
 * comment. This app will not guess, and it will not retry — it stops, leaves
 * the comment unsent in the draft, and says to look before pressing again.
 */
const unknownFate = (ran: Extract<Ran, { ok: false }>) =>
  ran.status === null ? ' Nothing came back, so this may or may not have reached the tracker: look there before sending again.' : ''

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

function parsed(text: string): Record<string, unknown> | null {
  try {
    return record(JSON.parse(text))
  } catch {
    return null
  }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * Run a plan.
 *
 * Never throws, and never repeats a request. Each success is stamped into the
 * draft through `hooks` AT ONCE, so if this process dies between two requests
 * the draft on disk already says which comments are on the tracker — which is
 * the difference between "press Send again for the rest" and posting
 * everything twice.
 *
 * On a failure that is not a placement refusal it STOPS. Later steps are not
 * attempted, least of all the verdict: an approval posted after the comments
 * explaining it failed to post is the outcome this ordering exists to prevent.
 */
export async function execute(run: Runner, target: Target, made: Plan, draft: Draft, hooks: Hooks): Promise<Report> {
  const byId = new Map(draft.comments.map((c) => [c.id, c]))
  const tracker = target.forge === 'github' ? 'GitHub' : 'GitLab'
  const posted: string[] = []
  const foldedSent: string[] = []
  const notes: string[] = []
  /* Comments waiting to be written into the final body. Not stamped until that
     body is on the tracker: until then they have not been said anywhere. */
  const toFold: Comment[] = []
  let refusal: string | null = null
  let summarySent = false
  let verdictSent = false
  let error: string | null = null

  for (const one of made.fold) {
    const comment = byId.get(one.id)
    if (comment) toFold.push(comment)
    notes.push(`A comment on ${comment?.path ?? 'a file'} was written into the summary instead of onto its line: ${one.why}.`)
  }

  const comments = (inline: readonly Inline[]) => inline.map((i) => byId.get(i.id)).filter((c): c is Comment => c !== undefined)
  const ids = (inline: readonly Inline[]) => inline.map((i) => i.id)

  const stop = (what: string, ran: Extract<Ran, { ok: false }>) => {
    error = `${what}: ${ran.error}${unknownFate(ran)}`
  }

  const stampFolded = (at: string, url: string | undefined) => {
    if (!toFold.length) return
    const folded = toFold.map((c) => c.id)
    hooks.stamp(folded, { at, ...(url ? { url } : {}), folded: true })
    foldedSent.push(...folded)
    toFold.length = 0
  }

  for (const step of made.steps) {
    if (error) break

    if (step.kind === 'github-review') {
      const ran = await run(post(target, step.path, { commit_id: step.commitId, event: 'COMMENT', comments: step.inline.map((i) => i.payload) }))
      if (ran.ok) {
        const url = parsed(ran.text)?.html_url
        hooks.stamp(ids(step.inline), { at: hooks.now(), ...(typeof url === 'string' ? { url: url.slice(0, 600) } : {}) })
        posted.push(...ids(step.inline))
      } else if (unplaceable(ran, target.forge)) {
        toFold.push(...comments(step.inline))
        refusal = ran.error
      } else stop(`The comments on commit ${short(step.commitId)} were not posted`, ran)
      continue
    }

    if (step.kind === 'github-final') {
      const attempt = async (inline: readonly Inline[], folded: readonly Comment[]) => {
        const body = composeBody(step.summary, folded)
        /* A `COMMENT` review with no body and no comments is nothing, and
           GitHub refuses it. It arises honestly — every comment belonged to an
           earlier commit and there was no summary — and then there is simply
           no final review to post. */
        if (!body && !inline.length && step.event === 'COMMENT') return 'nothing' as const
        return run(
          post(target, step.path, {
            commit_id: step.commitId,
            event: step.event,
            ...(body ? { body } : {}),
            comments: inline.map((i) => i.payload),
          }),
        )
      }
      let inline: readonly Inline[] = step.inline
      let ran = await attempt(inline, toFold)
      if (ran !== 'nothing' && !ran.ok && unplaceable(ran, target.forge) && inline.length) {
        /* GitHub refused the review, and the likeliest reason is a comment it
           cannot place. It does not say which, so the whole group goes into
           the body and the review is tried ONCE more with no inline comments.
           If the refusal was about something else (approving one's own pull
           request is also a 422), the second answer says so in GitHub's words
           and that is what is reported. */
        refusal = ran.error
        toFold.push(...comments(inline))
        inline = []
        ran = await attempt(inline, toFold)
      }
      if (ran === 'nothing') {
        verdictSent = true
        continue
      }
      if (!ran.ok) {
        stop('The review was not posted', ran)
        continue
      }
      const at = hooks.now()
      const html = parsed(ran.text)?.html_url
      const url = typeof html === 'string' ? html.slice(0, 600) : undefined
      if (inline.length) {
        hooks.stamp(ids(inline), { at, ...(url ? { url } : {}) })
        posted.push(...ids(inline))
      }
      stampFolded(at, url)
      if (step.summary) hooks.summarySent()
      summarySent = Boolean(step.summary)
      verdictSent = true
      continue
    }

    if (step.kind === 'gitlab-thread') {
      const ran = await run(post(target, step.path, step.inline.payload))
      if (ran.ok) {
        const first = Array.isArray(parsed(ran.text)?.notes) ? record((parsed(ran.text)!.notes as unknown[])[0]) : null
        const note = typeof first?.id === 'number' ? `${draft.change.url}#note_${first.id}` : undefined
        hooks.stamp([step.inline.id], { at: hooks.now(), ...(note ? { url: note } : {}) })
        posted.push(step.inline.id)
      } else if (unplaceable(ran, target.forge)) {
        toFold.push(...comments([step.inline]))
        refusal = ran.error
      } else stop(`A comment on ${byId.get(step.inline.id)?.path ?? 'a file'} was not posted`, ran)
      continue
    }

    if (step.kind === 'gitlab-note') {
      const body = composeBody(step.summary, toFold, step.prefix)
      if (!body) continue
      const ran = await run(post(target, step.path, { body }))
      if (!ran.ok) {
        stop('The summary was not posted', ran)
        continue
      }
      const id = parsed(ran.text)?.id
      stampFolded(hooks.now(), typeof id === 'number' ? `${draft.change.url}#note_${id}` : undefined)
      hooks.summarySent()
      summarySent = true
      continue
    }

    /* gitlab-approve */
    const ran = await run(post(target, step.path, step.payload))
    if (ran.ok) verdictSent = true
    else stop('The approval was not given', ran)
  }

  /* On GitLab a verdict that is not an approval has no request of its own: it
     is "sent" when everything that says it has gone. */
  if (!error && target.forge === 'gitlab' && made.verdict !== 'approve') verdictSent = true

  const done = new Set([...posted, ...foldedSent])
  const unsent = made.ids.filter((id) => !done.has(id))

  if (posted.length) notes.push(`${count(posted.length, 'comment')} ${posted.length === 1 ? 'was' : 'were'} posted to ${tracker} on ${posted.length === 1 ? 'its line' : 'their lines'}.`)
  if (foldedSent.length) {
    notes.push(
      `${count(foldedSent.length, 'comment')} could not be placed on ${foldedSent.length === 1 ? 'its line' : 'their lines'} and ${foldedSent.length === 1 ? 'was' : 'were'} written into the summary instead, with the file, line, commit and quoted source.${refusal ? ` ${tracker} said: ${refusal}` : ''}`,
    )
  }
  if (verdictSent && !error) {
    if (target.forge === 'github') notes.push(`The review was submitted as “${made.verdict}”.`)
    else if (made.verdict === 'approve') notes.push('The merge request was approved.')
    else if (made.verdict === 'request-changes') {
      notes.push(
        'GitLab was not asked to set a reviewer state: “request changes” is said in words at the top of the summary note, because GitLab has no call for it that works across the versions in use.',
      )
    }
  }
  if (error) {
    notes.push(error)
    notes.push(
      unsent.length
        ? `Sending stopped there. ${count(unsent.length, 'comment')} ${unsent.length === 1 ? 'was' : 'were'} not sent and ${unsent.length === 1 ? 'is' : 'are'} still in the draft${verdictSent ? '' : ', and the verdict was not submitted'}. Pressing Send again sends only what is left.`
        : `Sending stopped there${verdictSent ? '' : ', and the verdict was not submitted'}. Pressing Send again sends only what is left.`,
    )
  }

  return { posted, folded: foldedSent, unsent, summarySent, verdictSent, complete: error === null, error, notes }
}

/* ------------------------------------------------------------------ *
 * The facts, read fresh
 * ------------------------------------------------------------------ */

/** GitLab's list of a merge request's diff versions, each with the three commits its diff was made from. */
export function readVersions(answer: string): NonNullable<Facts['versions']> {
  let body: unknown
  try {
    body = JSON.parse(answer)
  } catch {
    return []
  }
  if (!Array.isArray(body)) return []
  const out: NonNullable<Facts['versions']> = []
  for (const raw of body.slice(0, 200)) {
    const one = record(raw)
    if (one && isSha(one.head_commit_sha) && isSha(one.base_commit_sha) && isSha(one.start_commit_sha)) {
      out.push({ head: one.head_commit_sha, base: one.base_commit_sha, start: one.start_commit_sha })
    }
  }
  return out
}

/**
 * What the change is RIGHT NOW, asked of the tracker just before sending.
 *
 * Not taken from the page and not taken from a cache: the head decides which
 * review carries the verdict and what an approval approves, and the only
 * honest source for it at the moment of sending is the forge.
 *
 * The versions are read only when some comment needs them, and a failure to
 * read them is not a failure to send — the comments that needed one are folded
 * with the reason, which is the same outcome as GitLab not having the version.
 */
export async function gather(run: Runner, target: Target, draft: Draft): Promise<Read<Facts>> {
  const described = await describe(run, target)
  if (!described.ok) return described
  const listed = await readCommits(run, target)
  if (!listed.ok) return listed
  const facts: Facts = {
    head: described.value.head,
    state: described.value.state,
    base: described.value.base,
    start: described.value.start,
    commits: listed.value.commits.map((c) => ({ sha: c.sha, parents: c.parents })),
  }
  const needsVersions = target.forge === 'gitlab' && draft.comments.some((c) => !c.sent && c.view === 'all' && c.commit !== facts.head)
  if (needsVersions) {
    const ran = await run(glabApi(target, `${gitlabProject(target)}/versions`))
    facts.versions = ran.ok ? readVersions(ran.text) : []
  }
  return { ok: true, value: facts }
}
