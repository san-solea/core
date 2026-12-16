# sansolea

Sistema para crear sitios web con Astro en Cloudflare Workers y D1, pensado para trabajar con agentes de IA. Versión 0.1: base, formularios y correo. Demo en vivo: <https://sansolea-demo.seacomoseo.workers.dev> (código en [sansolea/demo](https://github.com/sansolea/demo)).

Requisitos: Node ≥ 24.11, pnpm, Astro 7 con `@astrojs/cloudflare` 15 y la CLI `cf`.

## Qué incluye

- `sansolea` (`sansolea/astro`): `defineSite` y `defineForm` (fuente única de cada formulario y de su manifiesto) y la integración `sansolea()` de Astro.
- `sansolea/astro/Form.astro`: formulario sin estilos impuestos, con validación, campos condicionales (`showIf`/`reqIf`), archivos (compresión WebP y subida a KV) y reintento local.
- `sansolea/astro/worker`: `createSiteWorker({ forms })`, la entrada del Worker (`/api/forms/*`, `/api/mail/*` y el cron; el resto, a Astro).
- Paneles de administración inyectados por la integración: `/admin/forms/`, `/admin/mail/` y `/admin/` (Sveltia CMS con los paneles en su menú).
- `sansolea/astro/Seo.astro` y `schema`: `<head>` de SEO (title, description, canonical, Open Graph, hreflang, noindex, JSON-LD) y constructores de datos estructurados (`organization`, `webSite`, `breadcrumbs`, `article`, `faq`).
- Tras cada compilación la integración audita el HTML prerenderizado (falla el build si hay errores) y genera `sitemap.xml`, `robots.txt` y `llms.txt`.
- `sansolea/server`: el backend de formularios y correo (D1, KV, proveedores Cloudflare, Resend, SMTP y Gmail).

## Uso

`src/forms.ts`:

```ts
import { defineForm, defineSite } from 'sansolea'

export default defineSite({
  site: 'ejemplo.com',
  project: 'ejemplo',
  repo: 'org/ejemplo',
  forms: [
    defineForm({
      id: 'contacto',
      lang: 'es',
      subject: 'Contacto desde la web',
      to: ['hola@ejemplo.com'],
      fields: [
        { name: 'nombre', type: 'text', label: 'Nombre', required: true },
        { name: 'email', type: 'email', label: 'Correo', required: true },
        { name: 'mensaje', type: 'area', label: 'Mensaje', required: true }
      ]
    })
  ]
})
```

`astro.config.mjs`: `integrations: [sansolea()]` y `session: false` (evita una KV de sesiones).

`src/worker.ts`:

```ts
import forms from 'virtual:sansolea/forms'
import { createSiteWorker } from 'sansolea/astro/worker'

export default createSiteWorker({ forms })
```

En una página: `<Form id="contacto" />` (importado de `sansolea/astro/Form.astro`). El destinatario nunca llega al navegador.

El `<form>` se marca con `data-form="contacto"` (no con `id`, para no chocar con anclas de sección). `required`, `showIf` y `reqIf` se comprueban también en el servidor: un envío que no las cumple no se pierde, queda en revisión en el panel con el motivo «faltan campos obligatorios».

`/admin/` carga Sveltia CMS y necesita `public/admin/config.yml` del proyecto (colecciones, medios y backend de GitHub). Si la organización de GitHub tiene restricciones de acceso para aplicaciones OAuth, hay que aprobar la app del relay de inicio de sesión para poder guardar.

Si la entrada del Worker tiene más rutas, anota su tipo (`const worker: ExportedHandler<Env> = { … }`) en vez de usar `satisfies`. Con `satisfies`, el tipo `Env` que se deduce de `cloudflare.config.ts` queda circular y `astro check` lo da por `any`.

`cloudflare.config.ts`: bindings `FORMS_DB` (D1), `FORMS_FILES` (KV), `MAIL_SEND` (`bindings.sendEmail()`), `MAIL_CLOUDFLARE` (`bindings.text('remitente@tu-dominio')`, dominio con Cloudflare Email Sending en la misma cuenta) y el secreto `FORMS_GRANT_KEY` (32 bytes en base64, para guardar cuentas de correo desde el panel). Migraciones: `cf d1 migrations apply <ID> --dir node_modules/sansolea/migrations`.

En el plan Free de Cloudflare, el correo por `send_email` solo llega a direcciones de destino verificadas de la misma cuenta.

## SEO y GEO

`astro.config` necesita `site: 'https://tu-dominio'` (canonical, sitemap y Open Graph parten de ahí). En el `<head>` del layout:

```astro
---
import Seo from 'sansolea/astro/Seo.astro'
import { schema } from 'sansolea/astro'
---
<Seo title="Contacto" description="…" siteName="Mi marca" image="/og.png" jsonLd={schema.organization({ name: 'Mi marca', url: 'https://…' })} />
```

Idiomas: `alternates={[{ lang: 'es', href: '/' }, { lang: 'en', href: '/en/' }]}` (la propia página incluida) y `xDefault`. `noindex` para páginas que no deben indexarse. Las fechas `published`/`modified` de un artículo alimentan `lastmod` del sitemap (nunca se inventa una).

La auditoría (`sansolea({ seo: { … } })`) lee el HTML compilado y **falla el build** si falta `lang`, `<title>`, description, canonical (o apunta fuera del sitio o a una página que no existe), `<h1>` o `alt` en una imagen, si un enlace interno o un ancla está roto, si el hreflang no se referencia a sí mismo o no es recíproco, o si un JSON-LD no es JSON. Avisos (no rompen): título o description largos o repetidos, varios `<h1>`, faltan Open Graph. Opciones: `audit: 'error' | 'warn' | false`, `ignoreLinks` (prefijos de rutas que no son páginas prerenderizadas), `sitemapExtra` (páginas dinámicas para el sitemap), `robots`, `llms` (`name`, `summary`, `sections: { blog: 'Artículos' }`). `robots.txt` deja entrar a todos los rastreadores, también los de IA, salvo `/admin/` y `/api/`. Si `public/` trae su propio `sitemap.xml`, `robots.txt` o `llms.txt`, se respeta. Con `seo: false` se desactiva todo.

## Desarrollo

`pnpm typecheck`, `pnpm test` (Vitest dentro de workerd) y `pnpm build`. Los README de [formularios](src/server/forms/README.md) y [correo](src/server/mail/README.md) conservan referencias al contexto original de SanSoul, de donde procede el backend.

Licencia MIT.
