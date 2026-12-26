import { useEffect, useState } from 'react'
import {
  ArrowRight,
  BadgeCheck,
  ChevronDown,
  ChevronRight,
  Clock3,
  FileCheck2,
  History,
  MessageSquareText,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import { api } from '../api'
import type { ApprovalLog } from '../types'
import {
  actionMeta,
  cn,
  formatDateTime,
  formatFullDateTime,
  pathLabel,
} from '../utils'
import { ProposalDiff } from '../components/ProposalDiff'

type Props = {
  onOpenHistory: () => void
}

export function ApprovalLogPage({ onOpenHistory }: Props) {
  const [logs, setLogs] = useState<ApprovalLog[]>([])
  const [decision, setDecision] = useState<'' | 'approved' | 'rejected'>('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    setLoading(true)
    setError('')
    const query = decision ? `?decision=${decision}` : ''
    api<{ approvals: ApprovalLog[] }>(`/api/approvals${query}`)
      .then((result) => setLogs(result.approvals))
      .catch((requestError) =>
        setError(requestError instanceof Error ? requestError.message : '读取审批记录失败'),
      )
      .finally(() => setLoading(false))
  }, [decision])

  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <main className="record-page approval-log-page">
      <header className="record-hero">
        <div>
          <span className="eyebrow">只记录你的最终决定</span>
          <h1>审批记录</h1>
          <p>
            这里只留下“批准”与“退回”两种决定。对话、命中的来源和起草过程回到工作记录里看。
          </p>
        </div>
        <div className="record-hero-mark approval-mark">
          <ShieldCheck size={27} />
        </div>
      </header>

      <section className="approval-log-toolbar panel">
        <div className="filter-tabs">
          <button
            type="button"
            className={cn(decision === '' && 'is-active')}
            onClick={() => setDecision('')}
          >
            全部决定
          </button>
          <button
            type="button"
            className={cn(decision === 'approved' && 'is-active approved')}
            onClick={() => setDecision('approved')}
          >
            <BadgeCheck size={15} /> 已批准
          </button>
          <button
            type="button"
            className={cn(decision === 'rejected' && 'is-active rejected')}
            onClick={() => setDecision('rejected')}
          >
            <XCircle size={15} /> 已退回
          </button>
        </div>
        <button type="button" className="button button-secondary button-small" onClick={onOpenHistory}>
          <History size={15} /> 去工作记录查看上下文
        </button>
      </section>

      {error && <div className="page-error">{error}</div>}
      {loading ? (
        <div className="record-loading">正在读取审批决定…</div>
      ) : logs.length === 0 ? (
        <div className="record-empty panel">
          <span>
            <FileCheck2 size={28} />
          </span>
          <h2>{decision ? '还没有这类审批决定' : '还没有审批决定'}</h2>
          <p>AI 可以不断提案，但只有你点下“批准并写入”或写下退回意见时，这里才会增加一条记录。</p>
        </div>
      ) : (
        <div className="approval-log-list">
          {logs.map((log) => {
            const proposal = log.proposal
            const isApproved = log.decision === 'approved'
            const meta = proposal ? actionMeta[proposal.action] : null
            const isExpanded = expanded.has(log.id)
            const resultPath = (log.snapshot as Record<string, any>).resultNode?.path
            return (
              <article className="approval-log-card panel" key={log.id}>
                <button
                  type="button"
                  className="approval-log-summary"
                  onClick={() => toggle(log.id)}
                >
                  <span className={cn('decision-mark', isApproved ? 'approved' : 'rejected')}>
                    {isApproved ? <BadgeCheck size={21} /> : <XCircle size={21} />}
                  </span>
                  <span className="approval-log-copy">
                    <span className="approval-log-labels">
                      <em className={isApproved ? 'approved' : 'rejected'}>
                        {isApproved ? '批准通过' : '审批拒绝 · 已退回修改'}
                      </em>
                      {meta && (
                        <span className={`action-badge tone-${meta.tone}`}>{meta.short}</span>
                      )}
                    </span>
                    <strong>{proposal?.after?.title || proposal?.title || '提案'}</strong>
                    {isApproved && resultPath?.length > 0 ? (
                      <small>
                        <span className="path-dot" /> 已写入：{pathLabel(resultPath)}
                      </small>
                    ) : (
                      <small>
                        <span className="path-dot rejected" /> 未写入正式树
                      </small>
                    )}
                  </span>
                  <time>
                    {formatDateTime(log.createdAt)}
                    {isExpanded ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
                  </time>
                </button>
                {isExpanded && proposal && (
                  <div className="approval-log-body">
                    <div className={cn('decision-note', isApproved ? 'approved' : 'rejected')}>
                      {isApproved ? (
                        <>
                          <ShieldCheck size={17} />
                          <p>你在看过提案后批准了它。下面的变更从这一时刻开始成为正式版本。</p>
                        </>
                      ) : (
                        <>
                          <MessageSquareText size={17} />
                          <div>
                            <strong>你写下的退回意见</strong>
                            <p>{log.note}</p>
                          </div>
                        </>
                      )}
                    </div>
                    <div className="archive-diff-heading">
                      <span>当时看到并处理的方案</span>
                      {proposal.revision > 1 && <small>你手动改到了第 {proposal.revision} 版</small>}
                    </div>
                    <ProposalDiff proposal={proposal} />
                    <div className="approval-log-meta">
                      <span>
                        <Clock3 size={14} /> 决定时间：{formatFullDateTime(log.createdAt)}
                      </span>
                      <button type="button" className="text-link" onClick={onOpenHistory}>
                        查看这次决定前后的完整记录 <ArrowRight size={14} />
                      </button>
                    </div>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </main>
  )
}
