import { searchApproved, sourceReference } from './retrieval.mjs'
import { prepareProposalBatch } from './proposals.mjs'
import { asString, json, safeJsonParse, slugTitle } from './utils.mjs'

export function aiConfig(env = process.env) {
  const configured = Boolean(env.DEEPSEEK_API_KEY)
  const requested = String(env.METHOD_AI_MODE || 'auto').toLowerCase()
  const demo = requested === 'demo'
  const unconfigured = !demo && !configured
  return {
    mode: demo ? 'demo' : unconfigured ? 'unconfigured' : 'deepseek',
    configured,
    label: demo
      ? '演示规则 · 非模型'
      : unconfigured
        ? 'DeepSeek 尚未配置'
        : 'DeepSeek Flash',
    model: env.DEEPSEEK_MODEL || 'deepseek-flash',
    baseUrl: (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, ''),
    apiKey: configured ? env.DEEPSEEK_API_KEY : '',
  }
}

function extractJson(content) {
  const trimmed = String(content ?? '').trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  try {
    return JSON.parse(candidate)
  } catch {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1))
    throw new Error('模型返回的不是可解析的 JSON')
  }
}

async function callModelOnce(
  config,
  messages,
  { jsonMode = true, maxTokens = 24000, thinking = true, timeoutMs = 150000 } = {},
) {
  if (!config.apiKey) throw new Error('尚未配置 DeepSeek API 凭证')
  const startedAt = Date.now()
  let response
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        ...(thinking
          ? { thinking: { type: 'enabled' }, reasoning_effort: 'high' }
          : { thinking: { type: 'disabled' }, temperature: 0 }),
        max_tokens: maxTokens,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new Error('DeepSeek 请求超时，请稍后重试')
    throw new Error('暂时连接不上 DeepSeek，请检查本机网络')
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    let message = ''
    try {
      message = JSON.parse(body)?.error?.message || ''
    } catch {
      message = ''
    }
    const statusMessage =
      response.status === 401
        ? 'DeepSeek 凭证无效，请检查 DEEPSEEK_API_KEY'
        : response.status === 429
          ? 'DeepSeek 请求过于频繁，请稍后再试'
          : `DeepSeek 调用失败（${response.status}）${message ? `：${message.slice(0, 120)}` : ''}`
    throw new Error(statusMessage)
  }
  const data = await response.json()
  const message = data?.choices?.[0]?.message
  const choice = data?.choices?.[0]
  const content = message?.content
  const meta = {
    provider: 'deepseek',
    model: data?.model || config.model,
    latencyMs: Date.now() - startedAt,
    thinking,
    finishReason: choice?.finish_reason || null,
    usage: data?.usage || null,
  }
  if (!content || !String(content).trim()) {
    const reason =
      meta.finishReason === 'length'
        ? '模型输出额度已用尽，最终正文为空'
        : '模型只返回了推理过程，没有返回最终正文'
    throw new Error(`${reason}。已完成 ${(meta.latencyMs / 1000).toFixed(1)} 秒`)
  }
  try {
    return { value: jsonMode ? extractJson(content) : content, meta }
  } catch {
    throw new Error(`模型返回的格式无法识别。已完成 ${(meta.latencyMs / 1000).toFixed(1)} 秒`)
  }
}

async function callModel(config, messages, options = {}) {
  try {
    return await callModelOnce(config, messages, options)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (
      options.jsonMode !== false &&
      (message.includes('格式无法识别') || message.includes('最终正文为空'))
    ) {
      const retried = await callModelOnce(config, messages, {
        ...options,
        thinking: false,
        maxTokens: Math.min(Number(options.maxTokens || 16000), 16000),
      })
      retried.meta.repaired = true
      return retried
    }
    throw error
  }
}

export async function probeModel(env = process.env) {
  const config = aiConfig(env)
  if (config.mode === 'demo') {
    return { mode: 'demo', message: '当前强制使用演示模式，没有调用外部模型。' }
  }
  if (!config.apiKey) throw new Error('尚未配置 DEEPSEEK_API_KEY')
  const result = await callModel(
    config,
    [
      { role: 'system', content: '你是连接检查助手。只回复 OK，不要输出其他内容。' },
      { role: 'user', content: '连接检查' },
    ],
    { jsonMode: false, maxTokens: 32, thinking: false, timeoutMs: 30000 },
  )
  return {
    mode: 'deepseek',
    model: result.meta.model,
    latencyMs: result.meta.latencyMs,
    message: `DeepSeek 鉴权与生成正常（${(result.meta.latencyMs / 1000).toFixed(1)} 秒）。`,
  }
}

function cleanOcrText(value) {
  return String(value || '')
    .replace(/<｜ref｜>/gu, '')
    .replace(/<｜\/ref｜>/gu, '')
    .replace(/<｜box｜>\[\[.*?\]\]<｜\/box｜>/gu, '')
    .replace(/<｜box｜>.*?<｜\/box｜>/gu, '')
    .trim()
}

async function recognizePdf(config, buffer, filename) {
  if (!config.apiKey) throw new Error('请先配置 DeepSeek API 密钥')
  const startedAt = Date.now()
  const form = new FormData()
  form.set('purpose', 'rich_layout_recognition')
  form.set(
    'file',
    new Blob([buffer], { type: 'application/pdf' }),
    filename || 'document.pdf',
  )
  let response
  try {
    response = await fetch(`${config.baseUrl}/v1/tools/ocr`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(200000),
    })
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new Error('PDF 识别超时，请稍后重试')
    throw new Error('暂时无法连接 DeepSeek PDF 识别服务')
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const detail = asString(body?.error?.message)
    if (response.status === 413) throw new Error('PDF 超过 100MB 限制')
    if (response.status === 402) throw new Error('DeepSeek 账户余额不足，无法识别 PDF')
    throw new Error(
      `PDF 识别失败（${response.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`,
    )
  }
  const text = (await response.text()).trim()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('PDF 识别结果格式异常，请重试')
  }
  const pages = (Array.isArray(data.pages) ? data.pages : []).map((page) => ({
    index: Number(page.index || 0),
    text: cleanOcrText(page.text),
    finishReason: page.finish_reason || null,
  }))
  return {
    pages,
    pageCount: Number(data.page_count || pages.length),
    ocrText: pages
      .map((page) => `[第 ${page.index + 1} 页]\n${page.text}`)
      .join('\n\n'),
    latencyMs: Date.now() - startedAt,
  }
}

function compactContent(content) {
  const text = (value, max) => String(value || '').slice(0, max)
  return {
    whenToUse: text(content?.whenToUse, 500),
    coreLogic: text(content?.coreLogic, 800),
    steps: (content?.steps || []).slice(0, 14).map((item) => text(item.text, 700)),
    pitfalls: (content?.pitfalls || []).slice(0, 10).map((item) => text(item.text, 500)),
    checks: (content?.checks || []).slice(0, 16).map((item) => ({
      text: text(item.text, 500),
      required: item.required !== false,
    })),
    examples: (content?.examples || []).slice(0, 6).map((item) => text(item.text, 500)),
  }
}

function treeContext(methods, relevantIds = []) {
  const relevant = new Set(relevantIds)
  return {
    catalog: methods.map((node) => ({
      id: node.id,
      parentId: node.parentId,
      title: node.title,
      path: (node.path || []).map((item) => item.title).join(' / '),
      hasChildren: methods.some((item) => item.parentId === node.id),
      detailIncluded: relevant.has(node.id),
    })),
    relevantDetails: methods
      .filter((node) => relevant.has(node.id))
      .map((node) => ({
        id: node.id,
        parentId: node.parentId,
        title: node.title,
        path: (node.path || []).map((item) => item.title).join(' / '),
        content: compactContent(node.content),
      })),
  }
}

function recentConversation(messages, limit = 18) {
  return messages.slice(-limit).map((message) => ({
    role: message.role === 'assistant' ? 'assistant' : 'user',
    content: message.metadata?.modelContent || message.content,
  }))
}

function creationSystemPrompt(context) {
  return `你是一个严谨的个人方法论整理助手。用户是产品经理，正在维护一棵只属于他的方法论树。

你必须遵守：
1. 你只能提出提案，绝对不能声称已经写入正式库。正式树只有用户明确批准后才会改变。
2. 不要用外部通用知识冒充用户的既有方法。可以补充思考问题，但要明确这是为了帮用户完善方法。
3. 判断归属时，问两个问题：这段内容是在补充一个已经在问的问题，还是新回答了一个独立问题？补细节时用 update；独立成体系时用 create 成子方法；没有合适上位分类时才建议新建分支。
4. 用户粘贴混杂笔记时，必须按内容和问题边界拆成多条独立提案，不要整段塞进一个方法。
5. 一条方法最重要的是一条具体、有先后顺序的思考或行动链路。steps 的每一项都要是能直接照着做的一步，使用短句。不要只写“分析风险”这类空话。
6. 必查项放在 checks 中，required=true 表示必须检查。涉及异常时必须考虑触发条件、提示、兜底、恢复路径。
7. create 提案的 after.title 是新节点正式标题；提案自己的 title 是简短动作名，如“补充失败与兜底检查”。
8. 如果要在新建分支下再建方法，先给分支提案一个 tempKey（如 branch-1），再在子提案 parentId 写 "@proposal:branch-1"。
9. update 时，after.content 里返回的数组是替换后的完整数组，不是只返回新增的一条。请基于 relevantDetails 保留原有内容。
10. 信息明显不足时先问 1-3 个最影响结构的问题，并返回空 proposals。粘贴的笔记或补充足够具体时直接给提案。
11. 不要机械复述原文。必须先提炼逻辑结构，再主动检查错误、遗漏、冲突和边界，并补齐能明显提高质量的内容。
12. 原文整理和 AI 补全必须区分：corrections 记录纠正，supplements 记录新增内容并说明原因，uncertainties 只保留真正影响写入的疑问。

当前正式树的目录（只有 status=active 的已批准内容）：
${JSON.stringify(context)}

只输出一个 JSON 对象，不要 Markdown。结构：
{
  "reply": "给用户的简短中文回复，说明你的判断或接下来要问什么",
  "ready": true,
  "analysis": {
    "understood": "用一两句说明你真正理解到的核心意思",
    "structure": ["整理后的主题、逻辑链或方法结构"],
    "corrections": [{"original":"原文中的错误或问题","correction":"应怎样纠正","reason":"原因"}],
    "supplements": [{"point":"主动补充的内容","reason":"为什么值得补","kind":"supplement"}],
    "uncertainties": ["仍需确认但不阻断本次写入的问题"]
  },
  "proposals": [
    {
      "action": "create|update|move|delete|merge",
      "title": "简短动作名",
      "rationale": "为什么这样归位、具体补什么",
      "review": {
        "understood": "针对这条方法，你理解到的核心意思",
        "corrections": ["这条方法采纳的纠错，没有则为空数组"],
        "supplements": ["这条方法采纳的补全，没有则为空数组"],
        "uncertainties": ["仍需确认的问题"]
      },
      "targetNodeId": "update/move/delete/merge 时必填，必须来自 catalog",
      "parentId": "create/move 时填 catalog 中的 id、@proposal:tempKey 或 null",
      "tempKey": "仅 create 新父节点时填写",
      "sourceNodeId": "merge 时填被合并的节点 id",
      "after": {
        "title": "create 或改名时填写正式标题",
        "content": {
          "whenToUse": "可空",
          "coreLogic": "可空",
          "steps": ["按先后顺序的步骤"],
          "pitfalls": ["易漏点"],
          "checks": [{"text": "检查项", "required": true}],
          "examples": ["具体例子"]
        }
      }
    }
  ]
}`
}

function normalizeModelProposalOutput(result) {
  return {
    reply: asString(result?.reply) || '我看过你的内容了，还没有形成可以写入的方法草案。',
    ready: Boolean(result?.ready),
    proposals: Array.isArray(result?.proposals) ? result.proposals : [],
    analysis: result?.analysis && typeof result.analysis === 'object' ? result.analysis : null,
  }
}

async function realGenerateCreation(config, store, conversation, messages) {
  const methods = store.getAllNodes()
  const latest = messages.filter((item) => item.role === 'user').at(-1)?.content || ''
  const relevant = searchApproved(methods, latest, { limit: 14, threshold: 1.5 }).map(
    (item) => item.node.id,
  )
  const response = await callModel(
    config,
    [
      { role: 'system', content: creationSystemPrompt(treeContext(methods, relevant)) },
      ...recentConversation(messages),
    ],
    { maxTokens: 24000, thinking: true },
  )
  return { ...normalizeModelProposalOutput(response.value), meta: response.meta }
}

async function realReviseProposal(config, store, conversation, proposal, feedback) {
  const methods = store.getAllNodes()
  const context = treeContext(
    methods,
    methods
      .filter((node) => node.id === proposal.targetNodeId)
      .map((node) => node.id),
  )
  const response = await callModel(
    config,
    [
      { role: 'system', content: creationSystemPrompt(context) },
      ...recentConversation(store.listMessages(conversation.id), 12),
      {
        role: 'user',
        content: `请根据我的拒绝意见修改下面的提案，并输出替代提案。不要重复输出旧提案。
被拒绝的提案：${JSON.stringify(proposal)}
我的意见：${feedback}`,
      },
    ],
    { maxTokens: 24000, thinking: true },
  )
  const normalized = normalizeModelProposalOutput(response.value)
  if (!normalized.proposals.length) {
    normalized.reply =
      normalized.reply || '要按这个意见修改，我还需要一点信息。请再补充一下你希望最终怎么表述。'
  }
  return { ...normalized, meta: response.meta }
}

function sourceBundle(nodes) {
  return nodes.map((node, index) => ({
    sourceId: node.id,
    index: index + 1,
    title: node.title,
    path: (node.path || []).map((item) => item.title).join(' / '),
    content: node.content,
    version: node.version,
  }))
}

async function realAnswerQuestion(config, store, conversation, question) {
  const methods = store.getAllNodes()
  // 提问入口宁可明确说“没记录”，也不让偶然的一两个二字片段造成误命中。
  const ranked = searchApproved(methods, question, { limit: 7, threshold: 6 })
  const nodes = ranked.map((item) => item.node)
  if (!nodes.length) return null
  const previousQuestion =
    store
      .listMessages(conversation.id)
      .filter((item) => item.role === 'user' && item.content !== question)
      .at(-1)?.content || ''
  const response = await callModel(
    config,
    [
      {
        role: 'system',
        content: `你是用户的个人方法论库检索助手。只能根据提供的“已批准来源”回答，不得用来源之外的知识补充成用户的方法。

要求：
- 用自然、好读的中文先给直接答案，再按原方法中的先后顺序说明核心步骤。
- 只能引用给出的 sourceId，并在句末标 [1]、[2]。
- 如果来源确实无法回答这个问题，found=false，用于下面的 answer 明确说库里还没有记录，不要猜。
- mustChecks 只列出来源中 required=true 且与问题相关的检查项，原文照录，并附 sourceId。
- 不修改或假装修改方法论库。

可用来源：
${JSON.stringify(sourceBundle(nodes))}

输出 JSON：
{"found":true,"answer":"中文回答","usedSourceIds":["来源 id"],"mustChecks":[{"sourceId":"来源 id","text":"检查项原文"}]}`,
      },
      ...(previousQuestion
        ? [{ role: 'user', content: `上一轮问题：${previousQuestion}\n本轮问题：${question}` }]
        : [{ role: 'user', content: question }]),
    ],
    { maxTokens: 12000, thinking: true },
  )
  const modelResponse = response.value
  const validIds = new Set(nodes.map((node) => node.id))
  const usedIds = Array.isArray(modelResponse.usedSourceIds)
    ? modelResponse.usedSourceIds.filter((id) => validIds.has(id))
    : []
  const found = modelResponse.found !== false && usedIds.length > 0
  if (!found) {
    return {
      found: false,
      answer: asString(modelResponse.answer),
      usedIds: [],
      nodes: [],
      meta: response.meta,
    }
  }
  return {
    found: true,
    answer: asString(modelResponse.answer),
    usedIds,
    nodes: nodes.filter((node) => usedIds.includes(node.id)),
    meta: response.meta,
  }
}

function requiredChecksForNodes(nodes) {
  return nodes.flatMap((node) =>
    (node.content.checks || [])
      .filter((item) => item.required)
      .map((item) => ({ sourceId: node.id, text: item.text })),
  )
}

async function realCheckDraft(config, store, draft) {
  const methods = store.getAllNodes()
  const ranked = searchApproved(methods, draft, { limit: 5, threshold: 2.6 })
  const nodes = ranked.map((item) => item.node)
  if (!nodes.length) return null
  const response = await callModel(
    config,
    [
      {
        role: 'system',
        content: `你是用户的个人方法论审阅助手。请拿一份工作中的草稿，逐项对照用户已批准的方法与必查项。

规则：
- 只根据给出的方法来源判断。每一条覆盖、缺口和不足都必须绑定 sourceId 和来源中的具体检查项。
- covered：草稿已经明确做到的内容，evidence 必须引用或概括草稿中的依据。
- missing：方法要求但草稿具体缺少的处理，reason 说明缺什么，suggestion 给出应补到草稿的位置或写法。
- unclear：草稿提到了相关方向但信息不足，无法判断是否真正覆盖；写明还缺哪个信息。
- 不要因为草稿没写就断言产品一定没做，要区分“草稿未说明”和明确错误。
- 如确有来源没有覆盖、但值得提醒的通用建议，只能放进 extraSuggestions，并说明“方法库补充建议”。
- 找不到相关来源时返回 found=false 和空数组，不得凭通用模板假装来自用户方法。

已批准的方法来源：
${JSON.stringify(sourceBundle(nodes))}

草稿：
${draft}

输出 JSON：
{
  "found": true,
  "answer": "一两句总体判断",
  "usedSourceIds": ["来源 id"],
  "covered": [{"sourceId":"","check":"对应的方法要求","evidence":"草稿依据"}],
  "missing": [{"sourceId":"","check":"对应的方法要求","reason":"具体缺什么","suggestion":"建议怎么写"}],
  "unclear": [{"sourceId":"","check":"对应的方法要求","reason":"为什么信息不足","question":"还需确认什么"}],
  "extraSuggestions": ["明确标为方法库之外的补充建议"]
}`,
      },
      { role: 'user', content: draft },
    ],
    { maxTokens: 18000, thinking: true },
  )
  const modelResponse = response.value
  const validIds = new Set(nodes.map((node) => node.id))
  const validUsed = Array.isArray(modelResponse.usedSourceIds)
    ? modelResponse.usedSourceIds.filter((id) => validIds.has(id))
    : []
  const filterItems = (items) =>
    (Array.isArray(items) ? items : [])
      .filter((item) => item && validIds.has(item.sourceId) && asString(item.check))
      .map((item) => ({
        sourceId: item.sourceId,
        check: asString(item.check),
        evidence: asString(item.evidence),
        reason: asString(item.reason),
        suggestion: asString(item.suggestion),
        question: asString(item.question),
      }))
  return {
    found: modelResponse.found !== false && validUsed.length > 0,
    answer: asString(modelResponse.answer),
    usedIds: validUsed,
    nodes: nodes.filter((node) => validUsed.includes(node.id)),
    covered: filterItems(modelResponse.covered),
    missing: filterItems(modelResponse.missing),
    unclear: filterItems(modelResponse.unclear),
    extraSuggestions: Array.isArray(modelResponse.extraSuggestions)
      ? modelResponse.extraSuggestions.map(asString).filter(Boolean)
      : [],
    meta: response.meta,
  }
}

function demoStepsFromText(text) {
  const markerSteps = []
  const markerPattern = /(?:先|首先|再|然后|接着|随后|最后)([^，,。；;\n]{4,80})/gu
  for (const match of text.matchAll(markerPattern)) {
    const step = match[1]
      .replace(/^(要|需要|去|我会|我通常|一般会)/u, '')
      .replace(/[。；;]$/u, '')
      .trim()
    if (step.length >= 4 && !markerSteps.includes(step)) markerSteps.push(step)
  }
  if (markerSteps.length >= 2) return markerSteps.slice(0, 10)
  const lineSteps = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s\-*•\d.、)）]+/u, '').trim())
    .filter(
      (line) =>
        line.length >= 4 &&
        line.length < 160 &&
        !/^(写\s*prd|失败和兜底|上线复盘|超时重试提醒)/iu.test(line) &&
        !/[：:]$/u.test(line),
    )
  return lineSteps.slice(0, 10)
}

function demoChecksFromText(text) {
  const checks = []
  const add = (value) => {
    const clean = value.trim().replace(/[。；;]$/u, '')
    if (clean.length >= 4 && !checks.some((item) => item.text === clean)) {
      checks.push({
        id: `item_demo_${Date.now()}_${checks.length}`,
        text: clean,
        required: true,
      })
    }
  }
  if (/跳转失败/u.test(text)) add('跳转失败时必须提示用户，并明确是否可以重试或如何恢复')
  if (/支付超时|接口超时|超时/u.test(text)) {
    add('接口或支付超时后，必须告知用户当前状态，并提供重试或恢复路径')
  }
  if (/失败.*兜底|兜底.*失败/u.test(text) && !checks.length) {
    add('失败时要说明触发条件、给用户什么提示、怎样重试或恢复')
  }
  for (const line of text.split(/[。；;\n]/u)) {
    const clean = line.trim()
    if (clean.length >= 6 && /必查|必须检查/u.test(clean) && !/完成后会检查/u.test(clean)) {
      add(clean.replace(/^.*?必查(?:项)?[：:，,]?/u, ''))
    }
  }
  return checks
}

function demoProposalFromText(title, text, methods, hint = '') {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s\-*•\d.、)）]+/u, '').trim())
    .filter(Boolean)
  const steps = demoStepsFromText(text)
  const checks = demoChecksFromText(text)
  const relevant = searchApproved(methods, text, { limit: 1, threshold: 2 })
  const direct = relevant[0]?.node
  const explicitlySupplements = /补充|补进|补到|追加|异常兜底/u.test(
    `${hint} ${text.slice(0, 80)}`,
  )
  if (direct && explicitlySupplements) {
    const newChecks = [...(direct.content.checks || [])]
    const sourceLines = lines.filter((line) => /重试|恢复|兜底|必查|检查|失败/u.test(line))
    for (const line of sourceLines.length ? sourceLines : [text.slice(0, 160)]) {
      if (!newChecks.some((item) => item.text === line)) {
        newChecks.push({ id: `item_${Date.now()}_${newChecks.length}`, text: line, required: true })
      }
    }
    return {
      action: 'update',
      title: `补充「${direct.title}」的失败与兜底检查`,
      rationale: `这段内容直接回答的是「${direct.title}」中怎样处理异常，放进已有方法的必查项，比另起一份重复方法更容易在完成任务时看到。`,
      targetNodeId: direct.id,
      after: {
        title: direct.title,
        content: { checks: newChecks },
      },
    }
  }
  return {
    action: 'create',
    title: `新建「${title}」`,
    rationale: '当前正式树里还没有能够直接承接这套先后顺序的方法，建议先作为一个独立方法，后续有明确上位分类后再移动。',
    parentId: null,
    after: {
      title,
      content: {
        whenToUse: hint || '在做同类产品方案时使用。',
        coreLogic: '先想清楚完整路径，再沿路径逐步检查正常与异常情况。',
        steps,
        checks: checks.length
          ? checks
          : lines
              .filter((line) => /提示|重试|恢复|兜底|失败|验证/u.test(line))
              .map((line) => ({ text: line, required: true })),
      },
    },
  }
}

export function demoCreationResult(store, conversation, messages) {
  const userMessages = messages.filter((item) => item.role === 'user')
  const latest = userMessages.at(-1)?.content || ''
  const combined = userMessages.map((item) => item.content).join('\n')
  const moveMatch = latest.match(
    /(?:把|将)\s*[「“"]?(.+?)[」”"]?\s*(?:移动|移|放)(?:到|至|进)\s*[「“"]?(.+?)[」”"]?(?:下面|之下|下|中|里)?[。.!！?？]?$/u,
  )
  const methods = store.getAllNodes()
  if (moveMatch) {
    const cleanName = (value) => value.replace(/(?:这个|这条|已有的)?(?:子)?方法$/u, '').trim()
    const sourceTitle = cleanName(moveMatch[1])
    const destinationTitle = cleanName(moveMatch[2])
    const source = methods.find(
      (node) =>
        node.title === sourceTitle ||
        node.title.includes(sourceTitle) ||
        sourceTitle.includes(node.title),
    )
    const destination = methods.find(
      (node) =>
        node.title === destinationTitle ||
        node.title.includes(destinationTitle) ||
        destinationTitle.includes(node.title),
    )
    if (source && destination) {
      return {
        reply: `我查到「${source.title}」现在在「${source.path.map((item) => item.title).join(' / ')}」。可以把它单独移动到「${destination.title}」下面，正文和必查项都保持原样。请在右侧确认原路径和目标路径后再批准。`,
        ready: true,
        proposals: [
          {
            action: 'move',
            title: `移动「${source.title}」到「${destination.title}」下`,
            rationale: `“${source.title}”补充的是「${destination.title}」这个体系里的问题，移动到该位置后路径更准确，原方法内容无需重写。`,
            targetNodeId: source.id,
            parentId: destination.id,
          },
        ],
      }
    }
    return {
      reply: `我没有同时找到“${sourceTitle}”和“${destinationTitle}”这两条正式方法。请检查名称，或者先创建缺少的那一条。`,
      ready: false,
      proposals: [],
    }
  }
  const structured =
    latest.length > 90 || /(^|\n)\s*[一二三四五六七八九十\d]+[.、)]/u.test(latest)
  if (userMessages.length === 1 && !structured) {
    return {
      reply:
        '可以，我们先把你认可的思考顺序问清楚。请补充三点：\n1. 做这件事时，你通常会先想什么、再做什么？\n2. 哪一步最容易漏，漏了会带来什么结果？\n3. 完成后你会用哪些必查项确认没有遗漏？\n\n你按直觉回答即可，不需要整理格式。',
      ready: false,
      proposals: [],
    }
  }
  if (/上线|复盘|验证效果/u.test(latest) && /PRD|需求|超时|重试/u.test(latest)) {
    const prdLines = latest
      .split(/\r?\n/)
      .filter((line) => /PRD|需求|步骤|背景|目标|正常流程/u.test(line))
    const retryLines = latest
      .split(/\r?\n/)
      .filter((line) => /超时|重试|恢复|失败/u.test(line))
    const launchLines = latest
      .split(/\r?\n/)
      .filter((line) => /上线|复盘|验证|指标|灰度/u.test(line))
    const existingPrd = methods.find((node) => /PRD|产品需求文档/iu.test(node.title))
    const retryCheck =
      retryLines.join('；').replace(/^.*?[:：]/u, '') ||
      '接口或跳转超时后，必须提示用户、明确能否重试，并提供返回或恢复路径'
    const prdProposal = existingPrd
      ? {
          action: 'update',
          title: `补充「${existingPrd.title}」的超时、重试与恢复检查`,
          rationale:
            '这段提醒直接回答的是 PRD 完成前如何检查异常与兜底，适合补进已有方法的必查项，不必重复新建一份方法。',
          targetNodeId: existingPrd.id,
          after: {
            title: existingPrd.title,
            content: {
              steps: [
                ...existingPrd.content.steps,
                ...demoStepsFromText(prdLines.join('\n'))
                  .filter(
                    (step) =>
                      !existingPrd.content.steps.some((item) => item.text.includes(step)),
                  )
                  .map((text, index) => ({
                    id: `item_demo_prd_${Date.now()}_${index}`,
                    text,
                  })),
              ],
              checks: [
                ...existingPrd.content.checks,
                ...(existingPrd.content.checks.some((item) =>
                  item.text.includes(retryCheck),
                )
                  ? []
                  : [
                      {
                        id: `item_demo_retry_${Date.now()}`,
                        text: retryCheck,
                        required: true,
                      },
                    ]),
              ],
            },
          },
        }
      : demoProposalFromText('PRD 写作', prdLines.join('\n') || latest, methods)
    const launchProposal = demoProposalFromText(
      '上线复盘',
      launchLines.join('\n') || '上线后先看核心指标，再收集问题并定位原因，最后沉淀改进项。',
      methods,
      '版本上线后使用',
    )
    return {
      reply: '我按“在补充什么问题”和“新回答了什么问题”来拆：超时重试是在补充 PRD 的必查项；上线后看指标、复盘并沉淀改进，则是一套独立方法。两条可以分别审批。',
      ready: true,
      proposals: [prdProposal, launchProposal].filter(Boolean),
    }
  }
  const namedMatch = combined.match(/(?:叫|名为|称作)\s*[「“"]?([^」”"，。\n]{2,20})/u)
  const titleMatch = combined.match(/(?:整理|创建|形成|做一份|写一份)?[「“"]?([^，。\n「」“”"]{2,18}?)(?:的)?(?:方法|流程|步骤)/u)
  const rawTitle = titleMatch?.[1]?.replace(/^(写|做|整理)(?=PRD|产品|竞品|市场)/iu, '').trim()
  const title = /PRD|产品需求文档|需求文档/iu.test(combined)
    ? 'PRD 写作'
    : namedMatch?.[1]?.trim() || rawTitle || slugTitle(latest.split(/[。！？\n]/u)[0], '新方法')
  return {
    reply: `我把你两轮里提到的顺序整理成了「${title}」草案，并把失败提示、重试和恢复放进了必查项。请先看右侧的来源判断和原文，再决定要不要修改或提交。`,
    ready: true,
    proposals: [
      demoProposalFromText(title, combined, methods, '写需求方案时使用'),
    ],
  }
}

export function demoRevisionResult(store, proposal, feedback) {
  const after = structuredClone(proposal.after)
  const cleanFeedback = asString(feedback)
  if (/标题|题目|名称/u.test(cleanFeedback)) {
    const match = cleanFeedback.match(/改成[「“"]?([^」”"，。]+)/u)
    if (match && after.title) after.title = match[1].trim()
  }
  const quoted = [...cleanFeedback.matchAll(/[「“"]([^」”"]{2,})[」”"]/gu)].map(
    (match) => match[1].trim(),
  )
  if (quoted.length && after.content) {
    if (/检查|必查|重试|失败|兜底/u.test(cleanFeedback)) {
      const checks = [...(after.content.checks || [])]
      const text = quoted.at(-1)
      if (!checks.some((item) => item.text === text)) {
        checks.push({ id: `item_demo_${Date.now()}`, text, required: true })
      }
      after.content.checks = checks
    } else if (/步骤|顺序|先后/u.test(cleanFeedback)) {
      after.content.steps = [...(after.content.steps || []), { id: `item_demo_${Date.now()}`, text: quoted.at(-1) }]
    }
  } else if (/更具体|具体一点|展开/u.test(cleanFeedback) && after.content?.steps?.length) {
    after.content.steps = after.content.steps.map((item, index) => ({
      ...item,
      text: /[。；]$/u.test(item.text) ? item.text : `${item.text}，说明判断依据并写下下一步动作`,
    }))
  }
  const actionTitle = proposal.title.includes('修改') ? proposal.title : `${proposal.title}（已修改）`
  return {
    reply: `我按你的意见改了一版「${actionTitle}」。这次仍然只是待审批草案，确认后才会进入正式树。`,
    ready: true,
    proposals: [
      {
        action: proposal.action,
        title: actionTitle,
        rationale: `${proposal.rationale} 这次根据你的意见调整：${cleanFeedback}`,
        targetNodeId: proposal.targetNodeId,
        parentId: after.parent_id,
        tempKey: proposal.tempKey,
        sourceNodeId: after.source_node_id,
        after,
      },
    ],
  }
}

function demoAnswer(question, ranked) {
  if (!ranked.length) {
    return {
      found: false,
      answer: `我查了当前已批准的最新版方法论，还没有找到与「${slugTitle(question)}」相关的记录。你可以把这次想到的内容交给 AI 整理，批准后我才会在以后的回答里使用它。`,
      usedIds: [],
      nodes: [],
    }
  }
  const top = ranked[0].node
  const lines = [`你的方法库里最直接对应的是《${top.title}》。`]
  const steps = top.content.steps || []
  if (steps.length) {
    lines.push('可以按你认可的顺序这样走：')
    steps.forEach((step, index) => lines.push(`${index + 1}. ${step.text}`))
  } else if (top.content.coreLogic) {
    lines.push(top.content.coreLogic)
  }
  const required = (top.content.checks || []).filter((item) => item.required)
  if (required.length) {
    lines.push('完成前，重点核对：')
    required.forEach((item) => lines.push(`- ${item.text}`))
  }
  return {
    found: true,
    answer: `${lines.join('\n')}\n\n以上只来自你已批准的方法，没有混入外部答案。[1]`,
    usedIds: [top.id],
    nodes: [top],
  }
}

function checkTerms(text) {
  const terms = []
  const known = [
    '跳转',
    '失败',
    '异常',
    '提示',
    '重试',
    '恢复',
    '返回',
    '兜底',
    '降级',
    '超时',
    '权限',
    '登录',
    '支付',
    '记录',
    '校验',
    '验证',
    '验收',
    '数据',
  ]
  for (const term of known) if (text.includes(term)) terms.push(term)
  return terms
}

function demoCheck(draft, ranked) {
  if (!ranked.length) {
    return {
      found: false,
      answer: '我没有从你已批准的方法里找到可以用来检查这份草稿的内容，所以不会用通用模板假装这是你的方法。',
      usedIds: [],
      nodes: [],
      covered: [],
      missing: [],
      unclear: [],
      extraSuggestions: [],
    }
  }
  const nodes = ranked.map((item) => item.node)
  const covered = []
  const missing = []
  const unclear = []
  for (const node of nodes) {
    for (const check of (node.content.checks || []).filter((item) => item.required)) {
      const terms = checkTerms(check.text)
      const present = terms.filter((term) => draft.includes(term))
      const absent = terms.filter((term) => !draft.includes(term))
      if (terms.length && present.length === terms.length) {
        covered.push({
          sourceId: node.id,
          check: check.text,
          evidence: `草稿已出现：${present.join('、')}`,
        })
      } else if (present.length > 0 && absent.length > 0) {
        missing.push({
          sourceId: node.id,
          check: check.text,
          reason: `草稿提到了“${present.join('、')}”，但没有说明“${absent.join('、')}”如何处理。`,
          suggestion: `把“${absent.join('、')}”补到对应异常分支：写清触发条件、用户看到的提示、可选的恢复动作。`,
        })
      } else if (terms.length) {
        missing.push({
          sourceId: node.id,
          check: check.text,
          reason: `草稿没有写到这条必查项要求的${terms.join('、')}处理。`,
          suggestion: '补一段异常分支，而不是只停留在正常流程。',
        })
      } else {
        const fragments = check.text
          .replace(/[，。；、：,.!?！？\s]/gu, ' ')
          .split(' ')
          .filter((part) => part.length >= 4)
          .slice(0, 3)
        const hit = fragments.filter((part) => draft.includes(part))
        if (hit.length === fragments.length && fragments.length) {
          covered.push({ sourceId: node.id, check: check.text, evidence: '草稿已有对应描述。' })
        } else {
          unclear.push({
            sourceId: node.id,
            check: check.text,
            reason: '草稿没有给出足够明确的描述，无法判断是否覆盖。',
            question: '请确认这里的具体判断标准、触发条件和结果是什么。',
          })
        }
      }
    }
  }
  const missingCount = missing.length
  return {
    found: true,
    answer: missingCount
      ? `对照你的方法，这份草稿覆盖了 ${covered.length} 项，具体缺少 ${missing.length} 项处理，另有 ${unclear.length} 项信息不足。最需要补的是异常路径，而不只是正常流程。`
      : `对照你的方法，当前必查项没有发现明确缺口；仍有 ${unclear.length} 项信息不足，建议补充细节后再定稿。`,
    usedIds: nodes.map((node) => node.id),
    nodes,
    covered,
    missing,
    unclear,
    extraSuggestions: [],
  }
}

export function createAiService({ store, env = process.env }) {
  const config = aiConfig(env)

  return {
    config: {
      mode: config.mode,
      configured: config.configured,
      label: config.label,
      model: config.model,
      baseUrl: config.baseUrl,
    },

    async recognizePdf(buffer, filename) {
      return recognizePdf(config, buffer, filename)
    },

    async generateCreation(conversation, messages) {
      const result =
        config.mode === 'deepseek'
          ? await realGenerateCreation(config, store, conversation, messages)
          : config.mode === 'demo'
            ? {
                ...demoCreationResult(store, conversation, messages),
                meta: { provider: 'demo', model: '演示规则（非模型）', latencyMs: 0, thinking: false },
              }
            : (() => {
                throw new Error('请先在设置中配置 DeepSeek API 密钥；演示规则只能在明确选择演示模式时使用')
              })()
      const prepared = prepareProposalBatch(store, result.proposals)
      const proposals = prepared.length
        ? store.createProposalBatch(conversation.id, prepared)
        : []
      const assistant = store.addMessage(conversation.id, {
        role: 'assistant',
        content: result.reply,
        metadata: {
          kind: 'creation',
          proposalIds: proposals.map((item) => item.id),
          analysis: result.analysis || null,
          ...(result.meta || {}),
        },
      })
      return { assistant, proposals }
    },

    async reviseRejected(conversation, proposal, feedback) {
      const result =
        config.mode === 'deepseek'
          ? await realReviseProposal(config, store, conversation, proposal, feedback)
          : config.mode === 'demo'
            ? {
              ...demoRevisionResult(store, proposal, feedback),
              meta: { provider: 'demo', model: '演示规则（非模型）', latencyMs: 0, thinking: false },
              }
            : (() => {
                throw new Error('请先配置 DeepSeek API 密钥')
              })()
      const prepared = prepareProposalBatch(store, result.proposals)
      const proposals = prepared.length
        ? store.createProposalBatch(conversation.id, prepared, {
            replacesProposalId: proposal.id,
          })
        : []
      const assistant = store.addMessage(conversation.id, {
        role: 'assistant',
        content: result.reply,
        metadata: {
          kind: 'creation',
          revisionOf: proposal.id,
          proposalIds: proposals.map((item) => item.id),
          analysis: result.analysis || null,
          ...(result.meta || {}),
        },
      })
      return { assistant, proposals }
    },

    async answerQuestion(conversation, question) {
      let result
      if (config.mode === 'deepseek') {
        result = await realAnswerQuestion(config, store, conversation, question)
        if (!result) {
          result = {
            found: false,
            answer:
              '我查了当前已批准的最新版方法论，还没有找到能够回答这个问题的记录。你可以把这次想到的方法交给 AI 整理，也可以换一个更具体的问法。',
            usedIds: [],
            nodes: [],
            meta: { provider: 'deepseek', model: config.model, latencyMs: 0, thinking: true },
          }
        }
      } else if (config.mode === 'demo') {
        const methods = store.getAllNodes()
        const ranked = searchApproved(methods, question, { limit: 4, threshold: 6 })
        result = demoAnswer(question, ranked)
        result.meta = { provider: 'demo', model: '演示规则（非模型）', latencyMs: 0, thinking: false }
      } else {
        throw new Error('请先配置 DeepSeek API 密钥')
      }
      const sources = result.nodes.map((node, index) =>
        sourceReference(node, index < result.usedIds.length ? 1 : null),
      )
      const mustChecks = requiredChecksForNodes(result.nodes)
      const assistant = store.addMessage(conversation.id, {
        role: 'assistant',
        content: result.answer,
        metadata: {
          kind: 'lookup',
          found: result.found,
          sources,
          mustChecks,
          usedSourceIds: result.usedIds,
          modelMode: config.mode,
          ...(result.meta || {}),
        },
      })
      return { assistant, sources, mustChecks, found: result.found }
    },

    async checkDraft(conversation, draft) {
      let result
      if (config.mode === 'deepseek') {
        result = await realCheckDraft(config, store, draft)
        if (!result) {
          result = {
            found: false,
            answer:
              '我没有从已批准的方法里找到能用来检查这份草稿的内容，因此不会用外部通用模板冒充你的方法。可以先补充并批准对应的检查方法。',
            usedIds: [],
            nodes: [],
            covered: [],
            missing: [],
            unclear: [],
            extraSuggestions: [],
          }
        }
      } else if (config.mode === 'demo') {
        const methods = store.getAllNodes()
        const ranked = searchApproved(methods, draft, { limit: 4, threshold: 2.4 })
        result = demoCheck(draft, ranked)
        result.meta = { provider: 'demo', model: '演示规则（非模型）', latencyMs: 0, thinking: false }
      } else {
        throw new Error('请先配置 DeepSeek API 密钥')
      }
      const sources = result.nodes.map((node) => sourceReference(node, 1))
      const assistant = store.addMessage(conversation.id, {
        role: 'assistant',
        content: result.answer,
        metadata: {
          kind: 'check',
          found: result.found,
          sources,
          usedSourceIds: result.usedIds,
          covered: result.covered,
          missing: result.missing,
          unclear: result.unclear,
          extraSuggestions: result.extraSuggestions,
          modelMode: config.mode,
          ...(result.meta || {}),
        },
      })
      return {
        assistant,
        sources,
        found: result.found,
        covered: result.covered,
        missing: result.missing,
        unclear: result.unclear,
      }
    },
  }
}
