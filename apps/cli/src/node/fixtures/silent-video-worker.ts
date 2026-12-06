// A clip's decoder thread that never answers when it is asked to close: what services.test.ts
// disposes (#799).
import { parentPort } from 'node:worker_threads'

parentPort?.on('message', (m: { id: number; type: string }) => {
  if (m.type === 'close') return
  parentPort?.postMessage({ id: m.id, pid: undefined, bytes: new Uint8Array(4) })
})
