import { probeModel } from '../server/ai.mjs'

try {
  const result = await probeModel()
  console.log(`模型检查成功：${result.message}`)
  if (result.model) console.log(`模型：${result.model}`)
} catch (error) {
  console.error(
    `模型检查失败：${error instanceof Error ? error.message : '未知错误'}`,
  )
  process.exitCode = 1
}
