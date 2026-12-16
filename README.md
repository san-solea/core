# sansolea

Sistema para crear sitios web con Astro en Cloudflare Workers y D1, pensado para trabajar con agentes de IA. Versión 0.3: base, formularios, correo, SEO/GEO, CLI y plantilla de proyecto. Demo en vivo: <https://sansolea-demo.seacomoseo.workers.dev> (código en [sansolea/demo](https://github.com/sansolea/demo)).

Requisitos: Node ≥ 24.11, pnpm, Astro 7 con `@astrojs/cloudflare` 15 y la CLI `cf`.

## Qué incluye

- `sansolea` (`sansolea/astro`): `defineSite` y `defineForm` (fuente única de cada formulario y de su manifiesto) y la integración `sansolea()` de Astro.
- `sansolea/astro/Form.astro`: formulario sin estilos impuestos, con validación, campos condicionales (`showIf`/`reqIf`), archivos (compresión WebP y subida a KV) y reintento local.
- `sansolea/astro/worker`: `createSiteWorker({ forms })`, la entrada del Worker (`/api/forms/*`, `/api/mail/*` y el cron; el resto, a Astro).
- Paneles de administración inyectados por la integración: `/admin/forms/`, `/admin/mail/` y `/admin/` (Sveltia CMS con los paneles en su menú).
- `sansolea/astro/Seo.astro` y `schema`: `<head>` de SEO (title, description, canonical, Open Graph, hreflang, noindex, JSON-LD) y constructores de datos estructurados (`organization`, `webSite`, `breadcrumbs`, `article`, `faq`).
- Tras cada compilación la integración audita el HTML prerenderizado (falla el build si hay errores) y genera `sitemap.xml`, `robots.txt` y `llms.txt`.
- `sansolea/server`: el backend de formularios y correo (D1, KV, proveedores Cloudflare, Resend, SMTP y Gmail).

## Proyecto nuevo

```sh
pnpm dlx sansolea create mi-web --email hola@ejemplo.com --title "Mi web" --repo org/mi-web --account <ID de la cuenta de Cloudflare>
cd mi-web
pnpm db:migrate:local && pnpm dev
```

La plantilla trae Tailwind 4 con los tokens del sistema de diseño en `src/styles/global.css`, layout con `<Seo>`, inicio, contacto, blog editable desde `/admin/`, aviso legal y privacidad, 404, i18n de Astro preparado (español sin prefijo), `AGENTS.md` y `dna/` para el contexto de negocio y marca, y el workflow de despliegue.

Publicarlo (crea lo que falte y se puede repetir; sin `--apply` solo enseña el plan):

```sh
CLOUDFLARE_API_TOKEN=… pnpm exec solea provision --apply
```

Comprueba la cuenta y el subdominio `workers.dev` (y ajusta `site`), crea la D1 y escribe su ID en `cloudflare.config.ts`, aplica las migraciones, crea el repositorio privado de GitHub (con `gh`), crea un token de Cloudflare solo para el CI y lo guarda como secreto `CLOUDFLARE_API_TOKEN`, y hace el primer push. El CI despliega: la KV se crea en el primer despliegue y el secreto `FORMS_GRANT_KEY` se genera en ese momento. Si el token que crea tokens es otro, va en `CLOUDFLARE_TOKEN_MANAGER`.

Otras órdenes de `solea`:

- `migrate [--local]`: migraciones D1 del paquete (tabla `sansolea_migrations`) y del proyecto (`db/migrations`).
- `deploy`: `check`, `build`, migraciones y `cf deploy` (lo ejecuta el CI).
- `lighthouse [URL…]`: Lighthouse sobre el sitio desplegado (mediana de 3 ejecuciones, mínimo 95; sin URLs, las toma del sitemap).
- `update [--check]`: reescribe los archivos que gestiona el paquete (el workflow y el bloque marcado de `AGENTS.md`).
- `eject`: copia el paquete a `vendor/sansolea` para que el proyecto no dependa de npm.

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

La integración añade una ruta bajo demanda en `/api/forms/` para que Astro genere siempre el Worker, aunque todas las páginas sean estáticas; si responde (501, `site_worker_missing`), la entrada no usa `createSiteWorker`.

En una página: `<Form id="contacto" />` (importado de `sansolea/astro/Form.astro`). El destinatario nunca llega al navegador.

El `<form>` se marca con `data-form="contacto"` (no con `id`, para no chocar con anclas de sección). `required`, `showIf` y `reqIf` se comprueban también en el servidor: un envío que no las cumple no se pierde, queda en revisión en el panel con el motivo «faltan campos obligatorios».

`/admin/` carga Sveltia CMS y necesita `public/admin/config.yml` del proyecto (colecciones, medios y backend de GitHub). Si la organización de GitHub tiene restricciones de acceso para aplicaciones OAuth, hay que aprobar la app del relay de inicio de sesión para poder guardar.

Si la entrada del Worker tiene más rutas, anota su tipo (`const worker: ExportedHandler<Env> = { … }`) en vez de usar `satisfies`. Con `satisfies`, el tipo `Env` que se deduce de `cloudflare.config.ts` queda circular y `astro check` lo da por `any`.

`cloudflare.config.ts`: bindings `FORMS_DB` (D1), `FORMS_FILES` (KV; sin ID se crea al desplegar), `MAIL_SEND` (`bindings.sendEmail()`), `MAIL_CLOUDFLARE` (`bindings.text('remitente@tu-dominio')`, dominio con Cloudflare Email Sending en la misma cuenta) y el secreto `FORMS_GRANT_KEY` (32 bytes en base64, para guardar cuentas de correo desde el panel). Migraciones: `solea migrate`.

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

`pnpm typecheck`, `pnpm test` (Vitest dentro de workerd y, para la CLI, `node --test`) y `pnpm build`. El CI crea además un proyecto desde la plantilla empaquetada y lo compila. Los README de [formularios](src/server/forms/README.md) y [correo](src/server/mail/README.md) conservan referencias al contexto original de SanSoul, de donde procede el backend.

Licencia MIT.
