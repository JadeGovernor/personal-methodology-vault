import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  asString,
  clone,
  dedupeById,
  json,
  normalizeContent,
  normalizeEntryList,
  now,
  parseIdList,
  safeJsonParse,
  uid,
} from './utils.mjs'

const EMPTY_CONTENT = {
  whenToUse: '',
  coreLogic: '',
  steps: [],
  pitfalls: [],
  checks: [],
  examples: [],
}

export class Store {
  constructor(dataDir) {
    mkdirSync(dataDir, { recursive: true })
    this.dataDir = dataDir
    this.filesDir = path.join(dataDir, 'files')
    mkdirSync(this.filesDir, { recursive: true })
    this.dbPath = path.join(dataDir, 'methodology.db')
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY,
        parent_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
        position INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        content_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_nodes_parent ON nodes(parent_id, position);
      CREATE INDEX IF NOT EXISTS idx_nodes_status ON nodes(status);

      CREATE TABLE IF NOT EXISTS node_versions (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        snapshot_json TEXT NOT NULL,
        change_type TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_versions_node ON node_versions(node_id, version DESC);

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL DEFAULT 'create',
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);

      CREATE TABLE IF NOT EXISTS proposals (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        title TEXT NOT NULL,
        rationale TEXT NOT NULL DEFAULT '',
        target_node_id TEXT,
        before_json TEXT,
        after_json TEXT NOT NULL,
        review_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        temp_key TEXT,
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        result_node_id TEXT,
        replaces_proposal_id TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        decided_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_proposals_status ON proposals(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_proposals_conversation ON proposals(conversation_id, created_at);

      CREATE TABLE IF NOT EXISTS approval_logs (
        id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL,
        decision TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        category TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail_json TEXT NOT NULL DEFAULT '{}',
        conversation_id TEXT,
        proposal_id TEXT,
        node_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_events_category ON events(category, created_at DESC);

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        size INTEGER NOT NULL,
        mime TEXT NOT NULL,
        file_path TEXT NOT NULL,
        page_count INTEGER NOT NULL DEFAULT 0,
        ocr_text TEXT NOT NULL DEFAULT '',
        pages_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
    `)
    const proposalColumns = this.all("PRAGMA table_info('proposals')").map(
      (row) => row.name,
    )
    if (!proposalColumns.includes('review_json')) {
      this.db.exec(
        "ALTER TABLE proposals ADD COLUMN review_json TEXT NOT NULL DEFAULT '{}'",
      )
    }
  }

  close() {
    this.db.close()
  }

  all(sql, ...params) {
    return this.db.prepare(sql).all(...params)
  }

  get(sql, ...params) {
    return this.db.prepare(sql).get(...params)
  }

  run(sql, ...params) {
    return this.db.prepare(sql).run(...params)
  }

  transaction(callback) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = callback()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  serializeNode(row, includePath = true) {
    if (!row) return null
    const node = {
      id: row.id,
      parentId: row.parent_id,
      position: row.position,
      title: row.title,
      content: normalizeContent(safeJsonParse(row.content_json, EMPTY_CONTENT)),
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      version: row.version ?? this.getCurrentVersion(row.id),
    }
    if (includePath) node.path = this.getNodePath(row.id)
    return node
  }

  getCurrentVersion(nodeId) {
    const row = this.get(
      'SELECT COALESCE(MAX(version), 0) AS version FROM node_versions WHERE node_id = ?',
      nodeId,
    )
    return row?.version ?? 0
  }

  getNodeRow(id) {
    return this.get('SELECT * FROM nodes WHERE id = ?', id)
  }

  getNode(id, { includeTrashed = false } = {}) {
    const row = this.getNodeRow(id)
    if (!row || (!includeTrashed && row.status !== 'active')) return null
    return this.serializeNode(row)
  }

  getAllNodes({ includeTrashed = false } = {}) {
    const rows = this.db
      .prepare(
        `SELECT n.*, COALESCE(v.version, 0) AS version
         FROM nodes n
         LEFT JOIN (
           SELECT node_id, MAX(version) AS version FROM node_versions GROUP BY node_id
         ) v ON v.node_id = n.id
         ${includeTrashed ? '' : "WHERE n.status = 'active'"}
         ORDER BY n.parent_id, n.position, n.created_at`,
      )
      .all()
    return rows.map((row) => this.serializeNode(row))
  }

  getNodePath(id) {
    const pathItems = []
    const visited = new Set()
    let currentId = id
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId)
      const row = this.get('SELECT id, title, parent_id FROM nodes WHERE id = ?', currentId)
      if (!row) break
      pathItems.unshift({ id: row.id, title: row.title })
      currentId = row.parent_id
    }
    return pathItems
  }

  getNodeVersions(id) {
    return this.all(
      'SELECT * FROM node_versions WHERE node_id = ? ORDER BY version DESC',
      id,
    ).map((row) => ({
      id: row.id,
      nodeId: row.node_id,
      version: row.version,
      snapshot: safeJsonParse(row.snapshot_json, null),
      changeType: row.change_type,
      reason: row.reason,
      createdAt: row.created_at,
    }))
  }

  addVersion(node, { changeType, reason = '' }) {
    const version = this.getCurrentVersion(node.id) + 1
    this.run(
      `INSERT INTO node_versions (id, node_id, version, snapshot_json, change_type, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      uid('ver_'),
      node.id,
      version,
      json(node),
      changeType,
      reason,
      now(),
    )
    return version
  }

  createConversation(mode = 'create', title = '新对话') {
    const id = uid('conv_')
    const timestamp = now()
    this.run(
      'INSERT INTO conversations (id, mode, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      id,
      mode,
      title,
      timestamp,
      timestamp,
    )
    return this.getConversation(id)
  }

  getConversation(id) {
    const row = this.get('SELECT * FROM conversations WHERE id = ?', id)
    if (!row) return null
    return {
      id: row.id,
      mode: row.mode,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  listConversations(mode = null, limit = 80) {
    const rows = mode
      ? this.all(
          'SELECT * FROM conversations WHERE mode = ? ORDER BY updated_at DESC LIMIT ?',
          mode,
          limit,
        )
      : this.all('SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?', limit)
    return rows.map((row) => ({
      id: row.id,
      mode: row.mode,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  updateConversation(id, patch) {
    const current = this.getConversation(id)
    if (!current) return null
    this.run(
      'UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?',
      patch.title ?? current.title,
      now(),
      id,
    )
    return this.getConversation(id)
  }

  addMessage(conversationId, { role, content, metadata = {} }) {
    const id = uid('msg_')
    const timestamp = now()
    this.run(
      `INSERT INTO messages (id, conversation_id, role, content, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      conversationId,
      role,
      content,
      json(metadata),
      timestamp,
    )
    this.run('UPDATE conversations SET updated_at = ? WHERE id = ?', timestamp, conversationId)
    return this.getMessage(id)
  }

  getMessage(id) {
    const row = this.get('SELECT * FROM messages WHERE id = ?', id)
    if (!row) return null
    return {
      id: row.id,
      conversationId: row.conversation_id,
      role: row.role,
      content: row.content,
      metadata: safeJsonParse(row.metadata_json, {}),
      createdAt: row.created_at,
    }
  }

  listMessages(conversationId, limit = 100) {
    const rows = this.all(
      `SELECT * FROM (
         SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?
       ) ORDER BY created_at ASC`,
      conversationId,
      limit,
    )
    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      role: row.role,
      content: row.content,
      metadata: safeJsonParse(row.metadata_json, {}),
      createdAt: row.created_at,
    }))
  }

  serializeProposal(row) {
    if (!row) return null
    const proposal = {
      id: row.id,
      conversationId: row.conversation_id,
      action: row.action,
      title: row.title,
      rationale: row.rationale,
      targetNodeId: row.target_node_id,
      before: safeJsonParse(row.before_json, null),
      after: safeJsonParse(row.after_json, null),
      status: row.status,
      tempKey: row.temp_key,
      dependsOn: parseIdList(row.depends_on_json),
      resultNodeId: row.result_node_id,
      replacesProposalId: row.replaces_proposal_id,
      review: safeJsonParse(row.review_json, null),
      revision: row.revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      decidedAt: row.decided_at,
    }
    return proposal
  }

  getProposal(id) {
    return this.serializeProposal(this.get('SELECT * FROM proposals WHERE id = ?', id))
  }

  insertProposal(conversationId, proposal, { replacesProposalId = null } = {}) {
    const id = uid('prop_')
    const timestamp = now()
    this.run(
      `INSERT INTO proposals (
        id, conversation_id, action, title, rationale, target_node_id,
        before_json, after_json, review_json, status, temp_key, depends_on_json,
        replaces_proposal_id, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, '[]', ?, 1, ?, ?)`,
      id,
      conversationId,
      proposal.action,
      proposal.title,
      proposal.rationale,
      proposal.targetNodeId ?? null,
      proposal.before == null ? null : json(proposal.before),
      json(proposal.after),
      json(proposal.review || {}),
      proposal.tempKey ?? null,
      replacesProposalId,
      timestamp,
      timestamp,
    )
    return this.getProposal(id)
  }

  createProposalBatch(conversationId, proposals, { replacesProposalId = null } = {}) {
    return this.transaction(() => {
      const inserted = proposals.map((proposal) =>
        this.insertProposal(conversationId, proposal, { replacesProposalId }),
      )
      const tempMap = new Map()
      for (const proposal of inserted) {
        if (proposal.tempKey) tempMap.set(proposal.tempKey, proposal.id)
      }
      for (const proposal of inserted) {
        const dependencies = new Set()
        for (const parentId of [proposal.after?.parent_id]) {
          if (typeof parentId !== 'string' || !parentId.startsWith('@proposal:')) continue
          const depId = tempMap.get(parentId.slice('@proposal:'.length))
          if (depId && depId !== proposal.id) dependencies.add(depId)
        }
        this.run(
          'UPDATE proposals SET depends_on_json = ? WHERE id = ?',
          json([...dependencies]),
          proposal.id,
        )
      }
      return inserted.map((proposal) => this.getProposal(proposal.id))
    })
  }

  listProposals({ status = null, conversationId = null, limit = 200 } = {}) {
    const clauses = []
    const params = []
    if (status) {
      clauses.push('status = ?')
      params.push(status)
    }
    if (conversationId) {
      clauses.push('conversation_id = ?')
      params.push(conversationId)
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM proposals ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...params, limit)
    return rows.map((row) => this.serializeProposal(row))
  }

  updateProposal(id, patch) {
    return this.transaction(() => {
      const currentRow = this.get('SELECT * FROM proposals WHERE id = ?', id)
      if (!currentRow) return { error: '提案不存在' }
      if (currentRow.status !== 'pending') return { error: '只有待审批提案可以修改' }
      const current = this.serializeProposal(currentRow)
      const next = {
        ...current,
        title: asString(patch.title) || current.title,
        rationale:
          typeof patch.rationale === 'string'
            ? patch.rationale.trim()
            : current.rationale,
        after: patch.after ?? current.after,
      }
      const parentRef = next.after?.parent_id
      let dependencies = []
      if (typeof parentRef === 'string' && parentRef.startsWith('@proposal:')) {
        const tempKey = parentRef.slice('@proposal:'.length)
        const dependency = this.get(
          `SELECT id FROM proposals
           WHERE conversation_id = ? AND temp_key = ? AND id <> ?
           ORDER BY created_at ASC LIMIT 1`,
          current.conversationId,
          tempKey,
          id,
        )
        if (dependency) dependencies = [dependency.id]
      }
      this.run(
        `UPDATE proposals
         SET title = ?, rationale = ?, after_json = ?, depends_on_json = ?,
             revision = revision + 1, updated_at = ?
         WHERE id = ? AND status = 'pending'`,
        next.title,
        next.rationale,
        json(next.after),
        json(dependencies),
        now(),
        id,
      )
      this.addEvent({
        type: 'proposal_edited',
        category: 'change',
        summary: `修改了待审批提案「${next.title}」`,
        detail: {
          proposalId: id,
          action: next.action,
          before: current.after,
          after: next.after,
          rationale: next.rationale,
        },
        conversationId: current.conversationId,
        proposalId: id,
      })
      return { proposal: this.getProposal(id) }
    })
  }

  resolveParentId(parentId, ownerProposal = null) {
    if (!parentId) return null
    if (parentId.startsWith('@proposal:')) {
      const key = parentId.slice('@proposal:'.length)
      // tempKey 只在一个生成批次里有意义；用它定位时必须限定到本提案实际依赖的提案，
      // 否则不同对话里都叫 branch-1 的新分支会互相串线。
      const dependencyIds = ownerProposal?.dependsOn || []
      const rows = dependencyIds
        .map((id) => this.getProposal(id))
        .filter(
          (item) =>
            item &&
            item.tempKey === key &&
            item.status === 'approved' &&
            item.resultNodeId,
        )
      const row = rows[0]
      if (!row) {
        throw new Error('它依赖的新分支还没有批准，请先批准前置提案。')
      }
      return row.resultNodeId
    }
    const parent = this.getNode(parentId)
    if (!parent) throw new Error('目标所属位置已经不存在，请重新选择位置。')
    return parentId
  }

  isDescendant(candidateId, ancestorId) {
    let currentId = candidateId
    const visited = new Set()
    while (currentId && !visited.has(currentId)) {
      if (currentId === ancestorId) return true
      visited.add(currentId)
      const row = this.get('SELECT parent_id FROM nodes WHERE id = ?', currentId)
      currentId = row?.parent_id ?? null
    }
    return false
  }

  mergeContents(target, source) {
    const merged = normalizeContent(target)
    const incoming = normalizeContent(source)
    for (const field of ['whenToUse', 'coreLogic']) {
      if (!merged[field] && incoming[field]) merged[field] = incoming[field]
    }
    for (const field of ['steps', 'pitfalls', 'checks', 'examples']) {
      merged[field] = dedupeById([...merged[field], ...incoming[field]])
    }
    return merged
  }

  approveProposal(id) {
    return this.transaction(() => {
      const proposal = this.getProposal(id)
      if (!proposal) throw new Error('提案不存在')
      if (proposal.status !== 'pending') throw new Error('这条提案已经处理过了')

      for (const depId of proposal.dependsOn) {
        const dep = this.getProposal(depId)
        if (!dep || dep.status !== 'approved' || !dep.resultNodeId) {
          throw new Error('它依赖的新分支还没有批准，请先批准前置提案。')
        }
      }

      let resultNodeId = proposal.targetNodeId
      const timestamp = now()
      const { action, after, before } = proposal

      if (action === 'create') {
        const parentId = this.resolveParentId(after.parent_id, proposal)
        const position = Number.isFinite(after.position) ? after.position : this.nextPosition(parentId)
        resultNodeId = uid('node_')
        this.run(
          `INSERT INTO nodes (id, parent_id, position, title, content_json, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
          resultNodeId,
          parentId,
          position,
          asString(after.title) || '未命名方法',
          json(normalizeContent(after.content || EMPTY_CONTENT)),
          timestamp,
          timestamp,
        )
        this.addVersion(
          this.getNode(resultNodeId),
          { changeType: 'create', reason: proposal.rationale },
        )
      } else if (action === 'update') {
        if (!resultNodeId || !this.getNode(resultNodeId)) throw new Error('要修改的方法不存在')
        const current = this.getNode(resultNodeId)
        const nextParentId =
          after.parent_id === undefined
            ? current.parentId
            : this.resolveParentId(after.parent_id, proposal)
        if (
          nextParentId &&
          this.isDescendant(nextParentId, resultNodeId)
        ) {
          throw new Error('不能把一个方法放到它自己的下级。')
        }
        const title = asString(after.title) || current.title
        const content = normalizeContent(after.content ?? current.content)
        this.run(
          `UPDATE nodes SET parent_id = ?, position = ?, title = ?, content_json = ?, updated_at = ?
           WHERE id = ?`,
          nextParentId,
          Number.isFinite(after.position) ? after.position : current.position,
          title,
          json(content),
          timestamp,
          resultNodeId,
        )
        this.addVersion(this.getNode(resultNodeId), {
          changeType: 'update',
          reason: proposal.rationale,
        })
      } else if (action === 'move') {
        if (!resultNodeId || !this.getNode(resultNodeId)) throw new Error('要移动的方法不存在')
        const current = this.getNode(resultNodeId)
        const parentId = this.resolveParentId(after.parent_id, proposal)
        if (parentId && (parentId === resultNodeId || this.isDescendant(parentId, resultNodeId))) {
          throw new Error('不能把一个方法移动到它自己的下级。')
        }
        this.run(
          'UPDATE nodes SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?',
          parentId,
          Number.isFinite(after.position) ? after.position : this.nextPosition(parentId),
          timestamp,
          resultNodeId,
        )
        this.addVersion(this.getNode(resultNodeId), {
          changeType: 'move',
          reason: proposal.rationale,
        })
      } else if (action === 'delete') {
        if (!resultNodeId || !this.getNode(resultNodeId)) throw new Error('要删除的方法不存在')
        const affected = this.collectSubtreeIds(resultNodeId)
        for (const nodeId of affected) {
          const node = this.getNode(nodeId)
          this.run(
            "UPDATE nodes SET status = 'trashed', updated_at = ? WHERE id = ?",
            timestamp,
            nodeId,
          )
          this.addVersion(
            { ...node, status: 'trashed', updatedAt: timestamp },
            { changeType: 'delete', reason: proposal.rationale },
          )
        }
        resultNodeId = proposal.resultNodeId || null
      } else if (action === 'merge') {
        const sourceId = after.source_node_id
        if (!resultNodeId || !sourceId) throw new Error('合并提案缺少来源或目标')
        const target = this.getNode(resultNodeId)
        const source = this.getNode(sourceId)
        if (!target || !source) throw new Error('合并涉及的来源或目标已经不存在')
        if (target.id === source.id) throw new Error('不能把方法合并到自身')
        const content = this.mergeContents(target.content, source.content)
        this.run(
          'UPDATE nodes SET content_json = ?, updated_at = ? WHERE id = ?',
          json(content),
          timestamp,
          target.id,
        )
        this.addVersion(this.getNode(target.id), {
          changeType: 'merge-in',
          reason: `合并自「${source.title}」：${proposal.rationale}`,
        })
        const affected = this.collectSubtreeIds(source.id)
        for (const nodeId of affected) {
          const node = this.getNode(nodeId)
          if (!node) continue
          this.run(
            "UPDATE nodes SET status = 'trashed', updated_at = ? WHERE id = ?",
            timestamp,
            nodeId,
          )
          this.addVersion(
            { ...node, status: 'trashed', updatedAt: timestamp },
            { changeType: 'merge-out', reason: `合并至「${target.title}」` },
          )
        }
      } else {
        throw new Error(`不支持的提案动作：${action}`)
      }

      this.run(
        `UPDATE proposals
         SET status = 'approved', result_node_id = ?, decided_at = ?, updated_at = ?
         WHERE id = ?`,
        resultNodeId ?? null,
        timestamp,
        timestamp,
        id,
      )
      const updatedProposal = this.getProposal(id)
      this.run(
        `INSERT INTO approval_logs (id, proposal_id, decision, note, snapshot_json, created_at)
         VALUES (?, ?, 'approved', '', ?, ?)`,
        uid('approval_'),
        id,
        json({
          proposal: updatedProposal,
          resultNodeId,
          resultNode:
            resultNodeId && this.getNode(resultNodeId)
              ? clone(this.getNode(resultNodeId))
              : null,
        }),
        timestamp,
      )
      this.addEvent({
        type: 'proposal_approved',
        category: 'approval',
        summary: `批准并写入「${proposal.title}」`,
        detail: {
          proposalId: id,
          action,
          before,
          after,
          rationale: proposal.rationale,
          resultNodeId,
          resultPath: resultNodeId ? this.getNodePath(resultNodeId) : [],
        },
        conversationId: proposal.conversationId,
        proposalId: id,
        nodeId: resultNodeId,
      })
      return updatedProposal
    })
  }

  rejectProposal(id, note) {
    return this.transaction(() => {
      const proposal = this.getProposal(id)
      if (!proposal) throw new Error('提案不存在')
      if (proposal.status !== 'pending') throw new Error('这条提案已经处理过了')
      const feedback = asString(note)
      if (!feedback) throw new Error('请写下哪里需要修改，AI 会根据这段意见继续调整。')
      const timestamp = now()
      this.run(
        `UPDATE proposals SET status = 'rejected', decided_at = ?, updated_at = ?
         WHERE id = ?`,
        timestamp,
        timestamp,
        id,
      )
      const rejected = this.getProposal(id)
      this.run(
        `INSERT INTO approval_logs (id, proposal_id, decision, note, snapshot_json, created_at)
         VALUES (?, ?, 'rejected', ?, ?, ?)`,
        uid('approval_'),
        id,
        feedback,
        json({ proposal: rejected }),
        timestamp,
      )
      this.addEvent({
        type: 'proposal_rejected',
        category: 'approval',
        summary: `退回「${proposal.title}」继续修改`,
        detail: {
          proposalId: id,
          action: proposal.action,
          feedback,
          before: proposal.before,
          after: proposal.after,
          rationale: proposal.rationale,
        },
        conversationId: proposal.conversationId,
        proposalId: id,
      })
      return rejected
    })
  }

  nextPosition(parentId) {
    const row = parentId
      ? this.get(
          "SELECT COALESCE(MAX(position), -1) + 1 AS next FROM nodes WHERE parent_id = ? AND status = 'active'",
          parentId,
        )
      : this.get(
          "SELECT COALESCE(MAX(position), -1) + 1 AS next FROM nodes WHERE parent_id IS NULL AND status = 'active'",
        )
    return row?.next ?? 0
  }

  collectSubtreeIds(rootId) {
    const output = []
    const visit = (id) => {
      output.push(id)
      const children = this.all(
        "SELECT id FROM nodes WHERE parent_id = ? AND status = 'active' ORDER BY position",
        id,
      )
      for (const child of children) visit(child.id)
    }
    visit(rootId)
    return output
  }

  addEvent({ type, category, summary, detail = {}, conversationId = null, proposalId = null, nodeId = null }) {
    const id = uid('evt_')
    this.run(
      `INSERT INTO events (id, type, category, summary, detail_json, conversation_id, proposal_id, node_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      type,
      category,
      summary,
      json(detail),
      conversationId,
      proposalId,
      nodeId,
      now(),
    )
    return id
  }

  listEvents({ category = null, query = '', limit = 300 } = {}) {
    const clauses = []
    const params = []
    if (category) {
      clauses.push('category = ?')
      params.push(category)
    }
    if (query) {
      clauses.push('(summary LIKE ? OR detail_json LIKE ?)')
      params.push(`%${query}%`, `%${query}%`)
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM events ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...params, limit)
    return rows.map((row) => ({
      id: row.id,
      type: row.type,
      category: row.category,
      summary: row.summary,
      detail: safeJsonParse(row.detail_json, {}),
      conversationId: row.conversation_id,
      proposalId: row.proposal_id,
      nodeId: row.node_id,
      createdAt: row.created_at,
    }))
  }

  listApprovalLogs({ decision = null, limit = 200 } = {}) {
    const rows = decision
      ? this.all(
          'SELECT * FROM approval_logs WHERE decision = ? ORDER BY created_at DESC LIMIT ?',
          decision,
          limit,
        )
      : this.all('SELECT * FROM approval_logs ORDER BY created_at DESC LIMIT ?', limit)
    return rows.map((row) => ({
      id: row.id,
      proposalId: row.proposal_id,
      decision: row.decision,
      note: row.note,
      snapshot: safeJsonParse(row.snapshot_json, {}),
      createdAt: row.created_at,
    }))
  }

  createAttachment({ id, name, size, mime, filePath, pageCount, ocrText, pages }) {
    const timestamp = now()
    this.run(
      `INSERT INTO attachments
       (id, name, size, mime, file_path, page_count, ocr_text, pages_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      name,
      size,
      mime,
      filePath,
      pageCount,
      ocrText,
      json(pages),
      timestamp,
    )
    return this.getAttachment(id)
  }

  getAttachment(id) {
    const row = this.get('SELECT * FROM attachments WHERE id = ?', id)
    if (!row) return null
    return {
      id: row.id,
      name: row.name,
      size: row.size,
      mime: row.mime,
      filePath: row.file_path,
      pageCount: row.page_count,
      ocrText: row.ocr_text,
      pages: safeJsonParse(row.pages_json, []),
      importedAt: row.created_at,
    }
  }

  stats() {
    const methods = this.get("SELECT COUNT(*) AS count FROM nodes WHERE status = 'active'").count
    const pending = this.get("SELECT COUNT(*) AS count FROM proposals WHERE status = 'pending'").count
    const conversations = this.get('SELECT COUNT(*) AS count FROM conversations').count
    const approvals = this.get('SELECT COUNT(*) AS count FROM approval_logs').count
    return { methods, pending, conversations, approvals }
  }
}
