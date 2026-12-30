/// <reference types="@cloudflare/vitest-plugin/types" />
import type { D1Migration } from '@cloudflare/vitest-plugin'

// Bindings declared in vitest.config.ts (Miniflare).
declare global {
  namespace Cloudflare {
    interface Env {
      FORMS_DB: D1Database
      COMMERCE_DB: D1Database
      FORMS_FILES: KVNamespace
      MIGRATIONS: D1Migration[]
      SHOP_MIGRATIONS: D1Migration[]
    }
  }
}
