import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  MonitorDown,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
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
  const [model, setModel] = useState('deepseek-flash')
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com')
  const [apiKey, setApiKey] = useState('')
  const [revealKey, setRevealKey] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | 'clear' | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [sync, setSync] = useState<{
    configured: boolean
    endpoint: string
    deviceName: string
    lastRevision: number
    lastSyncAt: string | null
    dirty: boolean
  } | null>(null)
  const [syncEndpoint, setSyncEndpoint] = useState('https://method-vault-sync.pages.dev')
  const [syncCode, setSyncCode] = useState('')
  const [deviceName, setDeviceName] = useState('Mac')
  const [phoneCode, setPhoneCode] = useState('')
  const [syncBusy, setSyncBusy] = useState<string | null>(null)
  const [syncMessage, setSyncMessage] = useState('')
  const [syncError, setSyncError] = useState('')

  useEffect(() => {
    if (!open) return
    setModel(ai?.model || 'deepseek-flash')
    setBaseUrl(ai?.baseUrl || 'https://api.deepseek.com')
    setMode(ai?.preference || 'auto')
    setApiKey('')
    setRevealKey(false)
    setMessage('')
    setError('')
  }, [open, ai?.model, ai?.baseUrl, ai?.preference])

  useEffect(() => {
    if (!open || !staticApp) return
    setSyncMessage('')
    setSyncError('')
    api<{ configured: boolean; endpoint: string; deviceName: string; lastRevision: number; lastSyncAt: string | null; dirty: boolean }>(
      '/api/sync/status',
    )
      .then((status) => {
        setSync(status)
        setSyncEndpoint(status.endpoint || 'https://method-vault-sync.pages.dev')
        setDeviceName(status.deviceName || (/iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'Mac'))
      })
      .catch(() => undefined)
  }, [open, staticApp])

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

  const connectSync = async () => {
    setSyncBusy('connect')
    setSyncMessage('')
    setSyncError('')
    try {
      await api('/api/sync/pair', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: syncEndpoint,
          code: syncCode,
          deviceName,
        }),
      })
      const status = await api<typeof sync>('/api/sync/status')
      setSync(status)
      setSyncCode('')
      await onRefresh()
      setSyncMessage('同步已连接，云端与本地已完成合并。')
    } catch (requestError) {
      setSyncError(requestError instanceof Error ? requestError.message : '连接同步失败')
    } finally {
      setSyncBusy(null)
    }
  }

  const syncNow = async () => {
    setSyncBusy('sync')
    setSyncMessage('')
    setSyncError('')
    try {
      await api('/api/sync/now', { method: 'POST', body: '{}' })
      setSync(await api<typeof sync>('/api/sync/status'))
      await onRefresh()
      setSyncMessage('同步完成。')
    } catch (requestError) {
      setSyncError(requestError instanceof Error ? requestError.message : '同步失败')
    } finally {
      setSyncBusy(null)
    }
  }

  const createPhoneCode = async () => {
    setSyncBusy('code')
    setSyncError('')
    try {
      const result = await api<{ code: string; expiresAt: string }>('/api/sync/pair-code', {
        method: 'POST',
        body: '{}',
      })
      setPhoneCode(result.code)
      setSyncMessage(`15 分钟内有效：${result.code}`)
    } catch (requestError) {
      setSyncError(requestError instanceof Error ? requestError.message : '生成配对码失败')
    } finally {
      setSyncBusy(null)
    }
  }

  const disconnectSync = async () => {
    setSyncBusy('disconnect')
    try {
      await api('/api/sync/disconnect', { method: 'POST', body: '{}' })
      setSync(await api<typeof sync>('/api/sync/status'))
      setPhoneCode('')
      setSyncMessage('此设备已断开同步，本地数据仍保留。')
    } catch (requestError) {
      setSyncError(requestError instanceof Error ? requestError.message : '断开同步失败')
    } finally {
      setSyncBusy(null)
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
        <span className="eyebrow">设置</span>
        <h2 id="settings-title">模型与数据</h2>
        {staticApp && <p className="dialog-lead">数据只保存在当前浏览器。</p>}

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
                <strong>DeepSeek</strong>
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
                    <option value="auto">自动</option>
                    <option value="demo">演示规则（非模型）</option>
                    <option value="deepseek">DeepSeek</option>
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
          <div className="sync-panel">
            <div className="static-form-title">
              <RefreshCw size={18} />
              <div>
                <strong>双端同步</strong>
                <p>知识内容同步到 Cloudflare，DeepSeek 密钥只保留在本设备。</p>
              </div>
            </div>
            {sync?.configured ? (
              <>
                <div className="sync-connected">
                  <span>
                    <Smartphone size={16} />
                  </span>
                  <div>
                    <strong>{sync.deviceName || deviceName}</strong>
                    <p>
                      {sync.dirty ? '有本地修改等待同步' : '已同步'}
                      {sync.lastSyncAt ? ` · ${new Date(sync.lastSyncAt).toLocaleString('zh-CN')}` : ''}
                    </p>
                  </div>
                </div>
                <div className="static-form-actions">
                  <button
                    type="button"
                    className="button button-primary"
                    onClick={syncNow}
                    disabled={Boolean(syncBusy)}
                  >
                    <RefreshCw size={15} /> 立即同步
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={createPhoneCode}
                    disabled={Boolean(syncBusy)}
                  >
                    <Smartphone size={15} /> 生成手机配对码
                  </button>
                  <button
                    type="button"
                    className="button button-quiet static-clear-key"
                    onClick={disconnectSync}
                    disabled={Boolean(syncBusy)}
                  >
                    断开同步
                  </button>
                </div>
                {phoneCode && (
                  <div className="sync-pair-code">
                    <span>在手机设置中输入</span>
                    <strong>{phoneCode}</strong>
                    <small>15 分钟内有效，只能使用一次</small>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="static-form-grid">
                  <label className="form-field">
                    <span>设备名称</span>
                    <input value={deviceName} onChange={(event) => setDeviceName(event.target.value)} />
                  </label>
                  <label className="form-field">
                    <span>配对码</span>
                    <input
                      value={syncCode}
                      onChange={(event) => setSyncCode(event.target.value.toUpperCase())}
                      placeholder="8 位配对码"
                      autoComplete="off"
                    />
                  </label>
                  <label className="form-field static-span-two">
                    <span>同步地址</span>
                    <input value={syncEndpoint} onChange={(event) => setSyncEndpoint(event.target.value)} />
                  </label>
                </div>
                <div className="static-form-actions">
                  <button
                    type="button"
                    className="button button-primary"
                    onClick={connectSync}
                    disabled={Boolean(syncBusy) || !syncCode.trim()}
                  >
                    {syncBusy === 'connect' && <LoaderCircle size={15} className="spin" />}
                    连接同步
                  </button>
                </div>
                <p className="sync-help">先在 Mac 的设置里生成手机配对码，再在手机中输入。</p>
              </>
            )}
            {(syncMessage || syncError) && (
              <div className={syncError ? 'static-form-message is-error' : 'static-form-message'}>
                {syncError || syncMessage}
              </div>
            )}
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
                Safari：文件 → 添加到程序坞。Chrome：地址栏安装应用。
              </p>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
