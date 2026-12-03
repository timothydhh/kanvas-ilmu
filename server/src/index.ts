import { serve } from '@hono/node-server'
import { createApp, defaultStorage } from './app'
import { loadConfig } from './config'
import { createPgSql } from './db/sql'
import { createQueue } from './queue/queue'
import { registerThumbnailJob } from './thumbnails/job'

const config = loadConfig()
const sql = config.DATABASE_URL ? createPgSql(config.DATABASE_URL) : null
const storage = defaultStorage(config)
// One background job queue (B1.4) for the whole process, whenever there is a database: Track C's
// C-4 tasks run on it too. createApp gets this instance through deps.queue and must not make its own.
// Thumbnails (B1.7) also need storage, so only their handler depends on it.
const queue = sql ? createQueue(sql) : null
if (queue && sql) {
  if (storage) registerThumbnailJob(queue, { sql, storage })
  queue.start()
}
const app = createApp(config, { sql, storage, queue })

const server = serve({ fetch: app.fetch, port: config.PORT }, (info) => {
  console.log(`kanvas server listening on http://localhost:${info.port} (${config.NODE_ENV})`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(async () => {
      await queue?.stop(10_000)
      process.exit(0)
    })
  })
}
