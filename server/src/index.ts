import { serve } from '@hono/node-server'
import { createApp } from './app'
import { loadConfig } from './config'

const config = loadConfig()
const app = createApp(config)

const server = serve({ fetch: app.fetch, port: config.PORT }, (info) => {
  console.log(`kanvas server listening on http://localhost:${info.port} (${config.NODE_ENV})`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
  })
}
