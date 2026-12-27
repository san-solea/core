import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// Tests run inside workerd (local D1 and KV through Miniflare).
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: '2025-12-10',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: ['FORMS_DB', 'COMMERCE_DB'],
        kvNamespaces: ['FORMS_FILES'],
        bindings: {
          MIGRATIONS: await readD1Migrations('./migrations'),
          SHOP_MIGRATIONS: await readD1Migrations('./migrations-shop')
        }
      }
    }))
  ],
  // CLI tests touch the file system: they run in Node (`pnpm test:cli`).
  test: { include: ['src/**/*.test.ts'], exclude: ['src/cli/**'], testTimeout: 30_000 }
})
