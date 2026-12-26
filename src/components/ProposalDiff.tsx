import {
  ArrowDown,
  ArrowRight,
  Merge,
  MoveRight,
  Plus,
  Trash2,
} from 'lucide-react'
import type { Entry, NodeSnapshot, Proposal } from '../types'
import { actionMeta, pathLabel, proposalDestinationLabel } from '../utils'

function DiffText({
  label,
  before,
  after,
}: {
  label: string
  before?: string
  after?: string
}) {
  if ((before || '') === (after || '')) return null
  return (
    <div className="diff-text-row">
      <strong>{label}</strong>
      <div className="diff-pair">
        {before && (
          <div className="diff-before">
            <span>原来</span>
            <p>{before}</p>
          </div>
        )}
        {before && <ArrowDown size={14} className="diff-arrow" />}
        {after && (
          <div className="diff-after">
            <span>批准后</span>
            <p>{after}</p>
          </div>
        )}
      </div>
    </div>
  )
}

function entryDiff(
  oldItems: Entry[] = [],
  newItems: Entry[] = [],
  withRequired = false,
) {
  const oldMap = new Map(oldItems.map((item) => [item.id, item]))
  const newMap = new Map(newItems.map((item) => [item.id, item]))
  const removed = oldItems.filter((item) => !newMap.has(item.id) || item.text !== newMap.get(item.id)?.text)
  const added = newItems.filter((item) => !oldMap.has(item.id) || item.text !== oldMap.get(item.id)?.text)
  if (!removed.length && !added.length) return null
  return { removed, added, withRequired }
}

function EntryDiff({
  label,
  oldItems,
  newItems,
  withRequired = false,
}: {
  label: string
  oldItems?: Entry[]
  newItems?: Entry[]
  withRequired?: boolean
}) {
  const diff = entryDiff(oldItems, newItems, withRequired)
  if (!diff) return null
  return (
    <div className="diff-list-row">
      <strong>{label}</strong>
      <div className="diff-entry-list">
        {diff.removed.map((item) => (
          <div className="diff-entry removed" key={`old-${item.id}`}>
            <span>
              <Trash2 size={13} /> 原有
            </span>
            <p>{item.text}</p>
          </div>
        ))}
        {diff.added.map((item) => (
          <div className="diff-entry added" key={`new-${item.id}`}>
            <span>
              <Plus size={13} /> {oldItems?.some((old) => old.id === item.id) ? '改为' : '新增'}
              {withRequired && (item.required ? ' · 必查' : ' · 建议')}
            </span>
            <p>{item.text}</p>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ProposalDiff({
  proposal,
  afterOverride,
  parentOverride,
  destinationLabel,
}: {
  proposal: Proposal
  afterOverride?: NodeSnapshot
  parentOverride?: string | null
  destinationLabel?: string
}) {
  const after = afterOverride || proposal.after
  const before = proposal.before
  const { action } = proposal
  const meta = actionMeta[action]

  if (action === 'create') {
    const destination =
      destinationLabel ||
      (parentOverride !== undefined
        ? parentOverride?.startsWith('@proposal:')
          ? `新建分支「${proposal.dependencies?.[0]?.afterTitle || '待批准'}」下`
          : '所选已有位置'
        : proposalDestinationLabel(proposal, []))
    return (
      <div className="proposal-diff">
        <div className="diff-location">
          <span className={`action-badge tone-${meta.tone}`}>{meta.label}</span>
          <ArrowRight size={15} />
          <strong>{after.title}</strong>
        </div>
        <div className="diff-path-row">
          <span>写入位置</span>
          <strong>{destination}</strong>
        </div>
        <EntryDiff label="思考与行动顺序" newItems={after.content.steps} />
        <EntryDiff label="必查与检查项" newItems={after.content.checks} withRequired />
        <EntryDiff label="易错点" newItems={after.content.pitfalls} />
        <EntryDiff label="例子" newItems={after.content.examples} />
        {after.content.whenToUse && (
          <DiffText label="什么时候用" after={after.content.whenToUse} />
        )}
        {after.content.coreLogic && (
          <DiffText label="核心逻辑" after={after.content.coreLogic} />
        )}
      </div>
    )
  }

  if (action === 'move') {
    const from = pathLabel(before?.path || proposal.targetPath, '原位置')
    const destinationId = parentOverride === undefined ? after.parent_id : parentOverride
    const destinationNode =
      destinationLabel ||
      (proposal.destinationPath?.length && destinationId === proposal.after.parent_id
        ? pathLabel(proposal.destinationPath)
        : destinationId?.startsWith('@proposal:')
          ? `新建分支「${proposal.dependencies?.[0]?.afterTitle || '待批准'}」下`
          : destinationId
            ? '所选已有位置'
            : '顶层')
    return (
      <div className="proposal-diff">
        <div className="move-route">
          <div className="move-from">
            <span>原路径</span>
            <strong>{from}</strong>
          </div>
          <span className="move-route-arrow">
            <MoveRight size={21} />
          </span>
          <div className="move-to">
            <span>目标路径</span>
            <strong>{destinationNode}</strong>
          </div>
        </div>
        <div className="diff-note">
          只改变这条方法在地图里的归属；正文、步骤、必查项和版本历史都会保留。
        </div>
      </div>
    )
  }

  if (action === 'delete') {
    return (
      <div className="proposal-diff">
        <div className="danger-diff">
          <span className="danger-icon">
            <Trash2 size={20} />
          </span>
          <div>
            <strong>将从正式树与检索中移除「{before?.title}」</strong>
            <p>
              它会从地图与检索中消失；审批记录和旧版本仍会保留，方便追溯。如果它还有下级方法，将一并移出正式树。
            </p>
          </div>
        </div>
        <div className="diff-path-row">
          <span>原路径</span>
          <strong>{pathLabel(before?.path || proposal.targetPath)}</strong>
        </div>
      </div>
    )
  }

  if (action === 'merge') {
    return (
      <div className="proposal-diff">
        <div className="merge-route">
          <div>
            <span>被合并的方法</span>
            <strong>{after.source_title || after.source_node_id}</strong>
          </div>
          <span>
            <Merge size={20} />
          </span>
          <div>
            <span>合并到</span>
            <strong>{before?.title}</strong>
          </div>
        </div>
        <div className="diff-note">
          步骤、易错点、检查项和例子会追加到目标方法，并保留目标方法的标题与位置。
        </div>
      </div>
    )
  }

  return (
    <div className="proposal-diff">
      <div className="diff-location">
        <span className={`action-badge tone-${meta.tone}`}>{meta.label}</span>
        <ArrowRight size={15} />
        <strong>{after.title}</strong>
      </div>
      <DiffText label="标题" before={before?.title} after={after.title} />
      {before && (
        <>
          <DiffText label="什么时候用" before={before.content.whenToUse} after={after.content.whenToUse} />
          <DiffText label="核心逻辑" before={before.content.coreLogic} after={after.content.coreLogic} />
          <EntryDiff label="思考与行动顺序" oldItems={before.content.steps} newItems={after.content.steps} />
          <EntryDiff
            label="必查与检查项"
            oldItems={before.content.checks}
            newItems={after.content.checks}
            withRequired
          />
          <EntryDiff label="易错点" oldItems={before.content.pitfalls} newItems={after.content.pitfalls} />
          <EntryDiff label="例子" oldItems={before.content.examples} newItems={after.content.examples} />
        </>
      )}
    </div>
  )
}
