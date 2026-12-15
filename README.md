# sansolea

Sistema para crear sitios web con Astro en Cloudflare Workers y D1, pensado para trabajar con agentes de IA.

## Backend de formularios y correo

La extracción inicial de SanSoul 14.47.3 expone `createFormsWorker(manifest, { enrichers })` desde `sansolea/server`. El Worker del sitio le pasa las rutas `/api/forms/*` y `/api/mail/*`, y conecta su método `scheduled` al cron. La misma entrada expone utilidades del manifiesto, el correo y el proxy.

Configura el binding D1 `FORMS_DB` con `migrations_dir` apuntando a `node_modules/sansolea/migrations` en la configuración de Wrangler del proyecto consumidor.

Se excluyeron el generador de manifiestos de Hugo y su prueba, además de la prueba de presupuestos que importaba `commerce/quote-request.js`. El consumidor aporta el manifiesto y puede registrar sus propios `enrichers`. Los README de [formularios](src/server/forms/README.md) y [correo](src/server/mail/README.md) conservan referencias al contexto original de SanSoul.
