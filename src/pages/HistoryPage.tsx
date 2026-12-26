import { useEffect, useMemo, useState } from 'react'
import {
  BadgeCheck,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  FileCheck2,
  FileSearch,
  History,
  MapPin,
  Search,
  ShieldAlert,
  Sparkles,
  User,
  XCircle,
} from 'lucide-react'
import { api } from '../api'
import type { HistoryEvent, PathItem } from '../types'
import {
  actionMeta,
  cn,
  formatDateTime,
  formatDay,
  formatFullDateTime,
  pathLabel,
} from '../utils'

type Props = {
  onFocusNode: (id: string) => void
}

const categoryMeta: Record<
  string,
  { label: string; icon: typeof History; tone: string }
> = {
  creation: { label: '方法创建', icon: Sparkles, tone: 'blue' },
  lookup: { label: '方法检索', icon: FileSearch, tone: 'teal' },
  check: { label: '草稿检查', icon: FileCheck2, tone: 'amber' },
  approval: { label: '审批决定', icon: ClipboardCheck, tone: 'green' },
  change: { label: '提案修改', icon: History, tone: 'violet' },
}

const filters = [
  { id: '', label: '全部记录' },
  { id: 'creation', label: '方法创建' },
  { id: 'lookup', label: '方法检索' },
  { id: 'check', label: '草稿检查' },
  { id: 'approval', label: '审批' },
]

type Source = {
  id: string
  title: string
  path: PathItem[]
  version: number
}

function SourceChips({
  sources,
  onFocusNode,
}: {
  sources?: Source[]
  onFocusNode: (id: string) => void
}) {
  if (!sources?.length) return null
  return (
    <div className="history-sources">
      <span>这次命中的正式方法</span>
      <div>
        {sources.map((source) => (
          <button type="button" key={source.id} onClick={() => onFocusNode(source.id)}>
            <MapPin size={13} />
            <span>
              <strong>{source.title}</strong>
              <small>{pathLabel(source.path)} · v{source.version}</small>
            </span>
            <ChevronRight size={14} />
          </button>
        ))}
      </div>
    </div>
  )
}

function EventDetail({
  event,
  onFocusNode,
}: {
  event: HistoryEvent
  onFocusNode: (id: string) => void
}) {
  const detail = event.detail as Record<string, any>
  if (event.category === 'lookup') {
    return (
      <div className="history-detail">
        <div className="history-speaker">
          <span>
            <User size={14} />
          </span>
          <div>
            <small>你问</small>
            <p>{detail.question}</p>
          </div>
        </div>
        <div className="history-speaker assistant">
          <span>
            <Bot size={14} />
          </span>
          <div>
            <small>当时从已批准版本得到的回答</small>
            <p className="pre-line">{detail.answer}</p>
          </div>
        </div>
        {detail.found === false && (
          <div className="history-not-found">
            <ShieldAlert size={15} /> 当时库里还没有相关记录；没有使用外部内容冒充你的方法。
          </div>
        )}
        <SourceChips sources={detail.sources} onFocusNode={onFocusNode} />
        {(detail.mustChecks || []).length > 0 && (
          <div className="history-checks">
            <strong>当时展示的必查项</strong>
            {(detail.mustChecks as Array<{ text: string }>).map((item, index) => (
              <p key={index}>
                <CheckCircle2 size={14} /> {item.text}
              </p>
            ))}
          </div>
        )}
      </div>
    )
  }

  if (event.category === 'check') {
    return (
      <div className="history-detail">
        <div className="history-speaker">
          <span>
            <FileSearch size={14} />
          </span>
          <div>
            <small>提交检查的草稿</small>
            <p className="pre-line clamp-history-draft">{detail.question}</p>
          </div>
        </div>
        <div className="history-count-strip">
          <span className="green">
            <CheckCircle2 size={15} /> 已覆盖 {detail.covered?.length || 0}
          </span>
          <span className="red">
            <XCircle size={15} /> 具体缺少 {detail.missing?.length || 0}
          </span>
          <span className="amber">
            <Clock3 size={15} /> 信息不足 {detail.unclear?.length || 0}
          </span>
        </div>
        <div className="history-speaker assistant">
          <span>
            <Bot size={14} />
          </span>
          <div>
            <small>检查结论</small>
            <p>{detail.answer}</p>
          </div>
        </div>
        {(detail.missing || []).length > 0 && (
          <div className="history-check-list">
            <strong>当时指出的具体缺口</strong>
            {(detail.missing as Array<Record<string, string>>).map((item, index) => (
              <div key={index}>
                <span>{item.check}</span>
                <p>{item.reason}</p>
                {item.suggestion && <small>建议：{item.suggestion}</small>}
              </div>
            ))}
          </div>
        )}
        <SourceChips sources={detail.sources} onFocusNode={onFocusNode} />
      </div>
    )
  }

  if (event.type === 'proposal_approved') {
    return (
      <div className="history-detail">
        <div className="decision-card approved">
          <BadgeCheck size={21} />
          <div>
            <strong>你批准了“{detail.after?.title || detail.after?.source_title || '这项变更'}”</strong>
            <p>{detail.rationale}</p>
            {detail.resultPath?.length > 0 && (
              <span>当前路径：{pathLabel(detail.resultPath)}</span>
            )}
          </div>
        </div>
      </div>
    )
  }

  if (event.type === 'proposal_rejected') {
    return (
      <div className="history-detail">
        <div className="decision-card rejected">
          <XCircle size={21} />
          <div>
            <strong>你退回了「{detail.after?.title || '这张提案'}」</strong>
            <p>你的意见：{detail.feedback}</p>
            <span>旧提案没有写入正式树，AI 随后生成了修改版。</span>
          </div>
        </div>
      </div>
    )
  }

  if (event.type === 'creation_ai_reply' || event.type === 'proposal_revised') {
    const proposals = Array.isArray(detail.proposals) ? detail.proposals : []
    return (
      <div className="history-detail">
        {detail.question && (
          <div className="history-speaker">
            <span>
              <User size={14} />
            </span>
            <div>
              <small>你的输入</small>
              <p className="pre-line">{detail.question}</p>
            </div>
          </div>
        )}
        {detail.feedback && (
          <div className="history-speaker">
            <span>
              <ClipboardCheck size={14} />
            </span>
            <div>
              <small>退回意见</small>
              <p>{detail.feedback}</p>
            </div>
          </div>
        )}
        <div className="history-speaker assistant">
          <span>
            <Bot size={14} />
          </span>
          <div>
            <small>AI 当时说</small>
            <p className="pre-line">{detail.reply}</p>
          </div>
        </div>
        {proposals.length > 0 && (
          <div className="history-proposals">
            <strong>当时生成的提案</strong>
            {proposals.map((proposal: Record<string, any>) => {
              const meta = actionMeta[proposal.action as keyof typeof actionMeta]
              return (
                <div key={proposal.id}>
                  <span className={`action-badge tone-${meta?.tone || 'blue'}`}>{meta?.short}</span>
                  <p>{proposal.after?.title || proposal.title}</p>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  if (event.type === 'proposal_edited') {
    return (
      <div className="history-detail">
        <div className="history-edit-note">
          你在提交前手动改过这条提案。修改后仍是待审批草案，后来是否写入以对应的审批决定为准。
        </div>
      </div>
    )
  }
  return null
}

export function HistoryPage({ onFocusNode }: Props) {
  const [events, setEvents] = useState<HistoryEvent[]>([])
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError('')
      const params = new URLSearchParams()
      if (category) params.set('category', category)
      if (query.trim()) params.set('q', query.trim())
      api<{ events: HistoryEvent[] }>(`/api/history?${params}`)
        .then((result) => setEvents(result.events))
        .catch((requestError) =>
          setError(requestError instanceof Error ? requestError.message : '读取记录失败'),
        )
        .finally(() => setLoading(false))
    }, query ? 220 : 0)
    return () => window.clearTimeout(timer)
  }, [category, query])

  const grouped = useMemo(() => {
    const map = new Map<string, HistoryEvent[]>()
    for (const event of events) {
      const key = formatDay(event.createdAt)
      const list = map.get(key) || []
      list.push(event)
      map.set(key, list)
    }
    return [...map.entries()]
  }, [events])

  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <main className="record-page">
      <header className="record-hero">
        <div>
          <span className="eyebrow">每一步都有来处</span>
          <h1>工作记录</h1>
          <p>
            每次提问命中了哪条方法、AI 提过什么方案、你怎样退回或批准，都按时间留在这里。
          </p>
        </div>
        <div className="record-hero-mark">
          <History size={26} />
        </div>
      </header>

      <section className="record-toolbar panel">
        <div className="filter-tabs">
          {filters.map((filter) => (
            <button
              type="button"
              key={filter.id}
              className={cn(category === filter.id && 'is-active')}
              onClick={() => setCategory(filter.id)}
            >
              {filter.label}
            </button>
          ))}
        </div>
        <label className="record-search">
          <Search size={16} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索问题、回答或提案"
          />
          {query && <button type="button" onClick={() => setQuery('')}>清除</button>}
        </label>
      </section>

      {error && <div className="page-error">{error}</div>}
      {loading ? (
        <div className="record-loading">正在整理记录…</div>
      ) : events.length === 0 ? (
        <div className="record-empty panel">
          <span>
            <History size={28} />
          </span>
          <h2>{query || category ? '没有匹配的记录' : '记录会从第一次对话开始出现'}</h2>
          <p>
            {query || category
              ? '换个关键词或筛选条件再试。'
              : '提问、创建、退回和批准都会自动记录，不需要额外保存。'}
          </p>
        </div>
      ) : (
        <div className="timeline">
          {grouped.map(([day, dayEvents]) => (
            <section className="timeline-day" key={day}>
              <header>
                <span>{day}</span>
                <small>{dayEvents.length} 条</small>
              </header>
              <div className="timeline-list">
                {dayEvents.map((event) => {
                  const meta = categoryMeta[event.category] || categoryMeta.change
                  const Icon = meta.icon
                  const isExpanded = expanded.has(event.id)
                  const detail = event.detail as Record<string, any>
                  const canExpand =
                    event.category !== 'creation' ||
                    event.type !== 'creation_user_message'
                  return (
                    <article
                      className={cn('record-card panel', isExpanded && 'is-expanded')}
                      key={event.id}
                    >
                      <button
                        type="button"
                        className="record-card-summary"
                        onClick={() => canExpand && toggle(event.id)}
                        disabled={!canExpand}
                      >
                        <span className={`record-icon tone-${meta.tone}`}>
                          <Icon size={18} />
                        </span>
                        <span className="record-title">
                          <span>
                            <em>{meta.label}</em>
                            {event.type === 'proposal_approved' && <em className="ok">通过</em>}
                            {event.type === 'proposal_rejected' && <em className="bad">退回</em>}
                          </span>
                          <strong>{event.summary}</strong>
                          {event.category === 'lookup' && detail.sources?.length > 0 && (
                            <small>
                              命中：{detail.sources.map((source: Source) => source.title).join('、')}
                            </small>
                          )}
                          {event.category === 'check' && (
                            <small>
                              缺口：{(detail.missing || []).map((item: any) => item.check).slice(0, 2).join('；') || '暂无明确缺口'}
                            </small>
                          )}
                        </span>
                        <time>
                          {formatDateTime(event.createdAt)}
                          {canExpand &&
                            (isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />)}
                        </time>
                      </button>
                      {isExpanded && canExpand && (
                        <div className="record-card-body">
                          <EventDetail event={event} onFocusNode={onFocusNode} />
                          <footer>
                            <span>完整时间：{formatFullDateTime(event.createdAt)}</span>
                          </footer>
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </main>
  )
}
