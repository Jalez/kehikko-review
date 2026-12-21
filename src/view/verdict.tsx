import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { proposalBody } from '../../review/draft.ts'
import { MAX_SUMMARY, short, type Draft, type Proposal, type Verdict } from '../../review/shape.ts'
import { SMALL } from './comment.tsx'

export const VERDICT_WORD: Record<Verdict, string> = { comment: 'Comment', approve: 'Approve', 'request-changes': 'Request changes' }

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function VerdictEditor({ draft, summary, stale, disabled, onVerdict, onChange, onBlur, onTake }: {
  draft: Draft
  summary: string
  stale: boolean
  disabled: boolean
  onVerdict(verdict: Verdict): void
  onChange(text: string): void
  onBlur(): void
  onTake?: (which: 'summary' | 'verdict') => Promise<void>
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5 rounded-md border bg-card p-2" aria-label="Verdict and summary">
      <h3 className="text-[0.75rem] font-semibold">Verdict and summary</h3>
      <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="Verdict">
        {(Object.keys(VERDICT_WORD) as Verdict[]).map((verdict) => (
          <Button
            key={verdict}
            type="button"
            role="radio"
            aria-checked={draft.verdict === verdict}
            variant={draft.verdict === verdict ? 'default' : 'outline'}
            size="sm"
            className={SMALL}
            disabled={disabled}
            onClick={() => onVerdict(verdict)}
          >
            {VERDICT_WORD[verdict]}
          </Button>
        ))}
      </div>
      <label htmlFor="summary" className="text-muted-foreground">
        Summary — the review’s overall comment
      </label>
      <textarea
        id="summary"
        value={summary}
        rows={3}
        maxLength={MAX_SUMMARY}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        /* Saved when the box is left, not on every key: each save is a write to a file in the
           project, and an agent reading the review mid-word gains nothing from half a sentence. */
        onBlur={onBlur}
        className="w-full min-w-0 resize-y rounded-md border bg-background px-2 py-1 text-[0.75rem] leading-snug outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {stale ? (
        <p data-testid="summary-stale" className="rounded-md border border-del-mark/50 bg-del px-2 py-1">
          The saved summary was changed after these words were typed. It now says: “
          {draft.summary.length > 160 ? `${draft.summary.slice(0, 159)}…` : draft.summary}” — leaving this box, or sending, replaces that.
        </p>
      ) : null}
      {draft.proposal ? (
        <ProposalBox proposal={draft.proposal} yours={summary} disabled={disabled || !onTake} onTake={onTake} />
      ) : null}
    </section>
  )
}

/**
 * A review run's proposed summary and verdict, BESIDE the person's: never written into theirs except
 * by their own press. "Use this summary" asks first when their box has words in it.
 */
function ProposalBox({ proposal, yours, disabled, onTake }: { proposal: Proposal; yours: string; disabled: boolean; onTake?(which: 'summary' | 'verdict'): Promise<void> }) {
  const [armed, setArmed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const body = proposalBody(proposal)
  const asks = yours.trim() !== '' && yours !== body
  const take = (which: 'summary' | 'verdict') => {
    setError(null)
    setArmed(false)
    onTake?.(which).catch((e: unknown) => setError(say(e)))
  }
  return (
    <div data-testid="proposal" className="flex min-w-0 flex-col gap-1 rounded-md border border-agent/50 bg-background p-2">
      <p className="font-semibold">
        Proposed by review run {proposal.run}
        <span className="font-normal text-muted-foreground"> — at {short(proposal.head)}, beside your summary and verdict</span>
      </p>
      <p>
        Verdict: <strong>{VERDICT_WORD[proposal.verdict]}</strong>
      </p>
      <p className="text-muted-foreground">
        {proposal.door === 'one-way' ? 'One-way: hard or impossible to undo, so it waits for you.' : 'Two-way: cheap to undo.'}
        {proposal.uiux ? ' It touches what people see, so it waits for you.' : ''}
      </p>
      <p className="min-w-0 whitespace-pre-wrap text-[0.75rem] leading-snug [overflow-wrap:anywhere]">{proposal.summary}</p>
      {proposal.pathToSuccess.length ? (
        <>
          <p className="font-semibold">To get this approved:</p>
          <ol className="list-decimal pl-4">
            {proposal.pathToSuccess.map((step, at) => (
              <li key={at} className="[overflow-wrap:anywhere]">
                {step}
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {proposal.sent ? (
        <p>
          Sent by an automated run at {proposal.sent.at}, at {short(proposal.sent.head)}.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-md border border-del-mark/50 bg-del px-2 py-1">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(SMALL, armed && 'text-destructive')}
          disabled={disabled}
          onBlur={() => setArmed(false)}
          onClick={() => (asks && !armed ? setArmed(true) : take('summary'))}
        >
          {armed ? 'Replace your summary?' : 'Use this summary'}
        </Button>
        <Button type="button" variant="outline" size="sm" className={SMALL} disabled={disabled} onClick={() => take('verdict')}>
          Use this verdict
        </Button>
      </div>
    </div>
  )
}
