import worker from '../../src/index.mjs'

export function onRequest(context) {
  return worker.fetch(context.request, context.env)
}
