import { asString, clampText, normalizeContent } from './utils.mjs'

const ACTIONS = new Set(['create', 'update', 'move', 'delete', 'merge'])

function nodePayload(node) {
  return {
    title: node.title,
    parent_id: node.parentId,
    position: node.position,
    content: normalizeContent(node.content),
  }
}

function normalizeReview(value) {
  if (!value || typeof value !== 'object') return null
  const list = (items) =>
    Array.isArray(items)
      ? items.map((item) => asString(item)).filter(Boolean).slice(0, 12)
      : []
  return {
    understood: asString(value.understood).slice(0, 2000),
    corrections: list(value.corrections),
    supplements: list(value.supplements),
    uncertainties: list(value.uncertainties),
  }
}

function mergeContent(baseValue, patchValue = {}) {
  const base = normalizeContent(baseValue)
  const patch = patchValue && typeof patchValue === 'object' ? patchValue : {}
  const combined = {
    whenToUse: Object.hasOwn(patch, 'whenToUse') ? patch.whenToUse : base.whenToUse,
    coreLogic: Object.hasOwn(patch, 'coreLogic') ? patch.coreLogic : base.coreLogic,
    steps: Object.hasOwn(patch, 'steps') ? patch.steps : base.steps,
    pitfalls: Object.hasOwn(patch, 'pitfalls') ? patch.pitfalls : base.pitfalls,
    checks: Object.hasOwn(patch, 'checks') ? patch.checks : base.checks,
    examples: Object.hasOwn(patch, 'examples') ? patch.examples : base.examples,
  }
  return normalizeContent(combined)
}

export function prepareProposal(store, raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const action = asString(raw.action).toLowerCase()
  if (!ACTIONS.has(action)) return null
  const title = clampText(raw.title, 160) || `建议${index + 1}`
  const rationale = clampText(raw.rationale, 4000) || '为了让这条内容以后更容易被找回来。'
  const review = normalizeReview(raw.review)
  const targetNodeId = asString(raw.targetNodeId || raw.target_node_id) || null
  const rawAfter = raw.after && typeof raw.after === 'object' ? raw.after : {}

  if (action === 'create') {
    const desiredTitle = clampText(rawAfter.title || raw.nodeTitle || raw.afterTitle, 200)
    if (!desiredTitle) return null
    const parentId =
      asString(rawAfter.parent_id ?? raw.parentId ?? raw.parent_id) || null
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId: null,
      before: null,
      after: {
        title: desiredTitle,
        parent_id: parentId,
        position: Number.isFinite(rawAfter.position) ? rawAfter.position : undefined,
        content: normalizeContent(rawAfter.content || raw.content || {}),
      },
      tempKey: raw.tempKey ? clampText(raw.tempKey, 80) : null,
    }
  }

  if (!targetNodeId) return null
  const target = store.getNode(targetNodeId)
  if (!target) return null
  const before = nodePayload(target)

  if (action === 'update') {
    const proposedTitle = Object.hasOwn(rawAfter, 'title')
      ? clampText(rawAfter.title, 200)
      : before.title
    const proposedParent =
      Object.hasOwn(rawAfter, 'parent_id')
        ? rawAfter.parent_id
        : Object.hasOwn(raw, 'parentId')
          ? raw.parentId
          : before.parent_id
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId,
      before,
      after: {
        title: proposedTitle || before.title,
        parent_id: proposedParent ?? null,
        position: afterPosition(rawAfter, raw, before.position),
        content: mergeContent(before.content, rawAfter.content || raw.content),
      },
      tempKey: null,
    }
  }

  if (action === 'move') {
    const parentId =
      Object.hasOwn(rawAfter, 'parent_id')
        ? rawAfter.parent_id
        : Object.hasOwn(raw, 'parentId')
          ? raw.parentId
          : before.parent_id
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId,
      before,
      after: {
        ...before,
        parent_id: parentId ?? null,
        position: afterPosition(rawAfter, raw, before.position),
      },
      tempKey: null,
    }
  }

  if (action === 'delete') {
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId,
      before,
      after: { ...before, status: 'trashed' },
      tempKey: null,
    }
  }

  if (action === 'merge') {
    const sourceNodeId = asString(
      raw.sourceNodeId || raw.source_node_id || rawAfter.source_node_id,
    )
    if (!sourceNodeId || !store.getNode(sourceNodeId)) return null
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId,
      before,
      after: {
        ...before,
        source_node_id: sourceNodeId,
        source_title: store.getNode(sourceNodeId)?.title || '',
      },
      tempKey: null,
    }
  }
  return null
}

function afterPosition(rawAfter, raw, fallback) {
  if (Number.isFinite(rawAfter.position)) return rawAfter.position
  if (Number.isFinite(raw.position)) return raw.position
  return fallback
}

export function prepareProposalBatch(store, rawProposals) {
  if (!Array.isArray(rawProposals)) return []
  const prepared = []
  rawProposals.forEach((raw, index) => {
    const proposal = prepareProposal(store, raw, index)
    if (proposal) prepared.push(proposal)
  })
  return prepared
}

export function proposalAfterFromClient(store, proposal, clientAfter, parentOverride) {
  if (!clientAfter || typeof clientAfter !== 'object') return proposal.after
  if (proposal.action === 'move') {
    return {
      ...proposal.before,
      parent_id:
        parentOverride !== undefined ? parentOverride : clientAfter.parent_id ?? null,
      position: Number.isFinite(clientAfter.position)
        ? clientAfter.position
        : proposal.after.position,
    }
  }
  if (proposal.action === 'delete') return proposal.after
  if (proposal.action === 'merge') {
    return {
      ...proposal.after,
      ...clientAfter,
      source_node_id: proposal.after.source_node_id,
    }
  }
  return {
    ...proposal.after,
    ...clientAfter,
    title: clampText(clientAfter.title ?? proposal.after.title, 200),
    content: normalizeContent(clientAfter.content ?? proposal.after.content),
  }
}
