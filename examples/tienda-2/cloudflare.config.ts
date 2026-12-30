import { bindings, defineConfig, triggers } from 'cf/config'
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' }

export default defineConfig({
  accountId: '2d2c0b55cd28eb3ed4660b87df85d39a',
  worker: {
    name: 'sansolea-tienda-2',
    compatibilityDate: '2026-12-16',
    compatibilityFlags: ['global_fetch_strictly_public'],
    entrypoint,
    triggers: [triggers.scheduled({ schedule: '*/30 * * * *' })],
    env: {
      ASSETS: bindings.assets(),
      FORMS_DB: bindings.d1({ id: 'b0440edd-0f39-4346-b399-75d1d8e5951a' }),
      FORMS_FILES: bindings.kv(),
      FORMS_GRANT_KEY: bindings.secret(),
      // Pedidos, en su propia base.
      COMMERCE_DB: bindings.d1({ id: 'e336ead9-e9d5-479a-a355-0decb517b1e0' }),
      COMMERCE_ENV: bindings.text('test'),
      COMMERCE_CHECKOUT_APPROVED: bindings.text('true'),
      COMMERCE_RATE_LIMIT_SALT: bindings.secret(),
      STRIPE_SECRET_KEY: bindings.secret(),
      STRIPE_WEBHOOK_SECRET: bindings.secret(),
      // Avisos: a quién (separados por comas) y con qué cuenta de correo.
      COMMERCE_NOTIFY_TO: bindings.secret(),
      COMMERCE_NOTIFY_ACCOUNT: bindings.text('demo'),
      MAIL_ACCOUNTS: bindings.secret(),
      // Automatizaciones: solo concilia con Stripe y envía lo pendiente.
      COMMERCE_ADMIN_TOKEN: bindings.secret()
    },
    observability: { enabled: true }
  }
})
