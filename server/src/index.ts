import { serve } from '@hono/node-server'
import { createApp, defaultStorage } from './app'
import { loadConfig } from './config'
import { createPgSql } from './db/sql'
import { createQueue } from './queue/queue'
import { registerThumbnailJob } from './thumbnails/job'

const config = loadConfig()
const sql = config.DATABASE_URL ? createPgSql(config.DATABASE_URL) : null
const storage = defaultStorage(config)
// Background jobs (B1.4) run in this process. Thumbnails (B1.7) need both the database and storage.
const queue = sql && storage ? createQueue(sql) : null
if (queue && sql && storage) {
  registerThumbnailJob(queue, { sql, storage })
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
