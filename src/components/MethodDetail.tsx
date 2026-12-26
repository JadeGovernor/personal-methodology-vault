import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  BookOpenCheck,
  Check,
  ChevronRight,
  CircleDot,
  Clock3,
  FileClock,
  Layers3,
  Lightbulb,
  MessageSquareText,
  Network,
  Quote,
  ShieldCheck,
  Waypoints,
} from 'lucide-react'
import { api } from '../api'
import type { MethodNode, NodeVersion } from '../types'
import { formatDateTime, pathLabel } from '../utils'

type Props = {
  methods: MethodNode[]
  selectedId: string | null
  onSelect: (id: string) => void
  onCreate: () => void
}

const changeLabels: Record<string, string> = {
  create: '首次创建',
  update: '内容修改',
  move: '归属移动',
  delete: '删除前版本',
  'merge-in': '合并入本方法',
  'merge-out': '合并至其他方法',
}

export function MethodDetail({ methods, selectedId, onSelect, onCreate }: Props) {
  const [versions, setVersions] = useState<NodeVersion[]>([])
  const [loadingVersions, setLoadingVersions] = useState(false)
  const method = methods.find((item) => item.id === selectedId) || null
  const children = method
    ? methods
        .filter((item) => item.parentId === method.id)
        .sort((a, b) => a.position - b.position)
    : []

  useEffect(() => {
    let cancelled = false
    if (!selectedId) {
      setVersions([])
      return
    }
    setLoadingVersions(true)
    api<{ versions: NodeVersion[] }>(`/api/methods/${selectedId}`)
      .then((result) => {
        if (!cancelled) setVersions(result.versions)
      })
      .catch(() => {
        if (!cancelled) setVersions([])
      })
      .finally(() => {
        if (!cancelled) setLoadingVersions(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, method?.updatedAt])

  if (!method) {
    return (
      <section className="detail-panel panel detail-empty">
        <div className="detail-empty-art" aria-hidden="true">
          <span className="art-node a" />
          <span className="art-line l1" />
          <span className="art-node b" />
          <span className="art-line l2" />
          <span className="art-node c" />
          <span className="art-line l3" />
          <span className="art-node d" />
          <span className="art-core">
            <Waypoints size={30} />
          </span>
        </div>
        <span className="eyebrow">随时想起来</span>
        <h2>{methods.length ? '从左侧打开一条方法' : '把认可的思路，留在这里'}</h2>
        <p>
          {methods.length
            ? '查看它的完整路径、思考顺序、必查项，以及在这个体系中的位置。'
            : '你可以从底部打开方法助手，问一句，或者和整理助手聊几轮，把模糊的想法整理成可编辑的提案。'}
        </p>
        {methods.length === 0 ? (
          <button type="button" className="button button-primary" onClick={onCreate}>
            开始整理第一条方法 <ArrowRight size={16} />
          </button>
        ) : (
          <div className="detail-empty-tip">
            <Lightbulb size={16} />
            也可以从底部打开方法助手，答案会把你带回命中的方法。
          </div>
        )}
      </section>
    )
  }

  const content = method.content
  return (
    <article className="detail-panel panel method-detail" data-testid="method-detail">
      <div className="detail-topline">
        <nav className="breadcrumbs" aria-label="方法完整路径">
          {method.path.map((item, index) => (
            <span key={item.id}>
              {index > 0 && <ChevronRight size={13} />}
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                className={index === method.path.length - 1 ? 'is-current' : ''}
              >
                {item.title}
              </button>
            </span>
          ))}
        </nav>
        <span className="version-pill">
          <Clock3 size={13} /> 第 {method.version} 版
        </span>
      </div>

      <div className="detail-scroll">
        <header className="detail-header">
          <div className="detail-kicker">
            <span className="kicker-icon">
              <BookOpenCheck size={18} />
            </span>
            <span>{children.length ? '分支方法' : '单条方法'}</span>
          </div>
          <h1>{method.title}</h1>
          <p className="detail-meta">
            最后更新于 {formatDateTime(method.updatedAt)}
            {children.length > 0 && ` · 包含 ${children.length} 个下级内容`}
          </p>
        </header>

        {(content.whenToUse || content.coreLogic) && (
          <section className="detail-foundation">
            {content.whenToUse && (
              <div className="foundation-card">
                <span className="section-icon">
                  <CircleDot size={17} />
                </span>
                <div>
                  <h3>什么时候用</h3>
                  <p>{content.whenToUse}</p>
                </div>
              </div>
            )}
            {content.coreLogic && (
              <div className="foundation-card">
                <span className="section-icon">
                  <Waypoints size={17} />
                </span>
                <div>
                  <h3>核心逻辑</h3>
                  <p>{content.coreLogic}</p>
                </div>
              </div>
            )}
          </section>
        )}

        {content.steps.length > 0 && (
          <section className="detail-section">
            <div className="section-heading">
              <div>
                <span className="eyebrow">沿着同一条链路</span>
                <h2>思考与行动顺序</h2>
              </div>
              <span className="section-count">{content.steps.length} 步</span>
            </div>
            <ol className="step-list">
              {content.steps.map((step, index) => (
                <li key={step.id}>
                  <span className="step-number">{String(index + 1).padStart(2, '0')}</span>
                  <div className="step-content">
                    <p>{step.text}</p>
                    {index < content.steps.length - 1 && (
                      <span className="step-connector" aria-hidden="true" />
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {content.checks.length > 0 && (
          <section className="detail-section check-section">
            <div className="section-heading">
              <div>
                <span className="eyebrow">交付前，停一下</span>
                <h2>检查项</h2>
              </div>
              <span className="section-count">
                {content.checks.filter((item) => item.required).length} 项必查
              </span>
            </div>
            <div className="check-list">
              {content.checks.map((check) => (
                <div
                  key={check.id}
                  className={check.required ? 'check-item is-required' : 'check-item'}
                >
                  <span className="check-box">
                    {check.required ? <ShieldCheck size={17} /> : <Check size={16} />}
                  </span>
                  <p>{check.text}</p>
                  <span className="check-tag">{check.required ? '必查' : '建议'}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {content.pitfalls.length > 0 && (
          <section className="detail-section">
            <div className="section-heading">
              <div>
                <span className="eyebrow">容易漏掉</span>
                <h2>易错点</h2>
              </div>
            </div>
            <div className="pitfall-grid">
              {content.pitfalls.map((item, index) => (
                <div className="pitfall-card" key={item.id}>
                  <span>
                    <AlertTriangle size={17} />
                  </span>
                  <p>{item.text}</p>
                  <small>{String(index + 1).padStart(2, '0')}</small>
                </div>
              ))}
            </div>
          </section>
        )}

        {content.examples.length > 0 && (
          <section className="detail-section">
            <div className="section-heading">
              <div>
                <span className="eyebrow">放在具体情境里</span>
                <h2>例子</h2>
              </div>
            </div>
            <div className="example-list">
              {content.examples.map((example) => (
                <blockquote key={example.id}>
                  <Quote size={18} />
                  <p>{example.text}</p>
                </blockquote>
              ))}
            </div>
          </section>
        )}

        {children.length > 0 && (
          <section className="detail-section">
            <div className="section-heading">
              <div>
                <span className="eyebrow">顺着这条链路继续走</span>
                <h2>下级方法</h2>
              </div>
              <span className="section-count">{children.length}</span>
            </div>
            <div className="child-method-grid">
              {children.map((child) => (
                <button
                  type="button"
                  key={child.id}
                  className="child-method-card"
                  onClick={() => onSelect(child.id)}
                >
                  <span className="child-icon">
                    <Network size={17} />
                  </span>
                  <span>
                    <strong>{child.title}</strong>
                    <small>
                      {child.content.steps.length
                        ? `${child.content.steps.length} 个步骤`
                        : child.content.whenToUse || '打开查看正文'}
                    </small>
                  </span>
                  <ArrowRight size={16} />
                </button>
              ))}
            </div>
          </section>
        )}

        {!content.whenToUse &&
          !content.coreLogic &&
          content.steps.length === 0 &&
          content.checks.length === 0 &&
          content.pitfalls.length === 0 &&
          content.examples.length === 0 &&
          children.length === 0 && (
            <div className="detail-blank">
              <MessageSquareText size={22} />
              <p>这条方法目前只有标题。可以到「方法论创建」里对 AI 说你想补充什么。</p>
            </div>
          )}

        <details className="version-history">
          <summary>
            <span>
              <FileClock size={17} />
              修改记录
            </span>
            <small>
              {loadingVersions ? '读取中…' : `${versions.length} 个版本`}
            </small>
          </summary>
          <div className="version-list">
            {versions.map((version) => (
              <div className="version-row" key={version.id}>
                <span className="version-number">v{version.version}</span>
                <div>
                  <strong>{changeLabels[version.changeType] || version.changeType}</strong>
                  <p>{version.reason || '通过提案审批写入。'}</p>
                </div>
                <time>{formatDateTime(version.createdAt)}</time>
                <span className="version-path">{pathLabel(version.snapshot?.path)}</span>
              </div>
            ))}
          </div>
        </details>
      </div>
    </article>
  )
}
