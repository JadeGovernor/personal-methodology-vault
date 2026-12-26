import { randomUUID } from 'node:crypto'

export const now = () => new Date().toISOString()
export const uid = (prefix = '') => `${prefix}${randomUUID()}`

export function safeJsonParse(value, fallback = null) {
  if (value == null) return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

export function asString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function clampText(value, max = 20000) {
  return asString(value).slice(0, max)
}

export function normalizeEntryList(value, { allowRequired = false } = {}) {
  if (!Array.isArray(value)) return []
  const output = []
  for (const item of value) {
    const text = typeof item === 'string' ? item.trim() : asString(item?.text)
    if (!text) continue
    const entry = { id: asString(item?.id) || uid('item_'), text: text.slice(0, 5000) }
    if (allowRequired) entry.required = item?.required !== false
    output.push(entry)
  }
  return output
}

export function normalizeContent(value = {}) {
  return {
    whenToUse: clampText(value.whenToUse, 5000),
    coreLogic: clampText(value.coreLogic, 10000),
    steps: normalizeEntryList(value.steps),
    pitfalls: normalizeEntryList(value.pitfalls),
    checks: normalizeEntryList(value.checks, { allowRequired: true }),
    examples: normalizeEntryList(value.examples),
  }
}

export function clone(value) {
  return structuredClone(value)
}

export function parseIdList(value) {
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string')
  const parsed = safeJsonParse(value, [])
  return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []
}

export function json(value) {
  return JSON.stringify(value)
}

export function slugTitle(text, fallback = '新对话') {
  const compact = asString(text).replace(/\s+/g, ' ').replace(/[？?。.!！]+$/u, '')
  return compact ? compact.slice(0, 32) : fallback
}

export function dedupeById(items) {
  const seen = new Set()
  return items.filter((item) => {
    if (!item?.id || seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}
