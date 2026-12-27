import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  LocateFixed,
  Minus,
  Network,
  Plus,
  Search,
} from 'lucide-react'
import type { DraftTreeNode, MethodNode, TreeDraft } from '../types'
import { cn } from '../utils'

type Props = {
  methods: MethodNode[]
  selectedId: string | null
  onOpen: (id: string) => void
  onCreate: () => void
  draft?: TreeDraft | null
  onDraftOpen?: (node: DraftTreeNode) => void
}

type PositionedNode = {
  node: MethodNode
  depth: number
  x: number
  y: number
  radius: number
  incomingLength: number
  childCount: number
  draftNode: DraftTreeNode | null
}

type Transform = { x: number; y: number; scale: number }

const RADII = [38, 21, 14, 10]
const DRAFT_RADII = [22, 16, 12, 10]
const ROOT_COLOR = '#1f7650'
const BRANCH_COLORS = [
  '#2f6b57',
  '#3f6089',
  '#6b568a',
  '#27767b',
  '#956642',
  '#8f5367',
  '#5d7048',
  '#4c6179',
  '#855b3d',
  '#72558b',
  '#397285',
  '#706652',
]
const LAYER_GAP = 280
const Y_GAP = 42

export function MethodGraph({
  methods,
  selectedId,
  onOpen,
  onCreate,
  draft = null,
  onDraftOpen,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [transform, setTransform] = useState<Transform>({ x: 70, y: 70, scale: 0.9 })
  const drag = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)

  const layout = useMemo(() => {
    const hiddenFormalIds = new Set(
      (draft?.nodes || []).map((node) => node.formalNodeId).filter(Boolean) as string[],
    )
    const visibleMethods = methods.filter((node) => !hiddenFormalIds.has(node.id))
    const draftByGraphId = new Map<string, DraftTreeNode>()
    const draftPseudoNodes: MethodNode[] = (draft?.nodes || []).map((node, index) => {
      const graphId = `draft:${node.id}`
      draftByGraphId.set(graphId, node)
      return {
        id: graphId,
        parentId: node.parentRef ? `draft:${node.parentRef}` : node.formalParentId,
        position: index,
        title: node.title,
        content: {
          whenToUse: '',
          coreLogic: '',
          steps: [],
          pitfalls: [],
          checks: [],
          examples: [],
        },
        status: 'active',
        version: 0,
        createdAt: draft!.createdAt,
        updatedAt: draft!.updatedAt,
        path: [],
      }
    })
    const allMethods = [...visibleMethods, ...draftPseudoNodes]
    const byParent = new Map<string | null, MethodNode[]>()
    for (const node of allMethods) {
      const list = byParent.get(node.parentId) || []
      list.push(node)
      byParent.set(node.parentId, list)
    }
    for (const list of byParent.values()) list.sort((a, b) => a.position - b.position)

    const nodes: PositionedNode[] = []
    const edges: Array<{ from: PositionedNode; to: PositionedNode }> = []
    let row = 0

    const radiusFor = (depth: number) => RADII[Math.min(depth, RADII.length - 1)]
    const visit = (node: MethodNode, depth: number): PositionedNode => {
      const children = collapsed.has(node.id) ? [] : byParent.get(node.id) || []
      const x = 76 + depth * LAYER_GAP
      let y: number
      if (!children.length) {
        y = 64 + row * (94 + Y_GAP)
        row += 1
      } else {
        const childPositions = children.map((child) => visit(child, depth + 1))
        y =
          (childPositions[0].y +
            childPositions[childPositions.length - 1].y) /
          2
      }
      const positioned: PositionedNode = {
        node,
        depth,
        x,
        y,
        radius: radiusFor(depth),
        childCount: byParent.get(node.id)?.length || 0,
        incomingLength: 0,
        draftNode: draftByGraphId.get(node.id) || null,
      }
      nodes.push(positioned)
      for (const child of nodes.filter(
        (item) => item.node.parentId === node.id,
      )) {
        edges.push({ from: positioned, to: child })
      }
      return positioned
    }

    for (const root of byParent.get(null) || []) visit(root, 0)
    const width =
      Math.max(
        ...nodes.map((item) =>
          item.x + (item.draftNode ? DRAFT_RADII[Math.min(item.depth, 3)] : item.radius),
        ),
        64,
      ) + 80
    const height =
      Math.max(
        ...nodes.map(
          (item) =>
            item.y +
            (item.draftNode ? DRAFT_RADII[Math.min(item.depth, 3)] : item.radius) +
            42,
        ),
        64,
      ) + 50
    const layers = [...new Set(nodes.map((item) => item.depth))]
      .sort((a, b) => a - b)
      .map((depth) => ({
        depth,
        x: Math.min(...nodes.filter((item) => item.depth === depth).map((item) => item.x)),
      }))
    return { nodes, edges, width, height, layers }
  }, [methods, collapsed, draft])

  const fit = () => {
    const element = containerRef.current
    if (!element || !layout.nodes.length) return
    const rect = element.getBoundingClientRect()
    const scale = Math.max(
      0.35,
      Math.min(
        1.05,
        Math.min((rect.width - 80) / layout.width, (rect.height - 80) / layout.height),
      ),
    )
    setTransform({
      x: (rect.width - layout.width * scale) / 2,
      y: (rect.height - layout.height * scale) / 2,
      scale,
    })
  }

  useEffect(() => {
    const frame = requestAnimationFrame(fit)
    const element = containerRef.current
    const observer =
      typeof ResizeObserver !== 'undefined' && element
        ? new ResizeObserver(() => fit())
        : null
    if (element && observer) observer.observe(element)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
    // Layout dimensions are the only inputs that require refitting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.width, layout.height])

  const zoomAt = (nextScale: number, centerX: number, centerY: number) => {
    setTransform((current) => {
      const scale = Math.max(0.32, Math.min(1.8, nextScale))
      const ratio = scale / current.scale
      return {
        scale,
        x: centerX - (centerX - current.x) * ratio,
        y: centerY - (centerY - current.y) * ratio,
      }
    })
  }

  const zoomCenter = (factor: number) => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    zoomAt(transform.scale * factor, rect.width / 2, rect.height / 2)
  }

  const nodeById = new Map(layout.nodes.map((item) => [item.node.id, item]))
  const roots = layout.nodes.filter((item) => item.depth === 0)
  const colorAnchorDepth = roots.length > 1 ? 0 : 1
  const colorAnchors = layout.nodes
    .filter((item) => item.depth === colorAnchorDepth)
    .sort((a, b) => a.y - b.y)
  const anchorColorIds = new Map(
    colorAnchors.map((item, index) => [
      item.node.id,
      BRANCH_COLORS[index % BRANCH_COLORS.length],
    ]),
  )
  const colorFor = (item: PositionedNode) => {
    let current: PositionedNode | undefined = item
    while (current && current.depth > colorAnchorDepth) {
      current = current.node.parentId ? nodeById.get(current.node.parentId) : undefined
    }
    if (current && anchorColorIds.has(current.node.id)) {
      return anchorColorIds.get(current.node.id)!
    }
    return ROOT_COLOR
  }

  const normalizedQuery = query.trim().toLowerCase()
  const matches = new Set(
    normalizedQuery
      ? layout.nodes
          .filter((item) =>
            `${item.node.title} ${item.node.content.whenToUse}`
              .toLowerCase()
              .includes(normalizedQuery),
          )
          .map((item) => item.node.id)
      : [],
  )

  if (!methods.length && !draft?.nodes.length) {
    return (
      <section className="graph-empty">
        <span className="graph-empty-mark">+</span>
        <h2>还没有方法论</h2>
        <p>整理第一条方法后，它会出现在这里。</p>
        <button type="button" className="button button-primary" onClick={onCreate}>
          开始整理
        </button>
      </section>
    )
  }

  return (
    <section className="method-graph">
      <div className="graph-toolbar">
        <div>
          <h2>方法论树</h2>
          <span>{methods.length} 条方法</span>
        </div>
        <label>
          <Search size={15} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索节点"
          />
        </label>
      </div>

      <div
        ref={containerRef}
        className="graph-viewport"
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest('button,input')) return
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            originX: transform.x,
            originY: transform.y,
          }
        }}
        onPointerMove={(event) => {
          if (!drag.current || drag.current.pointerId !== event.pointerId) return
          setTransform((current) => ({
            ...current,
            x: drag.current!.originX + event.clientX - drag.current!.startX,
            y: drag.current!.originY + event.clientY - drag.current!.startY,
          }))
        }}
        onPointerUp={(event) => {
          if (drag.current?.pointerId === event.pointerId) drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
        onWheel={(event) => {
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          const factor = Math.exp(-event.deltaY * 0.0012)
          zoomAt(
            transform.scale * factor,
            event.clientX - rect.left,
            event.clientY - rect.top,
          )
        }}
      >
        <div
          className="graph-world"
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
          }}
        >
          <svg
            className="graph-edges"
            width={layout.width}
            height={layout.height}
            aria-hidden="true"
          >
            <defs>
              <marker
                id="graph-arrow"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 Z" />
              </marker>
            </defs>
            {layout.layers.map((layer) => (
              <line
                key={`guide-${layer.depth}`}
                className="layer-guide"
                x1={layer.x}
                x2={layer.x}
                y1={0}
                y2={layout.height}
              />
            ))}
            {layout.edges.map(({ from, to }) => {
              const startX =
                from.x +
                (from.draftNode ? DRAFT_RADII[Math.min(from.depth, 3)] : from.radius)
              const endX =
                to.x -
                (to.draftNode ? DRAFT_RADII[Math.min(to.depth, 3)] : to.radius)
              const middleX =
                from.depth === to.depth ? to.x : from.x + (to.x - from.x) * 0.52
              return (
                <path
                  key={`${from.node.id}-${to.node.id}`}
                  className={cn((from.draftNode || to.draftNode) && 'is-draft-edge')}
                  d={`M ${startX} ${from.y} H ${middleX} V ${to.y} H ${endX}`}
                  style={{ '--branch-color': colorFor(to) } as any}
                  markerEnd="url(#graph-arrow)"
                />
              )
            })}
          </svg>

          {layout.nodes.map((item) => {
            const { node } = item
            if (item.draftNode) {
              const approved = item.draftNode.content?.status === 'approved'
              const draftRadius = DRAFT_RADII[Math.min(item.depth, 3)]
              return (
                <div
                  key={node.id}
                  className={cn(
                    'draft-tree-node',
                    item.depth === 0 && 'is-root',
                    approved && 'is-approved',
                  )}
                  style={{
                    left: item.x - draftRadius,
                    top: item.y - draftRadius,
                    width: draftRadius * 2,
                    height: draftRadius * 2,
                    '--branch-color': colorFor(item),
                  } as any}
                >
                  <button
                    type="button"
                    onClick={() => onDraftOpen?.(item.draftNode!)}
                    title={item.draftNode.title}
                  >
                  </button>
                  <span className="draft-node-label">{item.draftNode.title}</span>
                </div>
              )
            }
            const matched = matches.has(node.id)
            const dimmed = Boolean(normalizedQuery) && !matched
            const requiredCount = node.content.checks.filter(
              (check) => check.required,
            ).length
            const isCollapsed = collapsed.has(node.id)
            return (
              <div
                key={node.id}
                className={cn(
                  'graph-node',
                  `depth-${Math.min(item.depth, 3)}`,
                  selectedId === node.id && 'is-selected',
                  matched && 'is-match',
                  dimmed && 'is-dimmed',
                )}
                style={{
                  left: item.x - item.radius,
                  top: item.y - item.radius,
                  width: item.radius * 2,
                  height: item.radius * 2,
                  '--branch-color': colorFor(item),
                } as any}
                onDoubleClick={() => onOpen(node.id)}
              >
                <button
                  type="button"
                  className="graph-node-main"
                  onClick={() => onOpen(node.id)}
                >
                  {item.depth === 0 ? (
                    <Network size={24} strokeWidth={1.8} />
                  ) : (
                    <span className="node-core" />
                  )}
                </button>
                <span className="graph-node-label">
                  <strong>{node.title}</strong>
                  <small>
                    {item.childCount
                      ? `${item.childCount} 个子项`
                      : requiredCount
                        ? `${requiredCount} 项必查`
                        : node.content.steps.length
                          ? `${node.content.steps.length} 个步骤`
                          : '方法'}
                  </small>
                </span>
                {item.childCount > 0 && (
                  <button
                    type="button"
                    className="graph-node-toggle"
                    onClick={(event) => {
                      event.stopPropagation()
                      setCollapsed((current) => {
                        const next = new Set(current)
                        if (next.has(node.id)) next.delete(node.id)
                        else next.add(node.id)
                        return next
                      })
                    }}
                    aria-label={isCollapsed ? '展开子方法' : '收起子方法'}
                  >
                    {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  </button>
                )}
              </div>
            )
          })}
        </div>

        <div className="graph-layer-headers" aria-hidden="true">
          {layout.layers.map((layer) => (
            <span
              key={layer.depth}
              style={{ left: transform.x + layer.x * transform.scale }}
            >
              第{['一', '二', '三', '四', '五', '六'][layer.depth] || layer.depth + 1}层
            </span>
          ))}
        </div>

        <div className="graph-controls" aria-label="树图缩放">
          <button type="button" onClick={() => zoomCenter(1.18)} aria-label="放大">
            <Plus size={16} />
          </button>
          <span>{Math.round(transform.scale * 100)}%</span>
          <button type="button" onClick={() => zoomCenter(0.84)} aria-label="缩小">
            <Minus size={16} />
          </button>
          <button type="button" onClick={fit} aria-label="适应画布">
            <LocateFixed size={16} />
          </button>
        </div>
      </div>
    </section>
  )
}
