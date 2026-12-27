import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const endpoint = (
  process.argv.find((value) => value.startsWith('--endpoint='))?.slice(11) ||
  'https://method-vault-sync.pages.dev'
).replace(/\/+$/, '')
const tokenPath = path.join(os.homedir(), '.config/method-vault-sync/admin-token')
const token = (await readFile(tokenPath, 'utf8')).trim()
const response = await fetch(`${endpoint}/v1/bootstrap-pair-code`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: '{}',
})
const data = await response.json().catch(() => ({}))
if (!response.ok) {
  console.error(data.error || `创建配对码失败（${response.status}）`)
  process.exit(1)
}
console.log(`首次配对码：${data.code}`)
console.log(`有效期至：${data.expiresAt}`)
