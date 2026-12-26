import { spawn } from 'node:child_process'

const commands = [
  ['api', process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dev:server']],
  ['web', process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dev:web']],
]

const children = commands.map(([name, command, args]) => {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (chunk) => process.stdout.write(`[${name}] ${chunk}`))
  child.stderr.on('data', (chunk) => process.stderr.write(`[${name}] ${chunk}`))
  child.on('exit', (code) => {
    if (code && code !== 0) process.exitCode = code
  })
  return child
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal)
  })
}
