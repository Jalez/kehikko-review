import {
  DOORS,
  EVIDENCE_KINDS,
  MAX_CHALLENGE,
  MAX_CHECKLIST,
  MAX_CHECKLIST_ITEM,
  MAX_EVIDENCE,
  MAX_EVIDENCE_QUOTE,
  MAX_PATH_STEP,
  MAX_PATH_STEPS,
  MAX_REASON,
  MAX_REF,
  RULINGS,
  RUN,
  SEVERITIES,
  MAX_SUMMARY,
  VERDICTS,
  type Changed,
  type Draft,
  type Evidence,
  type Meta,
  type Proposal,
} from './shape.ts'

export const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

/* ------------------------------------------------------------------ *
 * What a review run says, checked
 * ------------------------------------------------------------------ */

type Checked<K extends string, T> = ({ ok: true } & Record<K, T>) | { ok: false; error: string }

const text = (value: unknown, max: number, name: string, required: boolean): { ok: true; value: string | undefined } | { ok: false; error: string } => {
  if (value === undefined || value === null) return required ? { ok: false, error: `${name} is required.` } : { ok: true, value: undefined }
  if (typeof value !== 'string') return { ok: false, error: `${name} is text.` }
  const trimmed = value.trim()
  if (required && !trimmed) return { ok: false, error: `${name} is empty.` }
  if (trimmed.length > max) return { ok: false, error: `${name} is at most ${max} characters; that one is ${trimmed.length}.` }
  return { ok: true, value: trimmed || undefined }
}

export const RUN_SAYS = 'A run is named by an id of letters, digits and . _ : - (at most 80), the one whoever runs it gave it.'

export const runOf = (value: unknown): string | null => (typeof value === 'string' && RUN.test(value) ? value : null)

/**
 * A point's meta as a tool call gave it, checked field by field against the contract. Strict: a
 * refusal says which part is wrong, because the caller is a program that can fix it.
 */
export function metaOf(value: unknown): Checked<'meta', Meta> {
  const one = record(value)
  if (!one) return { ok: false, error: 'meta is an object: { run, severity, evidence, challenge?, ruling, reason, checklist? }.' }
  const run = runOf(one.run)
  if (!run) return { ok: false, error: `meta.run: ${RUN_SAYS}` }
  const severity = SEVERITIES.find((s) => s === one.severity)
  if (!severity) return { ok: false, error: `meta.severity is one of ${SEVERITIES.join(', ')}.` }
  const ruling = RULINGS.find((r) => r === one.ruling)
  if (!ruling) return { ok: false, error: `meta.ruling is one of ${RULINGS.join(', ')}.` }
  if (!Array.isArray(one.evidence) || !one.evidence.length || one.evidence.length > MAX_EVIDENCE) {
    return { ok: false, error: `meta.evidence is a list of 1 to ${MAX_EVIDENCE} sources: a point with no source is not kept.` }
  }
  const evidence: Evidence[] = []
  for (const raw of one.evidence) {
    const e = record(raw)
    const kind = EVIDENCE_KINDS.find((k) => k === e?.kind)
    const ref = text(e?.ref, MAX_REF, 'meta.evidence[].ref', true)
    const quote = text(e?.quote, MAX_EVIDENCE_QUOTE, 'meta.evidence[].quote', false)
    if (!kind) return { ok: false, error: `meta.evidence[].kind is one of ${EVIDENCE_KINDS.join(', ')}.` }
    if (!ref.ok) return ref
    if (!quote.ok) return quote
    evidence.push({ kind, ref: ref.value!, ...(quote.value ? { quote: quote.value } : {}) })
  }
  const reason = text(one.reason, MAX_REASON, 'meta.reason', true)
  if (!reason.ok) return reason
  const challenge = text(one.challenge, MAX_CHALLENGE, 'meta.challenge', false)
  if (!challenge.ok) return challenge
  let checklist: string[] | undefined
  if (one.checklist !== undefined && one.checklist !== null) {
    if (!Array.isArray(one.checklist) || one.checklist.length > MAX_CHECKLIST || !one.checklist.every((c) => typeof c === 'string' && c.trim() && c.length <= MAX_CHECKLIST_ITEM)) {
      return { ok: false, error: `meta.checklist is a list of at most ${MAX_CHECKLIST} checklist item ids or texts, each at most ${MAX_CHECKLIST_ITEM} characters.` }
    }
    checklist = (one.checklist as string[]).map((c) => c.trim())
  }
  return {
    ok: true,
    meta: { run, severity, evidence, ...(challenge.value ? { challenge: challenge.value } : {}), ruling, reason: reason.value!, ...(checklist?.length ? { checklist } : {}) },
  }
}

/** What `propose_review` is given, before the server adds the head and the time. */
export type ProposalInput = Omit<Proposal, 'head' | 'at' | 'taken' | 'sent'>

/** A proposal as a tool call gave it, checked against the contract. */
export function proposalOf(value: unknown): Checked<'proposal', ProposalInput> {
  const one = record(value)
  if (!one) return { ok: false, error: 'A proposal is { run, summary, verdict, door, uiux, pathToSuccess }.' }
  const run = runOf(one.run)
  if (!run) return { ok: false, error: `run: ${RUN_SAYS}` }
  const summary = text(one.summary, MAX_SUMMARY, 'summary', true)
  if (!summary.ok) return summary
  const verdict = VERDICTS.find((v) => v === one.verdict)
  if (!verdict) return { ok: false, error: `verdict is one of ${VERDICTS.join(', ')}.` }
  const door = DOORS.find((d) => d === one.door)
  if (!door) return { ok: false, error: `door is one of ${DOORS.join(', ')}: whether the change is hard to undo (one-way) or cheap to undo (two-way).` }
  if (typeof one.uiux !== 'boolean') return { ok: false, error: 'uiux is true or false: whether the change touches what people see.' }
  if (!Array.isArray(one.pathToSuccess) || one.pathToSuccess.length > MAX_PATH_STEPS) {
    return { ok: false, error: `pathToSuccess is a list of at most ${MAX_PATH_STEPS} steps: exactly the required points.` }
  }
  const steps: string[] = []
  for (const step of one.pathToSuccess) {
    const got = text(step, MAX_PATH_STEP, 'pathToSuccess[]', true)
    if (!got.ok) return got
    steps.push(got.value!)
  }
  if (verdict === 'request-changes' && !steps.length) {
    return { ok: false, error: 'A request for changes ends with “To get this approved:” — pathToSuccess needs at least one step.' }
  }
  return { ok: true, proposal: { run, summary: summary.value!, verdict, door, uiux: one.uiux, pathToSuccess: steps } }
}

/** The text a proposal would be posted as: its summary, then "To get this approved:" and the steps, numbered. */
export function proposalBody(proposal: Pick<Proposal, 'summary' | 'pathToSuccess'>): string {
  const summary = proposal.summary.trim()
  if (!proposal.pathToSuccess.length) return summary
  return `${summary}\n\n**To get this approved:**\n\n${proposal.pathToSuccess.map((step, at) => `${at + 1}. ${step}`).join('\n')}`
}

/**
 * Keep a run's proposal beside the person's summary and verdict. The person's are not read or
 * written here, whatever they hold. A newer run's proposal replaces an older one; a proposal that
 * has been sent is not replaced by its own run, because the record of what was sent must stay true.
 */
export function proposeReview(draft: Draft, input: ProposalInput, head: string, now: string): Changed {
  if (draft.proposal?.sent && draft.proposal.run === input.run) {
    return { ok: false, error: `Run ${input.run}’s review has already been sent. Start a new run to propose another.` }
  }
  return { ok: true, draft: { ...draft, proposal: { ...input, head, at: now } } }
}

/**
 * The person takes the proposal's summary or verdict into their own. Their press, so it replaces
 * what was there (the page asks first when there were words). Named by run, so a page drawn before
 * a newer run cannot take that run's words without having shown them.
 */
export function takeProposal(draft: Draft, which: 'summary' | 'verdict', run: unknown, now: string): Changed {
  const proposal = draft.proposal
  if (!proposal) return { ok: false, error: 'There is no proposed review to take.' }
  if (proposal.run !== run) return { ok: false, error: 'The proposal changed after you looked at it (a newer run proposed another). Read it again.' }
  if (which === 'summary') {
    const summary = proposalBody(proposal).slice(0, MAX_SUMMARY)
    return { ok: true, draft: { ...draft, summary, summaryBy: 'person', proposal: { ...proposal, taken: { ...proposal.taken, summary: now } } } }
  }
  if (which === 'verdict') {
    return { ok: true, draft: { ...draft, verdict: proposal.verdict, verdictBy: 'person', proposal: { ...proposal, taken: { ...proposal.taken, verdict: now } } } }
  }
  return { ok: false, error: 'Take the summary or the verdict.' }
}
