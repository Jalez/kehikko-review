import { useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { MAX_BODY, type ReplyDraft } from '../../review/shape.ts'

import { SMALL, Who } from './comment.tsx'
import { OutLink } from './out-link.tsx'

/**
 * Replies to threads on the tracker: drafted by the person (Draft reply, under a thread in the
 * diff) or by an agent (`/review-reply`). Each sits under its thread; this list holds only those
 * whose thread is not drawn. Nothing is posted from here: the person's own replies and an agent's
 * they approved go out with the review, on Send, after the one confirmation.
 */

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function Replies({
  replies,
  tracker,
  onReword,
  onDrop,
  onKeep,
}: {
  replies: readonly ReplyDraft[]
  tracker: 'GitHub' | 'GitLab'
  onReword(id: string, body: string, todo: string): Promise<void>
  onDrop(id: string): Promise<void>
  onKeep(id: string): Promise<void>
}) {
  if (!replies.length) return null
  return (
    <section className="flex min-w-0 flex-col gap-1.5" aria-label="Replies">
      <h3 className="text-[0.75rem] font-semibold">
        Replies to your reviewers
        <span className="font-normal text-muted-foreground"> — {replies.filter((r) => !r.sent).length} waiting</span>
      </h3>
      <ul className="flex min-w-0 flex-col gap-1.5">
        {replies.map((reply) => (
          <li key={reply.id} className="min-w-0">
            <ReplyCard reply={reply} tracker={tracker} onReword={onReword} onDrop={onDrop} onKeep={onKeep} />
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Whether an agent's reply still waits for the person's approval. */
export const replyWaits = (reply: ReplyDraft): boolean => reply.by === 'agent' && !reply.sent && !reply.editedAt && !reply.kept

function useReplyAction() {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const act = (does: () => Promise<void>, after?: () => void) => {
    setBusy(true)
    setError(null)
    does()
      .then(() => after?.())
      .catch((e: unknown) => setError(say(e)))
      .finally(() => {
        setBusy(false)
        setArmed(false)
      })
  }
  return { armed, setArmed, busy, error, act }
}

function ReplyHeading({ reply, quoted }: { reply: ReplyDraft; quoted: boolean }) {
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Who by={reply.editedAt ? 'person' : reply.by} />
        <Badge variant={reply.sent ? 'secondary' : 'outline'} className="px-1.5 text-[0.65rem]">
          {reply.sent ? 'posted' : replyWaits(reply) ? 'draft' : 'goes with your review'}
        </Badge>
        <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={reply.where}>
          {reply.where}
        </span>
        {reply.sent?.url ? (
          <OutLink href={reply.sent.url}>on the tracker</OutLink>
        ) : null}
      </div>
      {quoted ? (
        <blockquote className="border-l-2 pl-2 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
          <span className="font-semibold">{reply.from || 'somebody'}:</span> {reply.said}
        </blockquote>
      ) : null}
    </>
  )
}

export function ReplyCard({
  reply,
  tracker,
  quoted = true,
  onReword,
  onDrop,
  onKeep,
}: {
  reply: ReplyDraft
  tracker: 'GitHub' | 'GitLab'
  /** Whether to show what it answers. Under its own thread that is just above it. */
  quoted?: boolean
  onReword(id: string, body: string, todo: string): Promise<void>
  onDrop(id: string): Promise<void>
  onKeep(id: string): Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [body, setBody] = useState(reply.body)
  const [todo, setTodo] = useState(reply.todo)
  const { armed, setArmed, busy, error, act } = useReplyAction()
  const box = 'w-full min-w-0 resize-y rounded-md border bg-background px-2 py-1 text-[0.75rem] leading-snug outline-none focus-visible:ring-2 focus-visible:ring-ring'

  return (
    <article className={cn('flex min-w-0 flex-col gap-1 rounded-md border bg-card px-2 py-1.5 text-[0.7rem] leading-4', reply.by === 'agent' && !reply.sent && !reply.editedAt && 'border-l-2 border-l-agent')} data-reply={reply.id} data-waits={replyWaits(reply) ? 'yes' : 'no'}>
      <ReplyHeading reply={reply} quoted={quoted} />
      {editing ? (
        <>
          <label className="text-muted-foreground" htmlFor={`reply-${reply.id}`}>
            Your reply
          </label>
          <textarea id={`reply-${reply.id}`} className={box} rows={3} maxLength={MAX_BODY} value={body} onChange={(e) => setBody(e.target.value)} disabled={busy} />
          <label className="text-muted-foreground" htmlFor={`todo-${reply.id}`}>
            What to change (not posted)
          </label>
          <textarea id={`todo-${reply.id}`} className={box} rows={2} maxLength={MAX_BODY} value={todo} onChange={(e) => setTodo(e.target.value)} disabled={busy} />
        </>
      ) : (
        <>
          <p className="whitespace-pre-wrap text-[0.75rem] leading-snug [overflow-wrap:anywhere]">{reply.body}</p>
          {reply.todo ? <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">To change: {reply.todo}</p> : null}
        </>
      )}
      {error ? (
        <p role="alert" className="rounded-md border border-del-mark/50 bg-del px-2 py-1">
          {error}
        </p>
      ) : null}
      {reply.sent ? null : (
        <div className="flex flex-wrap items-center justify-end gap-1">
          {editing ? (
            <>
              <Button type="button" variant="ghost" size="sm" className={SMALL} onClick={() => setEditing(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="button" size="sm" className={SMALL} disabled={busy || !body.trim()} onClick={() => act(() => onReword(reply.id, body, todo), () => setEditing(false))}>
                Save
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={SMALL}
                onClick={() => {
                  setBody(reply.body)
                  setTodo(reply.todo)
                  setEditing(true)
                }}
              >
                Edit
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={cn(SMALL, armed && 'text-destructive')}
                onBlur={() => setArmed(false)}
                onClick={() => (armed ? act(() => onDrop(reply.id)) : setArmed(true))}
              >
                {armed ? 'Remove it?' : 'Remove'}
              </Button>
              {replyWaits(reply) ? (
                <Button type="button" variant="outline" size="sm" className={SMALL} disabled={busy} onClick={() => act(() => onKeep(reply.id))}>
                  Approve
                </Button>
              ) : null}
            </>
          )}
        </div>
      )}
    </article>
  )
}
