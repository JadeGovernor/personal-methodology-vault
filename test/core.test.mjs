import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Store } from '../server/db.mjs'

const content = () => ({
  whenToUse: '',
  coreLogic: '',
  steps: [{ id: 'step-1', text: '先做第一步' }],
  pitfalls: [],
  checks: [],
  examples: [],
})

test('同名 tempKey 的不同新建批次不会把子方法挂错分支', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'method-vault-core-'))
  const store = new Store(dir)
  try {
    const firstConversation = store.createConversation('create')
    const first = store.createProposalBatch(firstConversation.id, [
      {
        action: 'create',
        title: '建第一个分支',
        rationale: '测试',
        targetNodeId: null,
        before: null,
        after: {
          title: '第一分支',
          parent_id: null,
          position: 0,
          content: content(),
        },
        tempKey: 'branch-1',
      },
      {
        action: 'create',
        title: '建第一个子方法',
        rationale: '测试',
        targetNodeId: null,
        before: null,
        after: {
          title: '第一子方法',
          parent_id: '@proposal:branch-1',
          content: content(),
        },
        tempKey: null,
      },
    ])
    const firstBranch = store.approveProposal(first[0].id)

    const secondConversation = store.createConversation('create')
    const second = store.createProposalBatch(secondConversation.id, [
      {
        action: 'create',
        title: '建第二个分支',
        rationale: '测试',
        targetNodeId: null,
        before: null,
        after: {
          title: '第二分支',
          parent_id: null,
          position: 1,
          content: content(),
        },
        tempKey: 'branch-1',
      },
    ])
    store.approveProposal(second[0].id)

    const firstChild = store.approveProposal(first[1].id)
    const child = store.getNode(firstChild.resultNodeId)
    assert.notEqual(firstChild.resultNodeId, firstBranch.resultNodeId)
    assert.equal(child.parentId, firstBranch.resultNodeId)
    assert.deepEqual(
      child.path.map((item) => item.title),
      ['第一分支', '第一子方法'],
    )
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('待审批、拒绝和批准状态互不污染正式树', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'method-vault-core-'))
  const store = new Store(dir)
  try {
    const conversation = store.createConversation('create')
    const [proposal] = store.createProposalBatch(conversation.id, [
      {
        action: 'create',
        title: '新建草案',
        rationale: '测试',
        targetNodeId: null,
        before: null,
        after: {
          title: '尚未批准的草案',
          parent_id: null,
          content: content(),
        },
        tempKey: null,
      },
    ])
    assert.equal(store.getAllNodes().length, 0)
    store.rejectProposal(proposal.id, '措辞再具体一些')
    assert.equal(store.getProposal(proposal.id).status, 'rejected')
    assert.equal(store.getAllNodes().length, 0)
    assert.equal(store.listApprovalLogs()[0].decision, 'rejected')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
