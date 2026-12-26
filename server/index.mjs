import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFile } from 'node:fs/promises'
import express from 'express'
import { Store } from './db.mjs'
import { createAiService } from './ai.mjs'
import {
  proposalAfterFromClient,
} from './proposals.mjs'
import {
  asString,
  normalizeContent,
  parseIdList,
  slugTitle,
  uid,
} from './utils.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const dataDir = path.resolve(process.env.METHODS_DATA_DIR || path.join(projectRoot, 'data'))
const port = Number(process.env.PORT || 4310)

const store = new Store(dataDir)
const ai = createAiService({ store })
const app = express()

app.disable('x-powered-by')
app.use(express.json({ limit: '2mb' }))

function apiError(res, error, status = 400) {
  const message = error instanceof Error ? error.message : String(error)
  res.status(status).json({ error: message })
}

function proposalWithContext(proposal) {
  if (!proposal) return null
  const deps = proposal.dependsOn
    .map((id) => store.getProposal(id))
    .filter(Boolean)
    .map((item) => ({
      id: item.id,
      title: item.title,
      status: item.status,
      resultNodeId: item.resultNodeId,
      afterTitle: item.after?.title,
    }))
  const target = proposal.targetNodeId ? store.getNode(proposal.targetNodeId) : null
  const destinationId = proposal.after?.parent_id
  const destination =
    destinationId && !String(destinationId).startsWith('@proposal:')
      ? store.getNode(destinationId)
      : null
  return {
    ...proposal,
    targetPath: target?.path || proposal.before?.path || [],
    destinationPath: destination?.path || [],
    dependencies: deps,
  }
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    app: '个人方法论库',
    runtime: 'server',
    ai: ai.config,
    dataDir,
    stats: store.stats(),
    serverTime: new Date().toISOString(),
  })
})

app.get('/api/methods', (_req, res) => {
  res.json({ methods: store.getAllNodes() })
})

app.post(
  '/api/files/import',
  express.raw({ type: 'application/pdf', limit: '105mb' }),
  async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return apiError(res, '请选择有效的 PDF 文件')
      }
      if (req.body.length > 105 * 1024 * 1024) {
        return apiError(res, 'PDF 超过 100MB 限制', 413)
      }
      const filename = decodeURIComponent(
        String(req.headers['x-file-name'] || 'document.pdf'),
      ).slice(0, 240)
      const recognized = await ai.recognizePdf(req.body, filename)
      const id = uid('file_')
      const filePath = path.join(store.filesDir, `${id}.pdf`)
      await writeFile(filePath, req.body)
      const attachment = store.createAttachment({
        id,
        name: filename,
        size: req.body.length,
        mime: 'application/pdf',
        filePath,
        pageCount: recognized.pageCount,
        ocrText: recognized.ocrText,
        pages: recognized.pages,
      })
      res.status(201).json({
        attachment: {
          id: attachment.id,
          name: attachment.name,
          size: attachment.size,
          mime: attachment.mime,
          pageCount: attachment.pageCount,
          importedAt: attachment.importedAt,
          downloadUrl: `/api/files/${attachment.id}`,
          latencyMs: recognized.latencyMs,
        },
      })
    } catch (error) {
      apiError(res, error, 502)
    }
  },
)

app.get('/api/files/:id', (req, res) => {
  const attachment = store.getAttachment(req.params.id)
  if (!attachment) return apiError(res, '没有找到这个 PDF', 404)
  res.download(attachment.filePath, attachment.name)
})

app.get('/api/methods/:id', (req, res) => {
  const method = store.getNode(req.params.id)
  if (!method) return apiError(res, '没有找到这条方法', 404)
  const children = store
    .getAllNodes()
    .filter((node) => node.parentId === method.id)
    .sort((a, b) => a.position - b.position)
  res.json({ method, children, versions: store.getNodeVersions(method.id) })
})

app.get('/api/conversations', (req, res) => {
  const mode = asString(req.query.mode) || null
  res.json({ conversations: store.listConversations(mode) })
})

app.post('/api/conversations', (req, res) => {
  const mode = ['create', 'ask', 'check'].includes(req.body?.mode) ? req.body.mode : 'create'
  const title =
    asString(req.body?.title) || (mode === 'create' ? '新建方法' : mode === 'check' ? '检查一份草稿' : '提问')
  res.status(201).json({ conversation: store.createConversation(mode, title) })
})

app.get('/api/conversations/:id', (req, res) => {
  const conversation = store.getConversation(req.params.id)
  if (!conversation) return apiError(res, '对话不存在', 404)
  const proposals = store
    .listProposals({ conversationId: conversation.id })
    .map(proposalWithContext)
  res.json({ conversation, messages: store.listMessages(conversation.id), proposals })
})

app.post('/api/conversations/:id/messages', async (req, res) => {
  const conversation = store.getConversation(req.params.id)
  if (!conversation) return apiError(res, '对话不存在', 404)
  const content = asString(req.body?.content)
  const attachmentIds = parseIdList(req.body?.attachmentIds)
  const attachments = attachmentIds.map((id) => store.getAttachment(id)).filter(Boolean)
  if (!content && attachments.length === 0) {
    return apiError(res, '请先写下你想说的话、导入 PDF，或要检查的内容')
  }
  if (content.length > 50000) return apiError(res, '一次输入的内容太长了，请控制在 5 万字以内')

  const displayContent =
    content || `请整理这些 PDF：${attachments.map((item) => item.name).join('、')}`
  const modelContent = [
    content,
    ...attachments.map(
      (item) =>
        `\n\n[PDF 附件：${item.name}，共 ${item.pageCount} 页]\n${item.ocrText}`,
    ),
  ]
    .filter(Boolean)
    .join('\n')
  const userMessage = store.addMessage(conversation.id, {
    role: 'user',
    content: displayContent,
    metadata: {
      kind: conversation.mode,
      attachments: attachments.map((item) => ({
        id: item.id,
        name: item.name,
        size: item.size,
        mime: item.mime,
        pageCount: item.pageCount,
        importedAt: item.importedAt,
        downloadUrl: `/api/files/${item.id}`,
      })),
      modelContent,
    },
  })
  if (conversation.title === '新建方法' || conversation.title === '提问' || conversation.title === '新建对话') {
    store.updateConversation(conversation.id, { title: slugTitle(displayContent) })
  }

  try {
    if (conversation.mode === 'create') {
      store.addEvent({
        type: 'creation_user_message',
        category: 'creation',
        summary: `提出整理需求：${slugTitle(displayContent, '一段想法')}`,
        detail: { question: displayContent, attachmentIds, conversationId: conversation.id },
        conversationId: conversation.id,
      })
      const result = await ai.generateCreation(conversation, store.listMessages(conversation.id))
      store.addEvent({
        type: 'creation_ai_reply',
        category: 'creation',
        summary:
          result.proposals.length > 0
            ? `AI 生成 ${result.proposals.length} 条待审批提案`
            : 'AI 追问了补充信息',
        detail: {
          question: displayContent,
          reply: result.assistant.content,
          proposals: result.proposals.map(proposalWithContext),
        },
        conversationId: conversation.id,
      })
      return res.json({
        userMessage,
        assistant: result.assistant,
        proposals: result.proposals.map(proposalWithContext),
        conversation: store.getConversation(conversation.id),
      })
    }

    if (conversation.mode === 'ask') {
      const result = await ai.answerQuestion(conversation, content)
      store.addEvent({
        type: result.found ? 'lookup_answered' : 'lookup_not_found',
        category: 'lookup',
        summary: result.found
          ? `提问「${slugTitle(content)}」命中 ${result.sources.length} 条已批准方法`
          : `提问「${slugTitle(content)}」：库中还没有记录`,
        detail: {
          question: content,
          answer: result.assistant.content,
          found: result.found,
          sources: result.sources,
          mustChecks: result.mustChecks,
          usedSourceIds: result.sources.map((source) => source.id),
          modelMode: ai.config.mode,
        },
        conversationId: conversation.id,
      })
      return res.json({
        userMessage,
        assistant: result.assistant,
        sources: result.sources,
        mustChecks: result.mustChecks,
        found: result.found,
        conversation: store.getConversation(conversation.id),
      })
    }

    const result = await ai.checkDraft(conversation, content)
    store.addEvent({
      type: 'draft_checked',
      category: 'check',
      summary: `检查草稿：发现 ${result.missing.length} 项缺口、${result.unclear.length} 项信息不足`,
      detail: {
        question: content,
        answer: result.assistant.content,
        found: result.found,
        sources: result.sources,
        covered: result.covered,
        missing: result.missing,
        unclear: result.unclear,
        extraSuggestions: result.assistant.metadata.extraSuggestions || [],
        modelMode: ai.config.mode,
      },
      conversationId: conversation.id,
    })
    return res.json({
      userMessage,
      assistant: result.assistant,
      sources: result.sources,
      found: result.found,
      covered: result.covered,
      missing: result.missing,
      unclear: result.unclear,
      conversation: store.getConversation(conversation.id),
    })
  } catch (error) {
    return apiError(res, error, 502)
  }
})

app.get('/api/proposals', (req, res) => {
  const status = asString(req.query.status) || null
  const conversationId = asString(req.query.conversationId) || null
  res.json({
    proposals: store
      .listProposals({ status, conversationId })
      .map(proposalWithContext),
  })
})

app.patch('/api/proposals/:id', (req, res) => {
  try {
    const proposal = store.getProposal(req.params.id)
    if (!proposal) return apiError(res, '提案不存在', 404)
    const body = req.body || {}
    let after
    if (proposal.action === 'create') {
      const incoming = body.after && typeof body.after === 'object' ? body.after : {}
      const nextParent =
        Object.hasOwn(incoming, 'parent_id') ? incoming.parent_id : proposal.after.parent_id
      if (
        nextParent &&
        !String(nextParent).startsWith('@proposal:') &&
        !store.getNode(nextParent)
      ) {
        throw new Error('选择的上级位置不存在')
      }
      after = {
        ...proposal.after,
        ...incoming,
        title: asString(incoming.title ?? proposal.after.title),
        parent_id: nextParent ?? null,
        content: normalizeContent(incoming.content ?? proposal.after.content),
      }
      if (!after.title) throw new Error('方法标题不能为空')
    } else {
      after = proposalAfterFromClient(store, proposal, body.after, body.parentId)
    }
    if (proposal.action !== 'delete' && proposal.action !== 'merge' && !after.title) {
      throw new Error('标题不能为空')
    }
    const result = store.updateProposal(proposal.id, {
      title: body.title,
      rationale: body.rationale,
      after,
    })
    if (result.error) return apiError(res, result.error)
    res.json({ proposal: proposalWithContext(result.proposal) })
  } catch (error) {
    apiError(res, error)
  }
})

app.post('/api/proposals/:id/approve', (req, res) => {
  try {
    // 用户点“批准并写入”时，如果表单还有修改，后端以本次提交的内容为准。
    if (req.body?.after) {
      const current = store.getProposal(req.params.id)
      if (!current) return apiError(res, '提案不存在', 404)
      const after =
        current.action === 'create'
          ? {
              ...current.after,
              ...req.body.after,
              title: asString(req.body.after.title),
              content: normalizeContent(req.body.after.content),
            }
          : proposalAfterFromClient(store, current, req.body.after, req.body.parentId)
      const updated = store.updateProposal(req.params.id, {
        title: req.body.title,
        rationale: req.body.rationale,
        after,
      })
      if (updated.error) return apiError(res, updated.error)
    }
    const proposal = store.approveProposal(req.params.id)
    const node = proposal.resultNodeId ? store.getNode(proposal.resultNodeId) : null
    res.json({ proposal: proposalWithContext(proposal), node })
  } catch (error) {
    apiError(res, error, 409)
  }
})

app.post('/api/proposals/:id/reject', async (req, res) => {
  const proposal = store.getProposal(req.params.id)
  if (!proposal) return apiError(res, '提案不存在', 404)
  const feedback = asString(req.body?.feedback)
  if (!feedback) return apiError(res, '请写下哪里需要修改，AI 会根据这段意见继续调整。')
  try {
    const conversation = store.getConversation(proposal.conversationId)
    const rejected = store.rejectProposal(proposal.id, feedback)
    const userMessage = store.addMessage(conversation.id, {
      role: 'user',
      content: `对「${proposal.title}」的修改意见：${feedback}`,
      metadata: { kind: 'rejection-feedback', proposalId: proposal.id },
    })
    const result = await ai.reviseRejected(conversation, proposal, feedback)
    store.addEvent({
      type: 'proposal_revised',
      category: 'creation',
      summary: `根据退回意见重新生成了 ${result.proposals.length} 条提案`,
      detail: {
        rejectedProposalId: proposal.id,
        feedback,
        reply: result.assistant.content,
        proposals: result.proposals.map(proposalWithContext),
      },
      conversationId: conversation.id,
      proposalId: proposal.id,
    })
    res.json({
      rejected: proposalWithContext(rejected),
      userMessage,
      assistant: result.assistant,
      proposals: result.proposals.map(proposalWithContext),
      conversation: store.getConversation(conversation.id),
    })
  } catch (error) {
    // 拒绝动作本身已记录。返回 rejected，让页面仍能刷新到真实状态。
    const rejected = store.getProposal(proposal.id)
    res.status(502).json({
      error:
        error instanceof Error
          ? `提案已退回，但 AI 这次没有成功改出新版：${error.message}。你可以稍后在对话里再说一次修改要求。`
          : '提案已退回，但 AI 暂时没有成功改出新版',
      rejected: proposalWithContext(rejected),
    })
  }
})

app.get('/api/approvals', (req, res) => {
  const decision = asString(req.query.decision) || null
  res.json({
    approvals: store.listApprovalLogs({ decision }).map((log) => ({
      ...log,
      proposal: log.snapshot?.proposal
        ? proposalWithContext({
            ...log.snapshot.proposal,
            dependsOn: parseIdList(log.snapshot.proposal.dependsOn || []),
          })
        : null,
    })),
  })
})

app.get('/api/history', (req, res) => {
  const category = asString(req.query.category) || null
  const query = asString(req.query.q)
  res.json({ events: store.listEvents({ category, query }) })
})

app.get('/api/stats', (_req, res) => {
  res.json(store.stats())
})

if (process.env.NODE_ENV === 'production') {
  const distDir = path.join(projectRoot, 'dist')
  app.use(express.static(distDir))
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) return next()
    res.sendFile(path.join(distDir, 'index.html'))
  })
}

app.use((error, _req, res, _next) => {
  console.error(error)
  apiError(res, '服务处理这次请求时出现了问题', 500)
})

const server = app.listen(port, '127.0.0.1', () => {
  console.log(`个人方法论库 API：http://127.0.0.1:${port}`)
  console.log(`模型：${ai.config.label} (${ai.config.model})`)
  console.log(`数据：${store.dbPath}`)
})

function shutdown() {
  server.close(() => {
    store.close()
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
