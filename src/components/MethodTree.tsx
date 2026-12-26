import { useEffect, useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  FileText,
  FolderTree,
  Search,
  Sprout,
} from 'lucide-react'
import type { MethodNode } from '../types'
import { cn } from '../utils'

type Props = {
  methods: MethodNode[]
  selectedId: string | null
  onSelect: (id: string) => void
  onCreate: () => void
}

export function MethodTree({ methods, selectedId, onSelect, onCreate }: Props) {
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())

  const byParent = useMemo(() => {
    const map = new Map<string | null, MethodNode[]>()
    for (const node of methods) {
      const list = map.get(node.parentId) || []
      list.push(node)
      map.set(node.parentId, list)
    }
    for (const list of map.values()) list.sort((a, b) => a.position - b.position)
    return map
  }, [methods])

  useEffect(() => {
    setExpanded((current) => {
      const next = new Set(current)
      for (const node of methods) {
        if (!node.parentId) next.add(node.id)
      }
      return next
    })
  }, [methods])

  useEffect(() => {
    if (!selectedId) return
    const selected = methods.find((node) => node.id === selectedId)
    if (!selected) return
    setExpanded((current) => {
      const next = new Set(current)
      let parent = selected.parentId
      while (parent) {
        next.add(parent)
        parent = methods.find((node) => node.id === parent)?.parentId || null
      }
      return next
    })
  }, [selectedId, methods])

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return null
    const included = new Set<string>()
    for (const node of methods) {
      const haystack = [
        node.title,
        node.content.whenToUse,
        node.content.coreLogic,
        ...node.content.steps.map((item) => item.text),
        ...node.content.checks.map((item) => item.text),
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(term)) continue
      included.add(node.id)
      let parent = node.parentId
      while (parent) {
        included.add(parent)
        parent = methods.find((item) => item.id === parent)?.parentId || null
      }
    }
    return included
  }, [methods, query])

  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const renderLevel = (parentId: string | null, depth: number) => {
    const nodes = byParent.get(parentId) || []
    return nodes.map((node) => {
      if (visible && !visible.has(node.id)) return null
      const children = byParent.get(node.id) || []
      const isExpanded = Boolean(query.trim()) || expanded.has(node.id)
      const isSelected = selectedId === node.id
      const requiredCount = node.content.checks.filter((item) => item.required).length
      return (
        <div key={node.id} className="tree-branch">
          <div
            className={cn('tree-row', isSelected && 'is-selected')}
            style={{ '--tree-depth': depth } as React.CSSProperties}
          >
            <button
              type="button"
              className={cn('tree-toggle', children.length === 0 && 'is-empty')}
              onClick={() => children.length && toggle(node.id)}
              aria-label={isExpanded ? '收起下级' : '展开下级'}
              tabIndex={children.length ? 0 : -1}
            >
              {children.length > 0 &&
                (isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />)}
            </button>
            <button
              type="button"
              className="tree-main"
              data-testid={`tree-node-${node.id}`}
              onClick={() => onSelect(node.id)}
            >
              <span className={cn('tree-icon', children.length > 0 && 'is-branch')}>
                {children.length > 0 ? (
                  <FolderTree size={16} />
                ) : (
                  <FileText size={15} />
                )}
              </span>
              <span className="tree-title">{node.title}</span>
              {requiredCount > 0 && (
                <span className="tree-check-count" title={`${requiredCount} 项必查`}>
                  {requiredCount}
                </span>
              )}
            </button>
          </div>
          {children.length > 0 && isExpanded && (
            <div className="tree-children">{renderLevel(node.id, depth + 1)}</div>
          )}
        </div>
      )
    })
  }

  return (
    <aside className="tree-panel panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">正式版本</span>
          <h2>方法论地图</h2>
        </div>
        <span className="count-pill">{methods.length}</span>
      </div>
      <label className="tree-search">
        <Search size={16} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索方法或步骤"
          aria-label="搜索方法论地图"
        />
      </label>

      <div className="tree-scroll">
        {methods.length === 0 ? (
          <div className="tree-empty">
            <span>
              <Sprout size={24} />
            </span>
            <strong>这里还是一片空白</strong>
            <p>第一条方法必须先经过你的批准，才会出现在地图里。</p>
            <button type="button" className="button button-primary button-small" onClick={onCreate}>
              去创建
            </button>
          </div>
        ) : visible && visible.size === 0 ? (
          <div className="tree-empty tree-empty-soft">
            <strong>没有找到相关内容</strong>
            <p>换个关键词，或者把这次新想到的方法补进来。</p>
          </div>
        ) : (
          <div className="tree-list">{renderLevel(null, 0)}</div>
        )}
      </div>

      <div className="tree-footer">
        <span>
          <i className="legend-dot branch" /> 有下级
        </span>
        <span>
          <i className="legend-dot check" /> 必查
        </span>
      </div>
    </aside>
  )
}
