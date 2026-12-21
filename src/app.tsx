import { useCallback, useEffect, useRef, useState } from 'react'

import { projectKey } from 'kehikot-module-protocol'
import { probeServer } from 'kehikot-module-protocol/client'
import { Cover, coverFor, useServerStanding } from 'kehikot-module-protocol/client/react'
import { headerFallbackShows } from 'kehikot-module-protocol/client/header-fallback'

import { current, type Seen, type SeenAll } from '@/live/changes'
import { useChanges } from '@/live/use-changes'
import { ChangeReview } from '@/view/change-review'
import { api as realApi, type Api } from '@/wire/api'
import { useKeeps } from '@/wire/keeps'
import { useKehikot, type Host } from '@/wire/use-kehikot'
import { OpenAddressContext } from '@/view/out-link'

/** What the host's cover says while this page reads the change it reviews (protocol 2.84.0). */
export const LOADING_REVIEW = 'Loading the review…'

export function App() {
  return <Screen host={useKehikot()} />
}

function useReviewReady(host: Host, cover: ReturnType<typeof coverFor>, row: Seen | undefined, seen: SeenAll, refused: string | null) {
  /*
   * The host holds its cover until this page says what it shows is drawn (2.70.0), so the first
   * "Asking…" is under the cover rather than a flash: said when the answer is on screen — a cover
   * that is not a wait, the sentence for no selection or a refusal, what each selected ref is, or
   * the change and its review read. A new pick is not drawn until its own answer is, and the host
   * may cover it again in this module's words (2.84.0). Never gated on being visible: the host keeps
   * a covered page hidden, and waiting for it to be shown would hold the cover for the whole timeout.
   */
  const drawnKey = row?.at === 'change' ? `${projectKey(host)?.key ?? ''}|${row.url}` : null
  const [reviewDrawnFor, setReviewDrawnFor] = useState<string | null>(null)
  const reviewDrawn = drawnKey !== null && reviewDrawnFor === drawnKey
  const onDrawn = useCallback(() => setReviewDrawnFor(drawnKey), [drawnKey])
  const drawn = cover
    ? cover !== 'waiting' && cover !== 'loading' && cover !== 'stale'
    : host.where === 'hosted' &&
      (!host.selection.length ||
        Boolean(refused) ||
        (row?.at === 'change' ? reviewDrawn : host.selection.every((ref) => Object.hasOwn(seen, ref) && seen[ref]?.at !== 'asking')))
  const { ready, loading } = host
  /* Said when it changes, not again for the same standing. */
  const said = useRef<boolean | null>(null)
  useEffect(() => {
    if (said.current === drawn) return
    said.current = drawn
    if (drawn) ready?.()
    else loading?.(LOADING_REVIEW)
  }, [drawn, ready, loading])
  return onDrawn
}

/**
 * The whole page, rendered from a plain `Host` and an injectable `Api`, so a
 * test can draw any state of it with two objects and no host, no server and no
 * tracker (see test/render.test.tsx).
 *
 * ## Every absence has its own sentence
 *
 * There are six ways for this page to have no change to review, and each sends
 * the reader somewhere different: nothing is framing it; a host is and nothing
 * is selected; the host will not say what the selection is; what is selected
 * is an issue; the tracker has never heard of it; or it is still being asked.
 * One "no change selected" for all of them would be true every time and useful
 * none.
 *
 * The first two — and this app's own server not answering, and this page being
 * older than that server — are the protocol's shared `Cover`: the same mark and
 * the same sentence every module says them with. The rest are this module's.
 *
 * ## What is drawn stays mounted under a cover
 *
 * `down` and `stale` can arrive with a half-written comment on screen. So the
 * review is hidden under those covers rather than unmounted, and Try again asks
 * the server and then has the review re-ask whatever of it had failed (`round`)
 * — nothing somebody typed is thrown away to draw a sentence.
 *
 * ## One change at a time
 *
 * A review is of one change, sent to one place, with one verdict. So of
 * everything selected, the page works on the first that IS a change; when
 * several are, a row of buttons picks between them. The other selected refs
 * are still named below with what they are, because a selected reference that
 * produced nothing on screen is indistinguishable from a selection that never
 * happened.
 */
export function Screen({ host, api = realApi }: { host: Host; api?: Api }) {
  const { seen, refused } = useChanges(host)
  const [picked, setPicked] = useState<string | null>(null)
  /* How this page's own server last answered: `down` when nothing did, `stale` when it has restarted under this page. */
  const server = useServerStanding()
  const [round, setRound] = useState(0)
  /* This container's kept view: which of review and Before / after shows, back after a restart. */
  const keeps = useKeeps(host)

  const refName = current(host.selection, seen, picked)
  const row = refName && Object.hasOwn(seen, refName) ? seen[refName] : undefined
  const changes = host.selection.filter((ref) => Object.hasOwn(seen, ref) && seen[ref]?.at === 'change')
  const others = host.selection.filter((ref) => !changes.includes(ref))

  /* Which cover, if any. This module needs a host and no project: what it needs of the host is a
     selection, which is its own sentence below. */
  const cover = coverFor({ ...host, server }, { host: true })

  const onDrawn = useReviewReady(host, cover, row, seen, refused)

  return (
    /* `min-w-0` and `overflow-x-hidden` on the one scroller: nothing on this
       page may make it scroll sideways. Quoted code scrolls inside its own
       box, and everything else wraps or truncates. Marked as the scroller the
       host keeps for this container (2.70.0). */
    <main data-kehikot-page data-kehikot-scroll="" className="flex h-screen min-w-0 flex-col gap-2 overflow-x-hidden overflow-y-auto p-2 text-sm">
      {cover ? (
        <Cover
          state={cover}
          name="Review"
          onRetry={() => void probeServer('./healthz').then(() => setRound((n) => n + 1))}
          /* What this module is for, which the shared sentence cannot say. */
          detail={cover === 'unhosted' ? UNHOSTED : null}
        />
      ) : null}

      <OpenAddressContext.Provider value={host.openAddress ?? null}>
      <div hidden={cover !== null} className={cover ? undefined : 'contents'}>
      {host.where === 'hosted' && !host.selection.length ? (
        <Note>
          Nothing is selected. Select a pull request or merge request anywhere on the canvas — in any module that
          lists them — and your review of it appears here.
        </Note>
      ) : null}

      {host.where === 'hosted' && host.selection.length && refused ? (
        <Note>
          {`Kehikot would not say what ${host.selection.join(', ')} ${host.selection.length === 1 ? 'is' : 'are'}: ${refused} Without the tracker reading this app has a reference and no address for it, so there is nothing it can review.`}
        </Note>
      ) : null}

      {refName && row?.at === 'change' ? (
        <ChangeReview
          /* Keyed by the change: another change is another review, and no
             state of this one — the view, a half-picked range, a confirmation
             in progress — may carry over to it. */
          key={`${projectKey(host)?.key ?? ''}|${row.url}`}
          refName={refName}
          url={row.url}
          title={row.title}
          hintHead={row.head}
          projectPath={host.projectPath}
          projectId={host.projectId}
          api={api}
          round={round}
          chrome={{ header: host.header, footer: host.drawsFooter === true ? host.footer : undefined, presses: host.presses, drawn: !headerFallbackShows(host), changes, onChange: setPicked, keeps }}
          location={host.location ?? null}
          onDrawn={onDrawn}
          {...(host.locate ? { locate: host.locate } : {})}
        />
      ) : null}

      {host.where === 'hosted' && !refused
        ? others.map((ref) => <Other key={ref} refName={ref} seen={Object.hasOwn(seen, ref) ? seen[ref] : undefined} />)
        : null}
      </div>
      </OpenAddressContext.Provider>
    </main>
  )
}

/** The second line under the unhosted cover: what this module is, and how a change gets here. */
export const UNHOSTED =
  'Review is a module for a Kehikot canvas: place it there, select a pull request or merge request, and its review is written '
  + 'here — in the change’s diff, each point under the line it is about.'

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-[0.7rem] leading-4 text-muted-foreground">{children}</p>
}

/** A selected reference that is not a change being reviewed, said as what it is. */
function Other({ refName, seen }: { refName: string; seen: Seen | undefined }) {
  const text = !seen || seen.at === 'asking'
    ? `Asking Kehikot’s tracker reading what ${refName} is…`
    : seen.at === 'issue'
      ? `${refName} is an issue rather than a change, so there is nothing to review: an issue has no commits and no diff. Nothing went wrong.`
      : seen.at === 'none'
        ? `${refName} cannot be reviewed — ${seen.why}.${/failed|did not come back/.test(seen.why) ? ' Refreshing the trackers may bring it.' : ''}`
        : null
  if (!text) return null
  return (
    <p className="text-[0.7rem] leading-4 text-muted-foreground" data-ref={refName} data-kind={seen?.at ?? 'asking'}>
      {text}
    </p>
  )
}
