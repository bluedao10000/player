import { SourceText } from '../global/reader-view'
import type { PlainMessageKey } from '../i18n/schema'
import type { PublishedLocale } from '../i18n/registry'
import { messagesFor } from '../i18n/catalog'
import { useMessages, useReaderView } from '../i18n/provider'
import { useEffect, useRef, useState } from 'react'
import { explorationSessionUrl, type ExplorationTurn } from '@anime/global-shared/exploration'
import { ReaderRequestError, readerError, request } from '../reader/account'

type Branch = { id: string; revision: number; parentId?: string; parentRevision?: number }
type StoryTurn = { id: string; revision: number; question: string; scene: string }
type SceneRequest = { id: string; expectedRevision: number; sourceTurnId: string; question: string }
type Pending = { branch: string; body: SceneRequest }
const stateLabels: Partial<Record<string, PlainMessageKey>> = {
  characters: 'nav.characters',
  world: 'branches.world',
  relationships: 'branches.relationships',
  memories: 'branches.memory',
  unresolvedQuestions: 'branches.openQuestions',
  lastScene: 'branches.lastScene',
}
function differenceText(value: unknown, locale: PublishedLocale = 'zh'): string {
  const { t: copy } = messagesFor(locale)

  if (value == null) return copy('branches.noRecord')
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'text' in value && typeof value.text === 'string') return value.text
  return JSON.stringify(value)
}

type BranchAction = 'create' | 'fork' | 'restore'
type Creation = { action: BranchAction; id: string; parentId?: string; parentRevision?: number }

export function StoryBranches({
  work,
  session,
  reader,
  turns,
}: {
  work: string
  session: string
  reader: string
  turns: ExplorationTurn[]
}) {
  const { t: copy } = useMessages()
  const { locale } = useReaderView()

  const sources = turns.filter(
    (turn) =>
      turn.status === 'completed' &&
      turn.cards.some(
        (card) => card.kind === 'assertion' || (card.kind === 'evidence' && card.id.includes('/evidence/')),
      ),
  )
  const [open, setOpen] = useState(false)
  const [branches, setBranches] = useState<Branch[]>([])
  const [selected, select] = useState('')
  const [history, setHistory] = useState<StoryTurn[]>([])
  const [source, setSource] = useState('')
  const [agreement, setAgreement] = useState('')
  const agreementRequest = useRef<
    { id: string; memory: string; text: string; source: string; branch: string; revision: number } | undefined
  >(undefined)
  const [question, setQuestion] = useState('')
  const [revision, setRevision] = useState(0)
  const [comparison, setComparison] = useState('')
  const [diff, setDiff] = useState<string[]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending>()
  const [refresh, setRefresh] = useState(0)
  const creation = useRef<Creation | undefined>(undefined)
  const base = 'exploration/' + work + '/branches'
  const storageKey = ['folio.scene', reader, session].join('/')
  const branch = branches.find((item) => item.id === selected)
  const sourceId = sources.some((turn) => turn.id === source) ? source : sources.at(-1)?.id
  const lock = busy || !!pending
  const validRevision =
    branch && Number.isSafeInteger(revision) && revision >= 0 && revision <= branch.revision

  useEffect(() => {
    if (!open) return
    let active = true
    request(explorationSessionUrl(base, session), undefined, reader)
      .then((data: { branches: Branch[] }) => {
        if (!active) return
        setBranches(data.branches ?? [])
        select((previous) => previous || data.branches?.[0]?.id || '')
      })
      .catch((cause) => {
        if (active) setError(readerError(cause, copy, 'status.unavailable'))
      })
    return () => {
      active = false
    }
  }, [open, base, session, reader, refresh])

  useEffect(() => {
    setHistory([])
    setDiff(undefined)
    setRevision(0)
    if (!open || !selected) return
    let active = true
    request(explorationSessionUrl(base + '/' + selected + '/turns', session), undefined, reader)
      .then((data: { turns: StoryTurn[] }) => {
        if (active) setHistory(data.turns ?? [])
      })
      .catch((cause) => {
        if (active) setError(readerError(cause, copy, 'status.unavailable'))
      })
    return () => {
      active = false
    }
  }, [open, base, session, reader, selected, refresh])

  useEffect(() => {
    if (!open) return
    try {
      const raw = sessionStorage.getItem(storageKey)
      if (raw) {
        const saved: Pending = JSON.parse(raw)
        setPending(saved)
        select(saved.branch)
      }
    } catch {
      /* Browser storage is optional. */
    }
  }, [open, storageKey])

  useEffect(() => {
    if (!pending || !open) return
    let active = true
    let timer = 0
    async function poll(job: Pending) {
      try {
        const result = await request(
          explorationSessionUrl(base + '/' + job.branch + '/turns', session),
          job.body,
          reader,
        )
        if (!active) return
        if (result.pending) {
          timer = window.setTimeout(() => void poll(job), 2000)
          return
        }
        setPending(undefined)
        setQuestion('')
        setError('')
        setRefresh((n) => n + 1)
        try {
          sessionStorage.removeItem(storageKey)
        } catch {
          /* Optional. */
        }
      } catch (cause) {
        if (!active) return
        const details = cause instanceof ReaderRequestError ? cause.issues : undefined
        setError(locale === 'zh' ? [readerError(cause, copy, 'status.unavailable'), ...(details ?? [])].join('\n') : readerError(cause, copy, 'status.unavailable'))
        if (cause instanceof ReaderRequestError && cause.status < 500) {
          setPending(undefined)
          setQuestion(job.body.question)
          setRefresh((n) => n + 1)
          try {
            sessionStorage.removeItem(storageKey)
          } catch {
            /* Optional. */
          }
        } else timer = window.setTimeout(() => void poll(job), 5000)
      }
    }
    void poll(pending)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [pending, open, base, session, reader, storageKey])

  async function create(action: BranchAction) {
    if (lock) return
    setBusy(true)
    setError('')
    const parentId = action === 'create' ? undefined : selected
    const parentRevision = action === 'create' ? undefined : revision
    const prior = creation.current
    const attempt =
      prior?.action === action && prior.parentId === parentId && prior.parentRevision === parentRevision
        ? prior
        : { action, id: crypto.randomUUID(), parentId, parentRevision }
    creation.current = attempt
    const target = action === 'restore' ? base + '/' + selected + '/rollback' : base
    const body =
      action === 'restore' ? { id: attempt.id, revision } : { id: attempt.id, parentId, parentRevision }
    try {
      const data = await request(explorationSessionUrl(target, session), body, reader)
      creation.current = undefined
      select(data.branch.id)
      setComparison('')
      setRefresh((n) => n + 1)
    } catch (cause) {
      setError(readerError(cause, copy, 'status.unavailable'))
    } finally {
      setBusy(false)
    }
  }
  function submit() {
    if (!branch || !sourceId || !question.trim() || lock) return
    const job = {
      branch: branch.id,
      body: {
        id: crypto.randomUUID(),
        expectedRevision: branch.revision,
        sourceTurnId: sourceId,
        question: question.trim(),
      },
    }
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(job))
    } catch {
      /* Optional. */
    }
    setError('')
    setPending(job)
  }
  async function remember() {
    const text = agreement.trim()
    if (!branch || !sourceId || !text || lock) return
    setBusy(true)
    setError('')
    const prior = agreementRequest.current
    const attempt =
      prior?.text === text &&
      prior.branch === branch.id &&
      prior.source === sourceId &&
      prior.revision === branch.revision
        ? prior
        : {
            id: crypto.randomUUID(),
            memory: crypto.randomUUID(),
            text,
            source: sourceId,
            branch: branch.id,
            revision: branch.revision,
          }
    agreementRequest.current = attempt
    try {
      await request(
        explorationSessionUrl(base + '/' + branch.id + '/memories', session),
        {
          id: attempt.id,
          expectedRevision: attempt.revision,
          sourceTurnId: sourceId,
          originalText: text,
          memory: {
            id: attempt.memory,
            scope: 'user',
            subject: 'user',
            text,
            quote: text,
            action: 'memorize',
            related: [],
          },
        },
        reader,
      )
      agreementRequest.current = undefined
      setAgreement('')
      setRefresh((n) => n + 1)
    } catch (cause) {
      setError(readerError(cause, copy, 'status.unavailable'))
    } finally {
      setBusy(false)
    }
  }
  async function compare() {
    setBusy(true)
    setError('')
    try {
      const data = await request(
        explorationSessionUrl(base + '/' + selected + '/compare?other=' + comparison, session),
        undefined,
        reader,
      )
      setDiff(
        data.differences.map(
          ({ path, before, after }: { path: string[]; before: unknown; after: unknown }) => {
            const [group, ...fields] = path
            return (
              [stateLabels[group] ? copy(stateLabels[group]) : group, ...fields].join(' / ') +
              ' · ' +
              differenceText(before, locale) +
              ' → ' +
              differenceText(after, locale)
            )
          },
        ),
      )
    } catch (cause) {
      setError(readerError(cause, copy, 'status.unavailable'))
    } finally {
      setBusy(false)
    }
  }
  const label = (item: Branch, index: number) =>
    item.revision > 0 ? copy('branches.sequence', { number: index + 1, revision: item.revision }) : copy('branches.sequence', { number: index + 1, revision: 0 })
  return (
    <details className="story-branches" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{copy('branches.myStoryBranches')}</summary>
      {open && (
        <div className="story-branch-body">
          {branches.length > 0 && (
            <label>{copy('branches.selectAStoryBranch')}<select
                value={selected}
                disabled={lock}
                onChange={(e) => {
                  select(e.target.value)
                  setComparison('')
                }}
              >
                {branches.map((item, index) => (
                  <option key={item.id} value={item.id}>
                    {label(item, index)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" disabled={lock || !sources.length} onClick={() => void create('create')}>{copy('branches.newStoryBranch')}</button>
          {branch && (
            <>
              {history.map((turn) => (
                <article key={turn.id}>
                  <h4>
                    {turn.scene ? copy('branches.thisScene') : copy('branches.storyRules')} · <SourceText>{turn.question}</SourceText>
                  </h4>
                  {turn.scene && <p>{turn.scene}</p>}
                </article>
              ))}
              {branch.revision > 0 && (
                <div>
                  <label>{copy('branches.chooseWhereToBranch')}<input
                      type="number"
                      min="0"
                      max={branch.revision}
                      value={revision}
                      onChange={(e) => setRevision(Number(e.target.value))}
                    />
                  </label>
                  <button type="button" disabled={lock || !validRevision} onClick={() => void create('fork')}>{copy('branches.branchFromThisScene')}</button>
                  <button
                    type="button"
                    disabled={lock || !validRevision}
                    onClick={() => void create('restore')}
                  >{copy('branches.restartFromThisScene')}</button>
                </div>
              )}
              {branches.length > 1 && (
                <div>
                  <label>{copy('branches.compareAnotherBranch')}<select
                      value={comparison}
                      onChange={(e) => {
                        setComparison(e.target.value)
                        setDiff(undefined)
                      }}
                    >
                      <option value="">{copy('branches.chooseAnotherBranch')}</option>
                      {branches
                        .map((b, index) => ({ b, index }))
                        .filter(({ b }) => b.id !== selected)
                        .map(({ b, index }) => (
                          <option key={b.id} value={b.id}>
                            {label(b, index)}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button type="button" disabled={lock || !comparison} onClick={() => void compare()}>{copy('branches.compareBranches')}</button>
                  {diff && <p>{diff.join('\n') || copy('branches.theTwoBranchesMatchSoFar')}</p>}
                </div>
              )}
              {sources.length > 0 && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    submit()
                  }}
                >
                  <label>{copy('branches.chooseThePrecedingStorySegment')}<select disabled={lock} value={sourceId} onChange={(e) => setSource(e.target.value)}>
                      {sources.map((turn) => (
                        <option lang="zh-CN" data-source-text="" key={turn.id} value={turn.id}>
                          {turn.question}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>{copy('branches.whatShouldHappenInTheNextScene')}<textarea
                      required
                      maxLength={1500}
                      disabled={lock}
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                    />
                  </label>
                  <button disabled={lock || !question.trim()}>{copy('branches.continueThisScene')}</button>
                </form>
              )}
              {sources.length > 0 && (
                <details>
                  <summary>{copy('branches.addAStoryRule')}</summary>
                  <label>{copy('branches.whatShouldThisBranchRemember')}<textarea
                      value={agreement}
                      maxLength={1200}
                      disabled={lock}
                      onChange={(e) => setAgreement(e.target.value)}
                    />
                  </label>
                  <button type="button" disabled={lock || !agreement.trim()} onClick={() => void remember()}>{copy('branches.saveRule')}</button>
                </details>
              )}
            </>
          )}
          {!sources.length && <p>{copy('branches.writeASceneInTheConversationFirstYouCan')}</p>}
          {pending && <p role="status">{copy('branches.writingThisScene')}</p>}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </details>
  )
}
