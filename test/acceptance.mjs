import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const staticTarget = process.env.ACCEPTANCE_TARGET === 'static'
const port = staticTarget
  ? 4375
  : Number(process.env.ACCEPTANCE_PORT || 4351)
const base = staticTarget
  ? `http://127.0.0.1:${port}/personal-methodology-vault`
  : `http://127.0.0.1:${port}`
const dataDir = await mkdtemp(path.join(tmpdir(), 'method-vault-acceptance-'))
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

async function waitFor(checker, label, timeout = 20000) {
  const started = Date.now()
  let lastError
  while (Date.now() - started < timeout) {
    try {
      const value = await checker()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(
    `等待超时：${label}${lastError instanceof Error ? `（${lastError.message}）` : ''}`,
  )
}

async function api(pathname, init) {
  const response = await fetch(`${base}${pathname}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error || `API ${response.status}`)
  return body
}

let statePage

async function readStaticState() {
  return statePage.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('personal-methodology-vault', 2)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('app', 'readonly')
          const get = tx.objectStore('app').get('state-v1')
          get.onerror = () => reject(get.error)
          get.onsuccess = () => {
            const state = get.result
            if (!state) return resolve({ methods: [], proposals: [], approvalLogs: [] })
            const versions = state.nodeVersions || []
            const nodes = state.nodes || []
            const methodList = nodes
              .filter((node) => node.status === 'active')
              .map((node) => {
                const path = []
                let current = node
                const seen = new Set()
                while (current && !seen.has(current.id)) {
                  seen.add(current.id)
                  path.unshift({ id: current.id, title: current.title })
                  current = nodes.find((item) => item.id === current.parentId)
                }
                return {
                  ...node,
                  path,
                  version: versions
                    .filter((item) => item.nodeId === node.id)
                    .reduce((max, item) => Math.max(max, item.version), 0),
                }
              })
            resolve({
              methods: methodList,
              proposals: state.proposals || [],
              approvalLogs: state.approvalLogs || [],
            })
          }
        }
      }),
  )
}

const methods = async () =>
  staticTarget ? (await readStaticState()).methods : (await api('/api/methods')).methods
const pending = async () =>
  staticTarget
    ? (await readStaticState()).proposals.filter((item) => item.status === 'pending')
    : (await api('/api/proposals?status=pending')).proposals
const methodByTitle = async (title) =>
  (await methods()).find((method) => method.title === title)

const server = staticTarget
  ? spawn('npm', ['run', 'preview:static'], {
      cwd: root,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  : spawn(process.execPath, ['server/index.mjs'], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        NODE_ENV: 'production',
        METHOD_AI_MODE: 'demo',
        METHODS_DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
let serverLog = ''
server.stdout.on('data', (chunk) => {
  serverLog += chunk
})
server.stderr.on('data', (chunk) => {
  serverLog += chunk
})

let browser
const results = []
let stopping = false

try {
  await waitFor(
    async () => {
      const response = await fetch(staticTarget ? `${base}/` : `${base}/api/health`)
      return response.ok
    },
    '本地服务启动',
    15000,
  )
  browser = await chromium.launch({
    headless: true,
    executablePath: chrome,
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
  const page = await context.newPage()
  statePage = page
  if (staticTarget) {
    await page.goto(`${base}/`, { waitUntil: 'networkidle' })
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open('personal-methodology-vault', 2)
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const db = request.result
            const tx = db.transaction('app', 'readwrite')
            tx.objectStore('app').put(
              {
                schema: 2,
                nodes: [],
                nodeVersions: [],
                conversations: [],
                messages: [],
                proposals: [],
                approvalLogs: [],
                events: [],
                attachments: [],
                model: {
                  mode: 'demo',
                  apiKey: '',
                  model: 'deepseek-flash',
                  baseUrl: 'https://api.deepseek.com',
                },
              },
              'state-v1',
            )
            tx.oncomplete = () => resolve(true)
            tx.onerror = () => reject(tx.error)
          }
        }),
    )
    await page.reload({ waitUntil: 'networkidle' })
  }
  const browserErrors = []
  page.on('pageerror', (error) => browserErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(message.text())
  })

  async function go(view) {
    await page.goto(`${base}/#/${view}`, { waitUntil: 'networkidle' })
  }

  async function newCreateConversation() {
    if (!page.url().includes('#/create')) await go('create')
    await page.getByRole('button', { name: '新对话' }).click()
    await page.getByTestId('create-input').waitFor()
  }

  async function sendCreate(text, expected) {
    const input = page.getByTestId('create-input')
    await input.fill(text)
    await page.getByTestId('create-send').click()
    if (expected) {
      await waitFor(async () => {
        const body = await page.locator('.chat-scroll').innerText()
        return body.includes(expected)
      }, `AI 回复包含“${expected}”`)
    }
  }

  async function createApprovedMethod(firstPrompt, answer, finalTitle) {
    await newCreateConversation()
    await sendCreate(firstPrompt, '请补充三点')
    await sendCreate(answer)
    await page.locator('.proposal-card').waitFor()
    await page.getByTestId('open-proposal').first().click()
    const drawer = page.locator('.proposal-drawer')
    await drawer.waitFor()
    const titleInput = drawer.getByTestId('proposal-title-input')
    await titleInput.fill(finalTitle)
    check((await titleInput.inputValue()) === finalTitle, `标题输入框应接受「${finalTitle}」`)
    await drawer.locator('.dirty-dot').waitFor()
    await drawer.getByTestId('proposal-save').click()
    await waitFor(
      async () => (await pending()).some((item) => item.after.title === finalTitle),
      `手动标题「${finalTitle}」保存到待审批`,
    )
    await drawer.getByTestId('proposal-approve').click()
    await waitFor(async () => (await pending()).length === 0, '方法批准后待审批清空')
    const node = await methodByTitle(finalTitle)
    check(
      node,
      `批准后应能在正式树中查到「${finalTitle}」，实际为：${(await methods())
        .map((item) => item.title)
        .join('；')}`,
    )
    return node
  }

  // 用例 1：从想法到提案，正式树保持不变，手动修改后批准。
  await go('create')
  check(
    (await page.getByTestId('pdf-import').count()) === 1,
    '对话输入区应提供 PDF 导入入口',
  )
  await sendCreate('写 PRD 时我总忘了想失败场景和兜底', '请补充三点')
  check((await pending()).length === 0, '第一轮模糊想法不应直接生成正式内容或提案')
  check((await methods()).length === 0, '第一轮对话后正式树仍应为空')

  await sendCreate(
    '我通常先写背景和目标，再写核心用户流程，然后列功能范围和验收标准。最容易漏的是跳转失败、支付超时和接口异常。完成后会检查失败时有没有提示用户、能不能重试、怎么返回或恢复。',
  )
  await page.locator('.proposal-card').waitFor()
  check((await pending()).length === 1, '补充完整后应得到一份可编辑草案')
  check((await methods()).length === 0, '草案在批准前不能进入正式树')

  await page.getByTestId('open-proposal').click()
  let drawer = page.locator('.proposal-drawer')
  await drawer.waitFor()
  await drawer.getByTestId('proposal-title-input').fill('PRD 写作')
  const checkSection = drawer
    .locator('.editor-section')
    .filter({ hasText: '必查项与检查项' })
    .first()
  const checkInputs = checkSection.locator('.entry-editor-row textarea')
  check((await checkInputs.count()) >= 1, '草案编辑区应包含可逐条修改的检查项')
  await checkInputs
    .first()
    .fill('用户跳转失败时，必须说明原因、能否重试，以及怎样返回或恢复')
  await drawer.locator('.dirty-dot').waitFor()
  await drawer.getByTestId('proposal-approve').click()
  await waitFor(async () => (await methodByTitle('PRD 写作'))?.version === 1, 'PRD 写作批准写入')
  let prd = await methodByTitle('PRD 写作')
  check(
    prd.content.checks.some((item) =>
      item.text.includes('怎样返回或恢复'),
    ),
    '正式内容应使用用户在提案里改过的措辞',
  )
  check(prd.content.steps.length >= 2, '正式方法应保留有顺序的步骤')
  results.push('用例 1 通过：模糊想法先追问；草案可编辑；批准前正式树为空；批准后写入修改过的版本。')

  // 用例 2：粘贴混杂笔记，拆分；逐条修改批准；拒绝写成意见，旧内容不进入检索。
  await newCreateConversation()
  await sendCreate(`PRD 旧笔记
1. 先写清背景、目标用户和判断标准
2. 再写核心流程与功能范围
3. 最后写验收标准
超时重试提醒：接口或跳转超时后，要提示用户、明确能否重试，并给出返回或恢复路径
上线复盘：上线后先看核心指标，再收集用户反馈定位问题，最后沉淀改进项；必查核心指标是否异常`)
  await waitFor(async () => (await pending()).length >= 2, '混杂旧笔记拆成多条提案')
  check((await methods()).length === 1, '拆分出的提案批准前不能改变正式树')
  const splitTitles = (await pending()).map((item) => item.title)
  check(
    splitTitles.some((title) => title.includes('超时') && title.includes('恢复')),
    `拆分后应有 PRD 异常补充提案，实际为：${splitTitles.join('；')}`,
  )

  const prdUpdateCard = page.locator('.proposal-card').filter({
    hasText: 'PRD 写作',
  })
  await prdUpdateCard.getByTestId('open-proposal').click()
  drawer = page.locator('.proposal-drawer')
  await drawer.waitFor()
  const updatedCheckSection = drawer
    .locator('.editor-section')
    .filter({ hasText: '必查项与检查项' })
    .first()
  const updatedChecks = updatedCheckSection.locator('.entry-editor-row textarea')
  const customRetry =
    '接口或跳转超时后，要告诉用户当前状态，并明确能否重试、如何返回或恢复'
  await updatedChecks.last().fill(customRetry)
  await drawer.locator('.dirty-dot').waitFor()
  await drawer.getByTestId('proposal-save').click()
  await waitFor(
    async () =>
      (await pending()).some((item) =>
        item.after.content?.checks?.some((entry) => entry.text === customRetry),
      ),
    '手动修改保存到待审批',
  )
  prd = await methodByTitle('PRD 写作')
  check(
    !prd.content.checks.some((item) => item.text === customRetry),
    '仅保存提案修改时，正式树不能改变',
  )
  await drawer.getByTestId('proposal-approve').click()
  await waitFor(
    async () =>
      (await methodByTitle('PRD 写作'))?.content.checks.some(
        (item) => item.text === customRetry,
      ),
    '修改后的检查项批准写入',
  )
  check((await pending()).length === 1, '批准其中一条后，其余提案仍可单独处理')

  const launchCard = page.locator('.proposal-card').filter({ hasText: '上线复盘' })
  await launchCard.getByTestId('open-proposal').click()
  drawer = page.locator('.proposal-drawer')
  await drawer.waitFor()
  await drawer
    .getByTestId('reject-feedback')
    .fill('标题改成「上线验证与复盘」；步骤更具体一点')
  await drawer.getByTestId('reject-submit').click()
  await waitFor(
    async () => (await pending()).some((item) => item.after.title === '上线验证与复盘'),
    '拒绝意见驱动 AI 生成新版提案',
  )
  check(
    !(await methods()).some((item) => item.title.includes('上线')),
    '被拒绝和被退回修改的提案都不能提前进入正式树',
  )
  const approvals = staticTarget
    ? (await readStaticState()).approvalLogs
    : (await api('/api/approvals')).approvals
  check(
    approvals.some((item) => item.decision === 'approved') &&
      approvals.some((item) => item.decision === 'rejected' && item.note.includes('步骤更具体')),
    '审批日志应同时记录批准和拒绝意见',
  )
  results.push('用例 2 通过：旧笔记拆成多条；修改先停在待审批；拒绝变成文字反馈并生成新版；审批日志区分通过和退回。')

  // 用例 3：开一个全新浏览器上下文，像新会话一样检索已批准方法，并识别未记录方法。
  const freshContext = staticTarget
    ? context
    : await browser.newContext({ viewport: { width: 1440, height: 960 } })
  const freshPage = await freshContext.newPage()
  freshPage.on('pageerror', (error) => browserErrors.push(error.message))
  freshPage.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(message.text())
  })
  await freshPage.goto(`${base}/#/knowledge`, { waitUntil: 'networkidle' })
  await freshPage.getByTestId('open-query-sheet').click()
  await freshPage.getByTestId('query-input').fill('产品需求文档怎么写')
  await freshPage.getByTestId('query-submit').click()
  await freshPage.locator('[data-testid="query-answer-lookup"]').waitFor()
  let answerText = await freshPage
    .locator('[data-testid="query-answer-lookup"]')
    .innerText()
  check(answerText.includes('写背景和目标'), '检索回答应调出已批准的步骤')
  check(
    answerText.includes('怎样返回或恢复'),
    '检索回答应单独展示已批准的必查项',
  )
  check(
    answerText.includes('产品方法论') || answerText.includes('PRD 写作'),
    '回答中应标出方法和完整路径',
  )
  await freshPage.locator('.source-card').first().click()
  await freshPage.locator('.method-detail').waitFor()
  check(
    (await freshPage.locator('.method-detail').innerText()).includes(
      '用户跳转失败时，必须说明原因',
    ),
    '点击来源应打开正式原文',
  )

  await freshPage.getByTestId('open-query-sheet').click()
  await freshPage.getByRole('button', { name: '新提问' }).click()
  await freshPage.getByTestId('query-input').fill('如何筹办海外展会并安排展位')
  await freshPage.getByTestId('query-submit').click()
  await freshPage.locator('.query-answer.is-not-found').waitFor()
  answerText = await freshPage.locator('.query-answer.is-not-found').innerText()
  check(answerText.includes('库里还没有记录'), '库里没有的方法应明确说明未记录')
  check(
    (await freshPage.getByRole('button', { name: '去创建这个方法' }).count()) === 1,
    '未记录时应提供转到创建页的入口',
  )

  // 被退回但尚未批准的新版也不能进入检索。
  await freshPage.getByRole('button', { name: '新提问' }).click()
  await freshPage.getByTestId('query-input').fill('上线复盘怎么做')
  await freshPage.getByTestId('query-submit').click()
  await freshPage.locator('.query-answer.is-not-found').waitFor()
  check(
    (await methods()).every((item) => !item.title.includes('上线验证与复盘')),
    '待审批新版不能出现在已批准检索里',
  )
  await freshPage.reload({ waitUntil: 'networkidle' })
  await freshPage.getByTestId('open-query-sheet').click()
  await freshPage.locator('.query-answer.is-not-found').waitFor()
  check(
    (await freshPage.locator('.query-answer.is-not-found').count()) === 1,
    '刷新后问答记录应能恢复',
  )
  results.push('用例 3 通过：新会话可找回步骤、必查项、来源和原文；未知方法明确报无记录；待审批内容不可检索；刷新后问答仍在。')

  // 把用例 2 中经拒绝意见修订的提案批准，作为用例 5 的已有分支。
  await page.goto(`${base}/#/create`, { waitUntil: 'networkidle' })
  await page.locator('.proposal-card').waitFor()
  check(
    (await page.locator('.proposal-card').innerText()).includes('上线验证与复盘'),
    '拒绝意见产生的新版应在待审批区等待继续决定',
  )
  await page.getByTestId('quick-approve').click()
  await waitFor(async () => Boolean(await methodByTitle('上线验证与复盘')), '修订版单独批准')

  // 用例 4：用已批准的必查项检查只有正常流程的 PRD。
  await freshPage.goto(`${base}/#/knowledge`, { waitUntil: 'networkidle' })
  await freshPage.getByRole('tab', { name: '检查草稿' }).click()
  await freshPage
    .getByTestId('check-input')
    .fill(`PRD 草稿：用户购买流程
1. 用户进入商品页，点击“去购买”。
2. 登录成功后进入确认订单页。
3. 点击确认支付，系统扣款并跳转到订单详情页。
正常流程到这里结束。`)
  await freshPage.getByTestId('query-submit').click()
  await freshPage.locator('[data-testid="query-answer-check"]').waitFor()
  const missing = freshPage.locator('.finding-missing')
  await missing.waitFor()
  const missingText = await missing.innerText()
  check(missingText.includes('具体缺少'), '检查结果应指出具体缺少的处理')
  check(
    missingText.includes('重试') && missingText.includes('恢复'),
    '缺口应具体到重试与恢复，而不是泛泛说信息不足',
  )
  check(missingText.includes('PRD 写作'), '每条检查结果应给出对应的方法来源')
  await missing.locator('.finding-source').first().click()
  await freshPage.locator('.method-detail').waitFor()
  check(
    (await freshPage.locator('.method-detail').innerText()).includes(
      '接口或跳转超时后',
    ),
    '检查结果的来源应能回到正式原文',
  )
  results.push('用例 4 通过：只写正常流程的 PRD 被判出重试、恢复等具体缺口，并标明 PRD 写作及可打开的原文来源。')

  // 用例 5：先建立子方法，再让 AI 提议移动到另一分支。
  await createApprovedMethod(
    '我想整理上线复盘方法',
    '上线后先看核心指标，再收集用户反馈并定位原因，最后沉淀改进项。完成后必查：核心指标是否异常。',
    '上线复盘',
  )
  await newCreateConversation()
  await sendCreate('把「上线复盘」移动到「上线验证与复盘」下面')
  await page.locator('.proposal-card').waitFor()
  await page.locator('.proposal-card').getByTestId('open-proposal').click()
  drawer = page.locator('.proposal-drawer')
  await drawer.waitFor()
  const firstMoveTarget = await drawer.locator('.move-to').innerText()
  check(
    firstMoveTarget.includes('上线验证与复盘'),
    `第一次归位应显示目标父路径，实际为：${firstMoveTarget}`,
  )
  await drawer.getByTestId('proposal-approve').click()
  await waitFor(
    async () =>
      (await methodByTitle('上线复盘'))?.path.map((item) => item.title).join('/') ===
      '上线验证与复盘/上线复盘',
    '上线复盘先成为已有子方法',
  )

  await createApprovedMethod(
    '我想整理上线与验证方法',
    '上线前先确认发布清单，再安排负责人核验，最后准备回滚方案。完成后必查：关键路径是否演练。',
    '上线与验证',
  )
  const beforeMove = await methodByTitle('上线复盘')
  await newCreateConversation()
  await sendCreate('把「上线复盘」移动到「上线与验证」下面')
  await page.locator('.proposal-card').waitFor()
  const moveCardText = await page.locator('.proposal-card').innerText()
  check(
    moveCardText.includes('上线验证与复盘 / 上线复盘') &&
      moveCardText.includes('上线与验证'),
    '待审批卡片应同时展示原路径和目标路径',
  )
  await page.locator('.proposal-card').getByTestId('open-proposal').click()
  drawer = page.locator('.proposal-drawer')
  await drawer.waitFor()
  check(
    (await drawer.locator('.move-from').innerText()).includes('上线验证与复盘 / 上线复盘'),
    '提案详情应清楚展示原路径',
  )
  check(
    (await drawer.locator('.move-to').innerText()).includes('上线与验证'),
    '提案详情应清楚展示目标路径',
  )
  await drawer.getByTestId('proposal-approve').click()
  await waitFor(
    async () =>
      (await methodByTitle('上线复盘'))?.path.map((item) => item.title).join('/') ===
      '上线与验证/上线复盘',
    '移动批准后进入新路径',
  )
  const afterMove = await methodByTitle('上线复盘')
  check(
    same(beforeMove.content, afterMove.content),
    '移动后原有步骤、必查项和例子必须原样保留',
  )

  // 另一个浏览器上下文里的页面不会自动收到第一个页面审批的通知，刷新后验证落盘结果。
  await freshPage.reload({ waitUntil: 'networkidle' })
  await freshPage.locator('.method-graph').waitFor()
  check(
    (await freshPage.getByTestId('view-graph').getAttribute('aria-selected')) === 'true',
    '知识页首次打开应默认显示树状图',
  )
  const layerLabels = await freshPage.locator('.graph-layer-headers span').allInnerTexts()
  check(
    layerLabels.includes('第一层') &&
      layerLabels.includes('第二层'),
    `树图顶部应标明层级，实际为：${layerLabels.join('、')}`,
  )
  check(
    (await freshPage.locator('.graph-edges > path').first().getAttribute('d')).includes(' V '),
    '树图连接线应使用水平、垂直折线',
  )
  const zoomBefore = await freshPage.locator('.graph-controls span').innerText()
  await freshPage.locator('.graph-controls button').first().click()
  const zoomAfter = await freshPage.locator('.graph-controls span').innerText()
  check(zoomBefore !== zoomAfter, '树状图缩放按钮应改变缩放比例')
  await freshPage
    .locator('.graph-node', { hasText: '上线复盘' })
    .locator('.graph-node-main')
    .click()
  await freshPage.locator('.method-detail').waitFor()
  check(
    (await freshPage.getByTestId('view-document').getAttribute('aria-selected')) === 'true',
    '点击树图节点应打开对应文档',
  )
  check(
    (await freshPage.locator('.method-detail').innerText()).includes('看核心指标'),
    '地图新路径下仍能打开原方法内容',
  )
  await freshPage.getByTestId('open-query-sheet').click()
  await freshPage.getByTestId('query-input').fill('上线复盘怎么做')
  await freshPage.getByTestId('query-submit').click()
  await freshPage.locator('[data-testid="query-answer-lookup"]').waitFor()
  const sourcePath = await freshPage.locator('.source-card').first().innerText()
  check(
    sourcePath.includes('上线与验证 / 上线复盘'),
    '检索结果应定位到移动后的新路径',
  )
  results.push('用例 5 通过：提案同时显示原路径和目标路径；批准后地图与检索都定位到新路径，正文和必查项保持不变。')

  if (staticTarget) {
    if (await freshPage.locator('.query-sheet-layer').count()) {
      await freshPage.locator('.query-panel .query-inline-close').click()
    }
    await freshPage.getByTestId('nav-create').click()
    await freshPage.getByRole('button', { name: '新对话' }).click()
    await freshPage.getByTestId('create-input').fill(
      `这是一份混杂多个主题的长期旧笔记，请先整理结构，不要直接编写正文。
心态方面：焦虑时先识别触发源，再降低生理唤醒，然后拆出最小行动；自信恢复需要复盘证据，不要只做积极暗示。
产品方面：需求设计要先理解用户场景，再定义问题边界和目标结果；PRD 写作要写清背景目标、用户流程、范围、异常兜底和验收标准。
每个主题下面还有不同颗粒度的细节，请不要把每条细节都变成一个节点，先判断哪些是分类，哪些是真正可以执行的方法。
另外补充一些容易忽略的内容：恢复方法应有完成标准，需求方案应有反例和边界，PRD 应有失败时的恢复路径。
请按照主题、问题边界和可执行颗粒度整理为一棵知识树。${'补充背景信息。'.repeat(70)}`,
    )
    await freshPage.getByTestId('create-send').click()
    await freshPage.locator('.draft-workspace').waitFor({ timeout: 15000 })
    await freshPage.locator('.draft-tree-node').first().waitFor()
    const dashed = await freshPage
      .locator('.draft-tree-node button')
      .first()
      .evaluate((element) => getComputedStyle(element).borderStyle)
    check(dashed === 'dashed', '第一阶段新增树节点应显示为虚线圆圈')
    await freshPage.getByRole('button', { name: '审批通过，固定结构' }).click()
    await freshPage.getByRole('heading', { name: '逐条整理' }).waitFor({ timeout: 15000 })
    check(
      (await freshPage.getByRole('button', { name: /全部批准|批量批准/ }).count()) === 0,
      '方法论正文应逐条审批，不提供批量批准',
    )
    await freshPage.locator('.draft-node-summary button').first().click()
    await freshPage.locator('.execution-card').waitFor()
    check(
      (await freshPage.locator('.execution-steps > div').count()) >= 2,
      '打开虚线圆圈后应显示按顺序执行的方法步骤',
    )
    await freshPage.locator('.draft-node-sheet').getByRole('button', { name: '审批通过' }).click()
    await waitFor(
      async () => (await freshPage.locator('.draft-node-summary button.is-approved').count()) === 1,
      '第一条方法逐条审批',
    )
    results.push('批量用例通过：长文本先生成虚线树，结构单独审批；确认后逐个圆圈整理执行卡并逐条审批。')
  }

  check(browserErrors.length === 0, `浏览器出现错误：${browserErrors.join('；')}`)
  console.log('\n个人方法论库 · 页面验收结果（明确标识的演示模式）\n')
  for (const line of results) console.log(`✓ ${line}`)
  console.log(`\n浏览器控制台错误：0`)
  console.log(`测试数据目录：${dataDir}`)
} finally {
  if (browser) await browser.close().catch(() => undefined)
  stopping = true
  server.kill('SIGTERM')
  await new Promise((resolve) => setTimeout(resolve, 300))
  if (!process.env.KEEP_ACCEPTANCE_DATA) {
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
  }
  if (!stopping && server.exitCode && server.exitCode !== 0) {
    console.error(`测试服务异常退出：${serverLog}`)
  }
}
