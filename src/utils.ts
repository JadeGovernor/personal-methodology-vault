import type { MethodNode, PathItem, Proposal, ProposalAction } from './types'

export const actionMeta: Record<
  ProposalAction,
  { label: string; short: string; tone: string }
> = {
  create: { label: '新建内容', short: '新建', tone: 'blue' },
  update: { label: '补充或修改', short: '修改', tone: 'green' },
  move: { label: '调整归属', short: '移动', tone: 'violet' },
  delete: { label: '移入回收记录', short: '删除', tone: 'red' },
  merge: { label: '合并方法', short: '合并', tone: 'amber' },
}

export function cn(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

export function pathLabel(path?: PathItem[] | null, fallback = '顶层') {
  if (!path?.length) return fallback
  return path.map((item) => item.title).join(' / ')
}

export function pathWithoutSelf(path?: PathItem[] | null) {
  if (!path?.length) return []
  return path.slice(0, -1)
}

export function formatDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function formatFullDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date)
}

export function formatDay(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const today = new Date()
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const diff = Math.round((base.getTime() - target.getTime()) / 86400000)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(date)
}

export function entryId(prefix = 'item') {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}_${crypto.randomUUID()}`
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

export type FlatNode = { node: MethodNode; depth: number }

export function flattenTree(methods: MethodNode[]): FlatNode[] {
  const byParent = new Map<string | null, MethodNode[]>()
  for (const node of methods) {
    const key = node.parentId
    const list = byParent.get(key) || []
    list.push(node)
    byParent.set(key, list)
  }
  for (const list of byParent.values()) list.sort((a, b) => a.position - b.position)
  const output: FlatNode[] = []
  const visit = (parentId: string | null, depth: number) => {
    for (const node of byParent.get(parentId) || []) {
      output.push({ node, depth })
      visit(node.id, depth + 1)
    }
  }
  visit(null, 0)
  return output
}

export function descendants(methods: MethodNode[], id: string) {
  const result = new Set<string>()
  const visit = (parentId: string) => {
    for (const node of methods) {
      if (node.parentId === parentId) {
        result.add(node.id)
        visit(node.id)
      }
    }
  }
  visit(id)
  return result
}

export function emptyContent() {
  return {
    whenToUse: '',
    coreLogic: '',
    steps: [],
    pitfalls: [],
    checks: [],
    examples: [],
  }
}

export function proposalDestinationLabel(proposal: Proposal, methods: MethodNode[]) {
  const parentId = proposal.after.parent_id
  if (!parentId) return '顶层'
  if (parentId.startsWith('@proposal:')) {
    const dep = proposal.dependencies?.find(
      (item) => item.id === proposal.dependsOn[0],
    )
    return dep
      ? `新建分支「${dep.afterTitle || dep.title.replace(/^新建/, '')}」下`
      : '等待先批准的新分支下'
  }
  const node = methods.find((item) => item.id === parentId)
  return node ? pathLabel(node.path) : '已失效的位置'
}

export function changedCount(proposal: Proposal) {
  if (proposal.action === 'move') return 1
  const before = proposal.before?.content
  const after = proposal.after.content
  if (!before) {
    return (
      after.steps.length +
      after.pitfalls.length +
      after.checks.length +
      after.examples.length +
      (after.whenToUse ? 1 : 0) +
      (after.coreLogic ? 1 : 0)
    )
  }
  let count = 0
  if (proposal.before?.title !== proposal.after.title) count += 1
  for (const field of ['whenToUse', 'coreLogic'] as const) {
    if ((before[field] || '') !== (after[field] || '')) count += 1
  }
  for (const field of ['steps', 'pitfalls', 'checks', 'examples'] as const) {
    const oldMap = new Map((before[field] || []).map((item) => [item.id, item.text]))
    const newMap = new Map((after[field] || []).map((item) => [item.id, item.text]))
    for (const [id, text] of newMap) {
      if (oldMap.get(id) !== text) count += 1
    }
    for (const id of oldMap.keys()) if (!newMap.has(id)) count += 1
  }
  return count
}

export function shortPath(path?: PathItem[]) {
  if (!path?.length) return '未归位'
  if (path.length <= 2) return path.map((item) => item.title).join(' / ')
  return `${path[0].title} / … / ${path.at(-1)?.title}`
}
