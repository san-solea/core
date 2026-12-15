import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// Tests run inside workerd (local D1 and KV through Miniflare).
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: '2025-12-10',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: ['FORMS_DB'],
        kvNamespaces: ['FORMS_FILES'],
        bindings: { MIGRATIONS: await readD1Migrations('./migrations') }
      }
    }))
  ],
  test: { include: ['src/**/*.test.ts'], testTimeout: 30_000 }
})
