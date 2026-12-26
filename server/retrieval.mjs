const SYNONYM_GROUPS = [
  ['PRD', '产品需求文档', '需求文档', '产品需求', '需求说明'],
  ['失败', '异常', '报错', '错误', '出错'],
  ['兜底', '降级', '保底', '恢复', '补救'],
  ['重试', '再试一次', '重新尝试'],
  ['流程', '步骤', '顺序', '怎么做', '怎么写', '如何写'],
  ['竞品', '竞争产品', '竞争对手', '竞争分析'],
  ['用户研究', '用户调研', '研究用户'],
  ['上线', '发布', '投产'],
  ['复盘', '事后复盘', '回顾', '总结'],
  ['验证', '验证效果'],
  ['验收', '验收标准'],
  ['检查', '检查项', '核对', '核验'],
  ['市场', '行业', '赛道'],
]

const QUERY_NOISE = [
  '请问',
  '请帮我',
  '帮我',
  '我的方法',
  '方法论库里',
  '库里',
  '产品经理',
  '应该',
  '可以',
  '怎么写',
  '如何写',
  '怎么做',
  '怎么',
  '是什么',
  '有哪些',
  '的流程',
  '步骤',
]

function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{Script=Han}a-z0-9]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function canonicalize(text) {
  let output = normalize(text)
  for (const group of SYNONYM_GROUPS) {
    const canonical = normalize(group[0])
    for (const term of group) {
      output = output.replaceAll(normalize(term), canonical)
    }
  }
  return output
}

function cleanQuery(text) {
  let output = canonicalize(text)
  for (const noise of QUERY_NOISE) {
    output = output.replaceAll(normalize(noise), ' ')
  }
  // 删除很泛的单字，它们容易制造无意义命中。
  output = output.replace(/[的了吗呢我你他她它是在有和与及要会把被就也都还又很更做用写问查]/gu, ' ')
  return output.replace(/\s+/g, ' ').trim()
}

function ngrams(text, size = 2) {
  const compact = text.replace(/\s+/g, '')
  const result = new Set()
  if (!compact) return result
  for (const word of text.split(/\s+/)) {
    if (/^[a-z0-9]+$/.test(word) && word.length > 1) result.add(word)
    for (let i = 0; i + size <= word.length; i += 1) {
      result.add(`${word.slice(i, i + size)}@${size}`)
    }
  }
  for (let i = 0; i + size <= compact.length; i += 1) {
    const part = compact.slice(i, i + size)
    if (/^[\p{Script=Han}]{2}$/u.test(part)) result.add(part)
  }
  return result
}

function overlap(querySet, targetSet) {
  if (!querySet.size || !targetSet.size) return 0
  let hits = 0
  for (const item of querySet) {
    if (targetSet.has(item)) hits += 1
  }
  return hits / Math.sqrt(querySet.size * Math.max(targetSet.size, 1))
}

export function nodeSearchText(node) {
  const content = node.content || {}
  return [
    node.title,
    ...(node.path || []).map((item) => item.title),
    content.whenToUse,
    content.coreLogic,
    ...(content.steps || []).map((item) => item.text),
    ...(content.pitfalls || []).map((item) => item.text),
    ...(content.checks || []).map((item) => `${item.required ? '必查' : ''} ${item.text}`),
    ...(content.examples || []).map((item) => item.text),
  ].join(' ')
}

export function scoreNode(query, node) {
  const normalizedQuery = canonicalize(query)
  const clean = cleanQuery(query)
  if (!clean) return 0
  const title = canonicalize(node.title)
  const search = canonicalize(nodeSearchText(node))
  const cleanParts = clean.split(/\s+/).filter((part) => part.length >= 2)
  let score = 0

  if (title === clean) score += 45
  if (title.includes(clean) || clean.includes(title)) score += 24

  for (const part of cleanParts) {
    if (part.length < 2) continue
    if (title.includes(part)) score += 12 + Math.min(part.length, 8)
    else if (search.includes(part)) score += 5 + Math.min(part.length, 6)
  }

  for (const group of SYNONYM_GROUPS) {
    const queryHas = group.some((term) => normalizedQuery.includes(normalize(term)))
    if (!queryHas) continue
    const targetHas = group.some((term) => search.includes(normalize(term)))
    if (!targetHas) continue
    const titleHas = group.some((term) => title.includes(normalize(term)))
    score += titleHas ? 13 : 4
  }

  const queryGrams = ngrams(clean)
  const titleGrams = ngrams(title)
  const searchGrams = ngrams(search)
  score += overlap(queryGrams, titleGrams) * 32
  score += overlap(queryGrams, searchGrams) * 11

  // 有多个不同中文二字片段命中时，再给小奖励，避免长文偶然命中一次就排前。
  let distinctHits = 0
  for (const gram of queryGrams) {
    if (searchGrams.has(gram)) distinctHits += 1
  }
  if (distinctHits >= 3) score += Math.min(distinctHits - 2, 8) * 1.5
  return score
}

export function searchApproved(methods, query, { limit = 8, threshold = 3.5 } = {}) {
  const ranked = methods
    .filter((node) => node.status === 'active')
    .map((node) => ({ node, score: scoreNode(query, node) }))
    .filter((item) => item.score >= threshold)
    .sort((a, b) => b.score - a.score || b.node.updatedAt.localeCompare(a.node.updatedAt))
  return ranked.slice(0, limit)
}

export function sourceReference(node, score = null) {
  return {
    id: node.id,
    title: node.title,
    path: node.path || [],
    version: node.version,
    score,
    requiredChecks: (node.content?.checks || [])
      .filter((item) => item.required)
      .map((item) => ({ id: item.id, text: item.text })),
  }
}
