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
      FORMS_DB: bindings.d1({ id: '00000000-0000-4000-8000-000000000000' }),
      FORMS_FILES: bindings.kv(),
      FORMS_GRANT_KEY: bindings.secret(),
      // Pedidos, en su propia base.
      COMMERCE_DB: bindings.d1({ id: '00000000-0000-4000-8000-000000000001' }),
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
