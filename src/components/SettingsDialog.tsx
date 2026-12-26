import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  MonitorDown,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react'
import { api } from '../api'
import type { Health } from '../types'

type Props = {
  open: boolean
  health: Health | null
  onClose: () => void
  onRefresh: () => Promise<void>
}

export function SettingsDialog({ open, health, onClose, onRefresh }: Props) {
  const staticApp = health?.runtime === 'static'
  const ai = health?.ai
  const [mode, setMode] = useState<'auto' | 'demo' | 'deepseek'>('auto')
  const [model, setModel] = useState('deepseek-chat')
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com')
  const [apiKey, setApiKey] = useState('')
  const [revealKey, setRevealKey] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | 'clear' | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setModel(ai?.model || 'deepseek-chat')
    setBaseUrl(ai?.baseUrl || 'https://api.deepseek.com')
    setMode(ai?.preference || 'auto')
    setApiKey('')
    setRevealKey(false)
    setMessage('')
    setError('')
  }, [open, ai?.model, ai?.baseUrl, ai?.preference])

  if (!open) return null

  const saveModel = async () => {
    setBusy('save')
    setMessage('')
    setError('')
    try {
      await api('/api/settings/model', {
        method: 'PUT',
        body: JSON.stringify({
          mode,
          model,
          baseUrl,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      })
      setApiKey('')
      await onRefresh()
      setMessage('模型配置已保存到当前浏览器。')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '保存模型配置失败')
    } finally {
      setBusy(null)
    }
  }

  const testModel = async () => {
    setBusy('test')
    setMessage('')
    setError('')
    try {
      const result = await api<{ message: string }>('/api/model/probe', {
        method: 'POST',
        body: JSON.stringify({
          mode: mode === 'demo' ? 'deepseek' : mode,
          model,
          baseUrl,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      })
      await onRefresh()
      setMessage(result.message)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '模型连接检查失败')
    } finally {
      setBusy(null)
    }
  }

  const clearKey = async () => {
    setBusy('clear')
    setMessage('')
    setError('')
    try {
      await api('/api/settings/model', {
        method: 'PUT',
        body: JSON.stringify({ mode: 'auto', apiKey: '', model, baseUrl }),
      })
      await onRefresh()
      setMessage('浏览器中保存的密钥已清除，当前回到演示模式。')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '清除密钥失败')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="modal-layer" role="presentation" onMouseDown={onClose}>
      <section
        className="settings-dialog settings-dialog-rich"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="icon-button dialog-close" onClick={onClose} aria-label="关闭">
          <X size={19} />
        </button>
        <span className="eyebrow">{staticApp ? 'GitHub Pages · PWA 设置' : '本机设置'}</span>
        <h2 id="settings-title">
          {staticApp ? '模型与数据都留在这个浏览器里' : '模型与数据都留在这台电脑上'}
        </h2>
        <p className="dialog-lead">
          {staticApp
            ? '部署版没有你的私有服务器。正式方法、提案、对话与历史保存在当前浏览器的 IndexedDB；它们不会自动同步到另一台设备。'
            : '页面只负责整理和检索。正式方法、提案、对话与审批记录都会保存在本机 SQLite 数据库里。'}
        </p>

        <div className="settings-grid">
          <div className="settings-card">
            <span className="settings-icon">
              <Server size={19} />
            </span>
            <div>
              <small>当前模型</small>
              <strong>{ai?.label || '未知'}</strong>
              <p>
                模型名：{ai?.model || '—'}
                <br />
                接口地址：{ai?.baseUrl || '—'}
              </p>
            </div>
          </div>
          <div className="settings-card">
            <span className="settings-icon">
              <Database size={19} />
            </span>
            <div>
              <small>正式数据</small>
              <strong>{health?.stats.methods ?? 0} 条方法</strong>
              <p className="settings-path">{health?.dataDir || '正在读取…'}</p>
            </div>
          </div>
        </div>

        {staticApp ? (
          <div className="static-model-form">
            <div className="static-form-title">
              <KeyRound size={18} />
              <div>
                <strong>DeepSeek 浏览器直连</strong>
                <p>密钥只保存在当前浏览器的本地数据库，不会进入 GitHub、日志或页面源码。</p>
              </div>
            </div>
            <div className="static-form-grid">
              <label className="form-field">
                <span>运行方式</span>
                <div className="select-wrap">
                  <select
                    value={mode}
                    onChange={(event) =>
                      setMode(event.target.value as 'auto' | 'demo' | 'deepseek')
                    }
                  >
                    <option value="auto">自动（有密钥用 DeepSeek）</option>
                    <option value="demo">始终使用演示模式</option>
                    <option value="deepseek">强制 DeepSeek（失败时明确报错）</option>
                  </select>
                </div>
              </label>
              <label className="form-field">
                <span>模型名</span>
                <input value={model} onChange={(event) => setModel(event.target.value)} />
              </label>
              <label className="form-field static-span-two">
                <span>接口地址</span>
                <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
              </label>
              <label className="form-field static-span-two">
                <span>
                  API 密钥
                  {ai?.configured && <em>已有密钥，留空表示保持</em>}
                </span>
                <div className="secret-input">
                  <input
                    type={revealKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    placeholder={ai?.configured ? '已保存在当前浏览器' : '输入 DeepSeek API Key'}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    onClick={() => setRevealKey((value) => !value)}
                    aria-label={revealKey ? '隐藏密钥' : '显示密钥'}
                  >
                    {revealKey ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>
            </div>
            <div className="static-form-actions">
              <button
                type="button"
                className="button button-secondary"
                onClick={testModel}
                disabled={Boolean(busy)}
              >
                {busy === 'test' ? <LoaderCircle size={15} className="spin" /> : <ShieldCheck size={15} />}
                检查模型
              </button>
              <button
                type="button"
                className="button button-primary"
                onClick={saveModel}
                disabled={Boolean(busy)}
              >
                {busy === 'save' && <LoaderCircle size={15} className="spin" />}
                保存到当前浏览器
              </button>
              {ai?.configured && (
                <button
                  type="button"
                  className="button button-quiet static-clear-key"
                  onClick={clearKey}
                  disabled={Boolean(busy)}
                >
                  清除已保存密钥
                </button>
              )}
            </div>
            {(message || error) && (
              <div className={error ? 'static-form-message is-error' : 'static-form-message'}>
                {error || message}
              </div>
            )}
          </div>
        ) : (
          <div className="config-note">
            <div className="config-note-title">
              {ai?.mode === 'deepseek' ? <CheckCircle2 size={18} /> : <KeyRound size={18} />}
              <strong>
                {ai?.mode === 'deepseek'
                  ? 'DeepSeek 已配置'
                  : '当前是明确标识的演示模式'}
              </strong>
            </div>
            <p>
              在项目根目录的 <code>.env</code> 中设置{' '}
              <code>DEEPSEEK_API_KEY</code>、<code>DEEPSEEK_MODEL</code> 和{' '}
              <code>DEEPSEEK_BASE_URL</code>，然后重启服务即可。密钥不会进入浏览器、数据库或日志。
            </p>
          </div>
        )}

        {staticApp && (
          <div className="dock-note">
            <span>
              <MonitorDown size={19} />
            </span>
            <div>
              <strong>固定到程序坞</strong>
              <p>
                在 macOS Safari 中打开已部署网址，选择「文件 → 添加到程序坞」；Chrome
                可在地址栏安装应用或选择「投放、保存和共享 → 将页面作为应用安装」。
              </p>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
