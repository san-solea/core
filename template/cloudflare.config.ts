import { bindings, defineConfig, triggers } from 'cf/config'
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' }

// Cuenta, Worker y recursos de Cloudflare. `solea provision` rellena la cuenta y el ID de la D1;
// la KV y el secreto se crean en el primer despliegue.
export default defineConfig({
  accountId: '@@account@@',
  worker: {
    name: '@@name@@',
    compatibilityDate: '@@date@@',
    compatibilityFlags: ['global_fetch_strictly_public'],
    entrypoint,
    // Reenvío de envíos pendientes y limpieza de formularios.
    triggers: [triggers.scheduled({ schedule: '*/30 * * * *' })],
    env: {
      ASSETS: bindings.assets(),
      // D1 del sitio: formularios y correo (migraciones del paquete) y lo propio (db/migrations).
      FORMS_DB: bindings.d1({ id: '@@d1@@' }),
      // Adjuntos de formularios.
      FORMS_FILES: bindings.kv(),
      // Cifra las cuentas de correo guardadas desde el panel. En local, en .dev.vars.
      FORMS_GRANT_KEY: bindings.secret()
    },
    observability: { enabled: true }
  }
})
