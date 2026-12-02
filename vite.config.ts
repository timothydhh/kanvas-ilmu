/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    // server/ has its own package, dependencies, and test run (see server/README.md).
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
