import { useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

import type { Thread } from '../../forge/threads.ts'
import type { ReplyDraft } from '../../review/shape.ts'

import { Composer, SMALL } from './comment.tsx'
import { OutLink } from './out-link.tsx'
import { ReplyCard } from './replies.tsx'

/**
 * A thread somebody else started on the tracker, under the line it is on: read-only, every note in
 * its author's words as plain text. Under it, the reply being drafted to it (the person's, or an
 * agent's waiting for Approve), or **Draft reply**. A reply is posted with the review, on Send.
 *
 * A resolved thread is folded to one line, and opens when pressed.
 */

export interface ThreadActions {
  onDraftReply(thread: string, body: string): Promise<void>
  onReword(id: string, body: string, todo: string): Promise<void>
  onDrop(id: string): Promise<void>
  onKeep(id: string): Promise<void>
}

const first = (text: string, max = 80): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function ThreadCard({
  thread,
  replies,
  tracker,
  why = null,
  actions,
}: {
  thread: Thread
  /** The replies drafted or posted to this thread. */
  replies: readonly ReplyDraft[]
  tracker: 'GitHub' | 'GitLab'
  /** Why it is not under a line, when it is not. */
  why?: string | null
  actions: ThreadActions
}) {
  const [writing, setWriting] = useState(false)
  const opener = thread.notes[0]
  const open = replies.find((r) => !r.sent)
  const body = (
    <>
      {why ? <p className="text-muted-foreground">{why}</p> : null}
      <ThreadNotes thread={thread} />
      {replies.filter((r) => r.sent).map((reply) => (
        <ReplyCard key={reply.id} reply={reply} tracker={tracker} quoted={false} onReword={actions.onReword} onDrop={actions.onDrop} onKeep={actions.onKeep} />
      ))}
      {open ? (
        <ReplyCard reply={open} tracker={tracker} quoted={false} onReword={actions.onReword} onDrop={actions.onDrop} onKeep={actions.onKeep} />
      ) : writing ? (
        <Composer
          label={`Reply to ${opener?.author || 'this thread'}`}
          saveLabel="Keep the reply"
          held={{ target: `reply:${thread.id}`, aim: `a reply to the thread at ${thread.where}` }}
          onCancel={() => setWriting(false)}
          onSave={(words) => actions.onDraftReply(thread.id, words).then(() => setWriting(false))}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-1">
          <Button type="button" variant="outline" size="sm" className={SMALL} onClick={() => setWriting(true)}>
            Draft reply
          </Button>
        </div>
      )}
    </>
  )

  const head = (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <Badge variant="outline" className="px-1.5 text-[0.65rem]">
        {tracker}
      </Badge>
      {thread.resolved ? (
        <Badge variant="secondary" className="px-1.5 text-[0.65rem]">
          resolved
        </Badge>
      ) : null}
      <span className="min-w-0 flex-1 truncate text-muted-foreground" title={thread.where}>
        {thread.notes.length} {thread.notes.length === 1 ? 'comment' : 'comments'} · {thread.where}
      </span>
      {opener?.url ? <OutLink href={opener.url}>on the tracker</OutLink> : null}
    </div>
  )

  return (
    <article
      className="flex min-w-0 flex-col gap-1 rounded-md border border-dashed bg-card px-2 py-1.5 font-sans text-[0.7rem] leading-4"
      data-thread={thread.id}
      data-resolved={thread.resolved ? 'yes' : 'no'}
    >
      {thread.resolved ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-muted-foreground [overflow-wrap:anywhere]">
            Resolved — {opener?.author || 'somebody'}: {first(opener?.body ?? '')}
          </summary>
          <div className="flex min-w-0 flex-col gap-1 pt-1">
            {head}
            {body}
          </div>
        </details>
      ) : (
        <>
          {head}
          {body}
        </>
      )}
    </article>
  )
}

function ThreadNotes({ thread }: { thread: Thread }) {
  return (
    <ol className="flex min-w-0 flex-col gap-1">
      {thread.notes.map((note, at) => (
        <li key={note.id ?? at} className="min-w-0">
          <p className="flex min-w-0 flex-wrap items-center gap-1 text-muted-foreground">
            <span className="font-semibold text-foreground">{note.author || 'somebody'}</span>
            {note.at ? <span>{note.at.slice(0, 10)}</span> : null}
          </p>
          {/* Their words as text: never markup, never a link. */}
          <p className="whitespace-pre-wrap text-[0.75rem] leading-snug [overflow-wrap:anywhere]">{note.body}</p>
        </li>
      ))}
    </ol>
  )
}
