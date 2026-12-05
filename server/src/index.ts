import { serve } from '@hono/node-server'
import { createApp, defaultStorage } from './app'
import { registerExtractFileJob } from './aiPorts/extractJob'
import { createPgAiPorts } from './aiPorts/pgPorts'
import { loadConfig } from './config'
import { createPgSql } from './db/sql'
import { createQueue } from './queue/queue'
import { registerThumbnailJob } from './thumbnails/job'
import { registerRenderPagesJob } from './files/pages'

// Local development reads server/.env. Variables already set in the environment win, and
// production (Fly secrets, no file) skips this.
try {
  process.loadEnvFile()
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
}

const config = loadConfig()
const sql = config.DATABASE_URL ? createPgSql(config.DATABASE_URL) : null
const storage = defaultStorage(config)
// One background job queue (B1.4) for the whole process, whenever there is a database: Track C's
// C-4 tasks run on it too. createApp gets this instance through deps.queue and must not make its own.
// Thumbnails (B1.7) also need storage, so only their handler depends on it.
const queue = sql ? createQueue(sql) : null
if (queue && sql) {
  if (storage) {
    registerThumbnailJob(queue, { sql, storage })
    // Page images for uploaded PDFs and slides (#186), drawn right after upload.
    registerRenderPagesJob(queue, { sql, storage })
    // Track C's file extraction (C1.2) stores its chunks through the C-4 chunks port (#94).
    registerExtractFileJob(queue, createPgAiPorts({ sql, storage, queue, maxFileBytes: config.MAX_FILE_BYTES }))
  }
  queue.start()
}
const app = createApp(config, { sql, storage, queue })

const server = serve({ fetch: app.fetch, port: config.PORT }, (info) => {
  console.log(`knot server listening on http://localhost:${info.port} (${config.NODE_ENV})`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(async () => {
      await queue?.stop(10_000)
      process.exit(0)
    })
  })
}
