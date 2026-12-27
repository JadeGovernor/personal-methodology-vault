const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
}

function response(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  })
}

function error(message, status = 400) {
  return response({ error: message }, status)
}

function corsHeaders(request) {
  return {
    'Access-Control-Allow-Origin': request.headers.get('Origin') || '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

function withCors(request, result) {
  const headers = new Headers(result.headers)
  for (const [key, value] of Object.entries(corsHeaders(request))) {
    headers.set(key, value)
  }
  return new Response(result.body, { status: result.status, headers })
}

async function digest(value) {
  const bytes = new TextEncoder().encode(value)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function bearer(request) {
  const value = request.headers.get('Authorization') || ''
  return value.startsWith('Bearer ') ? value.slice(7).trim() : ''
}

async function deviceFromRequest(request, env) {
  const token = bearer(request)
  if (!token) return null
  const tokenHash = await digest(token)
  const device = await env.DB.prepare(
    'SELECT id, name, created_at, last_seen_at FROM devices WHERE token_hash = ?',
  )
    .bind(tokenHash)
    .first()
  if (!device) return null
  await env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), device.id)
    .run()
  return device
}

async function requireDevice(request, env) {
  const device = await deviceFromRequest(request, env)
  if (!device) throw new HttpError('设备未授权，请重新配对', 401)
  return device
}

async function isAdmin(request, env) {
  const token = bearer(request)
  return Boolean(token && env.SYNC_ADMIN_SECRET && token === env.SYNC_ADMIN_SECRET)
}

class HttpError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function randomToken(bytes = 32) {
  const buffer = new Uint8Array(bytes)
  crypto.getRandomValues(buffer)
  return [...buffer]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
}

function pairCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const buffer = new Uint8Array(8)
  crypto.getRandomValues(buffer)
  return [...buffer].map((value) => alphabet[value % alphabet.length]).join('')
}

async function createPairCode(env, createdBy) {
  const code = pairCode()
  const now = Date.now()
  const expiresAt = now + 15 * 60 * 1000
  await env.DB.prepare('DELETE FROM pair_codes WHERE expires_at < ?').bind(now).run()
  await env.DB.prepare(
    'INSERT INTO pair_codes (code_hash, expires_at, created_by, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(await digest(code), expiresAt, createdBy, new Date(now).toISOString())
    .run()
  return { code, expiresAt: new Date(expiresAt).toISOString() }
}

async function ensureSchema(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pair_codes (
      code_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS vault_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL,
      object_key TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS object_chunks (
      object_key TEXT NOT NULL, chunk_index INTEGER NOT NULL, data BLOB NOT NULL,
      content_type TEXT NOT NULL, PRIMARY KEY (object_key, chunk_index)
    )`),
  ])
}

const CHUNK_SIZE = 512 * 1024

async function putObject(env, key, data, contentType) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    chunks.push(bytes.slice(offset, offset + CHUNK_SIZE))
  }
  if (!chunks.length) chunks.push(new Uint8Array())
  await env.DB.prepare('DELETE FROM object_chunks WHERE object_key = ?').bind(key).run()
  for (let start = 0; start < chunks.length; start += 50) {
    const batch = chunks.slice(start, start + 50).map((chunk, localIndex) =>
      env.DB.prepare(
        'INSERT INTO object_chunks (object_key, chunk_index, data, content_type) VALUES (?, ?, ?, ?)',
      ).bind(key, start + localIndex, chunk, contentType),
    )
    await env.DB.batch(batch)
  }
}

async function getObject(env, key) {
  const rows = await env.DB.prepare(
    'SELECT data, content_type FROM object_chunks WHERE object_key = ? ORDER BY chunk_index',
  )
    .bind(key)
    .all()
  if (!rows.results?.length) return null
  const chunks = rows.results.map((row) =>
    row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : new Uint8Array(row.data),
  )
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { data: output, contentType: rows.results[0].content_type }
}

async function handle(request, env) {
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) })
  }
  if (url.pathname === '/v1/health') {
    return response({ ok: true, service: 'method-vault-sync' })
  }
  await ensureSchema(env)

  if (request.method === 'POST' && url.pathname === '/v1/bootstrap-pair-code') {
    if (!(await isAdmin(request, env))) return error('管理凭证无效', 401)
    return response(await createPairCode(env, 'bootstrap'))
  }

  if (request.method === 'POST' && url.pathname === '/v1/pair-code') {
    const device = await requireDevice(request, env)
    return response(await createPairCode(env, device.id))
  }

  if (request.method === 'POST' && url.pathname === '/v1/pair') {
    const body = await request.json().catch(() => ({}))
    const code = String(body.code || '').trim().toUpperCase()
    if (!code) return error('请输入配对码')
    const codeHash = await digest(code)
    const row = await env.DB.prepare(
      'SELECT expires_at FROM pair_codes WHERE code_hash = ?',
    )
      .bind(codeHash)
      .first()
    if (!row || Number(row.expires_at) < Date.now()) {
      return error('配对码无效或已过期', 401)
    }
    const id = crypto.randomUUID()
    const token = randomToken()
    const timestamp = new Date().toISOString()
    await env.DB.batch([
      env.DB.prepare('DELETE FROM pair_codes WHERE code_hash = ?').bind(codeHash),
      env.DB.prepare(
        'INSERT INTO devices (id, name, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
      ).bind(
        id,
        String(body.deviceName || '未命名设备').slice(0, 80),
        await digest(token),
        timestamp,
        timestamp,
      ),
    ])
    return response({ deviceId: id, deviceToken: token, deviceName: body.deviceName })
  }

  if (request.method === 'GET' && url.pathname === '/v1/sync/pull') {
    await requireDevice(request, env)
    const after = Number(url.searchParams.get('after') || 0)
    const meta = await env.DB.prepare('SELECT * FROM vault_meta WHERE id = 1').first()
    if (!meta) return response({ revision: 0, changed: false, state: null })
    if (Number(meta.revision) === after) {
      return response({ revision: Number(meta.revision), changed: false })
    }
    const object = await getObject(env, meta.object_key)
    if (!object) return error('云端快照缺失', 500)
    return response({
      revision: Number(meta.revision),
      changed: true,
      state: JSON.parse(new TextDecoder().decode(object.data)),
      updatedAt: meta.updated_at,
    })
  }

  if (request.method === 'POST' && url.pathname === '/v1/sync/push') {
    const device = await requireDevice(request, env)
    const body = await request.json().catch(() => ({}))
    if (!body.state || typeof body.state !== 'object') return error('同步内容无效')
    const baseRevision = Number(body.baseRevision || 0)
    const meta = await env.DB.prepare('SELECT * FROM vault_meta WHERE id = 1').first()
    const currentRevision = Number(meta?.revision || 0)
    if (currentRevision !== baseRevision) {
      return response(
        { error: '云端已有更新，需要合并后再提交', revision: currentRevision },
        409,
      )
    }
    const revision = currentRevision + 1
    const objectKey = `state/revision-${String(revision).padStart(8, '0')}.json`
    const updatedAt = new Date().toISOString()
    await putObject(
      env,
      objectKey,
      new TextEncoder().encode(JSON.stringify(body.state)),
      'application/json; charset=utf-8',
    )
    await env.DB.prepare(
      `INSERT INTO vault_meta (id, revision, object_key, updated_at, updated_by)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         revision = excluded.revision,
         object_key = excluded.object_key,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    )
      .bind(revision, objectKey, updatedAt, device.id)
      .run()
    return response({ revision, updatedAt })
  }

  const fileMatch = url.pathname.match(/^\/v1\/files\/([^/]+)$/)
  if (fileMatch) {
    await requireDevice(request, env)
    const key = `files/${fileMatch[1]}`
    if (request.method === 'PUT') {
      const buffer = await request.arrayBuffer()
      if (!buffer.byteLength) return error('文件为空')
      await putObject(
        env,
        key,
        buffer,
        request.headers.get('Content-Type') || 'application/pdf',
      )
      return response({ ok: true, size: buffer.byteLength })
    }
    if (request.method === 'GET') {
      const object = await getObject(env, key)
      if (!object) return error('云端没有这个 PDF', 404)
      return new Response(object.data, {
        headers: {
          'Content-Type': object.contentType || 'application/pdf',
          'Cache-Control': 'private, max-age=31536000, immutable',
        },
      })
    }
  }

  if (request.method === 'GET' && url.pathname === '/v1/files') {
    await requireDevice(request, env)
    const rows = await env.DB.prepare(
      "SELECT DISTINCT object_key FROM object_chunks WHERE object_key LIKE 'files/%'",
    ).all()
    return response({
      files: (rows.results || []).map((item) => item.object_key.slice('files/'.length)),
    })
  }

  return error('接口不存在', 404)
}

export default {
  async fetch(request, env) {
    try {
      return withCors(request, await handle(request, env))
    } catch (cause) {
      const status = cause instanceof HttpError ? cause.status : 500
      return withCors(
        request,
        error(cause instanceof Error ? cause.message : '服务处理失败', status),
      )
    }
  },
}
