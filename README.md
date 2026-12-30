# sansolea

<img src="./brand/solea-logo.svg" alt="Soleá" width="260">

Para agentes en el proyecto, contenido, marca o diseño → `dna/index.md`. Formularios, correo, CMS, SEO y despliegue → [índice técnico](docs/index.md) en `node_modules/sansolea/docs/index.md` o, tras eject, `vendor/sansolea/docs/index.md`.

Sistema para crear sitios web con Astro en Cloudflare Workers y D1, pensado para trabajar con agentes de IA. Incluye base, formularios, correo, SEO/GEO, analítica, CLI con aprovisionamiento (también de agencia), espejo de Netlify y plantilla de proyecto. Demo en vivo: <https://sansolea-demo.seacomoseo.workers.dev> (código en [san-solea/demo](https://github.com/san-solea/demo)).

Requisitos: Node ≥ 24.11, pnpm, Astro 7 con `@astrojs/cloudflare` 15 y la CLI `cf`.

## Qué incluye

- `sansolea` (`sansolea/astro`): `defineSite` y `defineForm` (fuente única de cada formulario y de su manifiesto) y la integración `sansolea()` de Astro.
- `sansolea/astro/Form.astro`: formulario sin estilos impuestos, con validación, campos condicionales (`showIf`/`reqIf`), «al menos uno» (`requireOneOf`), archivos (compresión WebP y subida a KV) y reintento local.
- `sansolea/astro/worker`: `createSiteWorker({ forms })`, la entrada del Worker (`/api/forms/*`, `/api/mail/*` y el cron; el resto, a Astro).
- Paneles de administración inyectados por la integración: `/admin/forms/`, `/admin/mail/` y `/admin/` (Sveltia CMS con los paneles en su menú).
- `sansolea/astro/Analytics.astro`: analítica abierta (ver «Analítica»).
- `sansolea/astro/Seo.astro` y `schema`: `<head>` de SEO (title, description, canonical, Open Graph, hreflang, noindex, JSON-LD) y constructores de datos estructurados (`organization`, `webSite`, `breadcrumbs`, `article`, `faq`).
- Tras cada compilación la integración audita el HTML prerenderizado (falla el build si hay errores) y genera `sitemap.xml`, `robots.txt` y `llms.txt`.
- `sansolea/server`: el backend de formularios y correo (D1, KV, proveedores Cloudflare, Resend, SMTP y Gmail).
- `sansolea/shop`, `sansolea/shop/server` y `sansolea/shop/client`: tienda opcional con Stripe y base propia ([guía](docs/tienda.md)).

## Proyecto nuevo

```sh
pnpm dlx sansolea create mi-web --email hola@ejemplo.com --title "Mi web" --repo org/mi-web --account <ID de la cuenta de Cloudflare>
cd mi-web
pnpm db:migrate:local && pnpm dev
```

La plantilla trae Tailwind 4 con estilos de partida en `src/styles/global.css`, layout con `<Seo>`, inicio, contacto, blog editable desde `/admin/`, aviso legal y privacidad, 404, i18n de Astro preparado (español sin prefijo), `AGENTS.md` y `dna/` para el contexto de negocio y marca, y el workflow de despliegue.

Preparar recursos con el árbol Git limpio, tras revisar y confirmar los archivos del proyecto. Sin `--apply` solo se muestra el plan.

```sh
CLOUDFLARE_API_TOKEN=… pnpm exec solea provision --apply
```

Comprueba la cuenta y el subdominio `workers.dev` (y ajusta `site`), crea la D1 y escribe su ID en `cloudflare.config.ts`, aplica las migraciones, crea el repositorio privado de GitHub (con `gh`), crea un token de Cloudflare solo para el CI y lo guarda como secreto `CLOUDFLARE_API_TOKEN`. Registrar workers.dev requiere `--production --apply`.

**Publicación explícita.** Revisa el diff, confirma solo los archivos aprobados y comprueba el remoto. Con autorización, un push a `main` activa el workflow si Actions está habilitado. El CI despliega: la KV se crea en el primer despliegue y el secreto `FORMS_GRANT_KEY` se genera en ese momento. Si el token que crea tokens es otro, va en `CLOUDFLARE_TOKEN_MANAGER`.

Todos los pasos buscan antes de crear (por nombre o por ID), así que repetir nunca duplica. Lo que no se puede hacer solo queda en «A mano».

**Dominio propio** (`--domain ejemplo.es`, y `--alias viejo.ejemplo.es` para otros hosts de la zona; se guardan en `provision.json`). Sin `--production` solo comprueba y lo pendiente queda en «A mano», porque toca DNS. Con `--production --apply`: crea la zona si falta (y dice qué DNS poner en el registrador), apunta el host canónico al Worker, responde 301 desde el otro (`www` o sin `www`) y desde cada alias (registro AAAA `100::` con proxy y una única regla de redirección que conserva ruta y query) y, cuando el Worker ya responde en el dominio, cambia `site`. Solo con `--production --apply` y la zona en la cuenta, activa Cloudflare Email Sending en el dominio (si la zona ya tiene otro correo y no tiene `_dmarc`, antes crea uno con `p=none`) y añade `MAIL_SEND` y `MAIL_CLOUDFLARE` (`forms@dominio`); con `--verify-mails` manda la verificación de Cloudflare a los destinatarios de los formularios (en Workers Free solo esos reciben por Cloudflare; es un correo al cliente).

**Espejo de Netlify** (`--netlify sitio`, se guarda en `provision.json` como `netlify.site`): el mismo sitio estático en `sitio.netlify.app` (o en el dominio, si el DNS apunta a Netlify, p. ej. para clientes afectados por los bloqueos de Cloudflare en España), con `/api/*` reenviado al Worker con firma: formularios y paneles siguen viviendo solo en el Worker, que valida la firma (`SANSOUL_PROXY_SECRET`) y usa la IP real del visitante. El paso crea el sitio sin Git, guarda el token de Netlify como secreto `NETLIFY_AUTH_TOKEN` (de `NETLIFY_AUTH_TOKEN` en el entorno o de `netlify.secret` en la configuración de agencia, con `{site}` como comodín), genera la firma una sola vez en los dos lados (no se rota: para rotarla, borrar la variable en Netlify y repetir), la declara en `cloudflare.config.ts` y añade al workflow la recuperación programada. Después, el CI publica en cada push con `solea mirror`. Límites de Netlify:

- **Créditos**: el plan se lee de la API en cada ejecución. En el plan Free antiguo (sin créditos) se publica en cada push; en los planes con créditos (15 por publicación de 300 por equipo y ciclo), como mucho una vez por hora por sitio y 15 veces en 31 días sumando el equipo. Lo que se salta lo publica el siguiente push o la recuperación cada 6 horas, que solo publica un commit que el Worker ya ejecuta y espera si hay otro despliegue en marcha.
- **Adjuntos**: Netlify no deja pasar peticiones de más de 8 MiB: con espejo, `<Form>` limita cada archivo a 8 MiB.
- **Páginas bajo demanda** fuera de `/api/`: Netlify solo tiene lo prerenderizado. Añádelas a `netlify.proxy` (`"/ruta"` o `"/seccion/*"`) para que también vayan al Worker.
- **Orígenes**: con espejo, el Worker acepta también `https://<site de src/forms.ts>` y `https://sitio.netlify.app`.
- En Free la variable de la firma no se puede ocultar: la ve quien tenga acceso al sitio de Netlify. Netlify corta a los ~28 s si el Worker no responde.

**Agencia** (`--agency`): lo que una agencia añade con sus propias cuentas, configurado fuera del proyecto en `~/.config/solea/agency.json` (o `SOLEA_AGENCY`). Las credenciales son nombres de archivo en `secretsDir`, nunca valores, y si falta una sección, sus pasos se saltan. Pasos:

- `team`: owners de la organización de GitHub, miembros sin acceso por defecto, equipo de operación (admin) y del cliente (maintain; `--members`).
- `gitlab`: copia privada en GitLab con clave de despliegue propia (secreto `GL_DEPLOY_KEY` y variable `GITLAB_REPO`); el workflow la actualiza en cada publicación.
- `ga4`: con `--analytics agency` (por defecto) busca la propiedad del sitio en la cuenta de la agencia (por el ID de `src/site.ts` o por nombre) y solo la crea si no hay ninguna parecida; la deja con flujo web, retención de 14 meses, evento clave `contact`, dimensiones `id`/`label`/`type` y lectura para `--mails`, y escribe el ID en `src/site.ts`. Con `client` no crea nada (la propiedad es del cliente) y con `none` no hay analítica.
- `gsc`: propiedad de dominio en Search Console; la verificación por DNS y el sitemap, en producción.
- `drive`: notas y hoja de accesos del cliente (`--project "Nombre"`) desde las plantillas de la agencia, compartida con `--mails`.
- `gmail` y `shared-mail`: secretos del Worker para «Conectar Gmail» (cliente OAuth compartido) y la cuenta de respaldo (`MAIL_SHARED`, clave de Resend solo de envío). Necesitan el Worker: tras el primer despliegue, repetir.

`--only paso,paso` limita los pasos (ya no existe `publish`) y `--rotate` regenera el token de CI, la clave de GitLab y los secretos compartidos.

Otras órdenes de `solea`:

- `access [list|add|remove] <correo>`: quién entra en `/admin/` con Google o un código por correo, sin GitHub ([docs/cms.md](docs/cms.md#entrar-sin-github)).
- `migrate [--local]`: migraciones D1 del paquete (tabla `sansolea_migrations`) y del proyecto (`db/migrations`).
- `deploy`: `check`, `build`, migraciones y `cf deploy` (lo ejecuta el CI).
- `import-forms --from <ID de D1>`: histórico de formularios de la web anterior ([docs/formularios.md](docs/formularios.md#traer-el-histórico-de-la-web-anterior)).
- `mirror --rollback [--previous-site]`: Netlify vuelve a servir una publicación anterior ([docs/despliegue.md](docs/despliegue.md#dominio-servido-por-netlify)).
- `mirror [--catch-up]`: espejo de Netlify de lo ya compilado (lo ejecuta el CI tras `deploy`; `--catch-up`, desde una tarea programada propia, decide antes de compilar). Sin `netlify` en `provision.json` o sin token, no hace nada.
- `lighthouse [URL…] [--desktop]`: nota de PageSpeed Insights en móvil del sitio desplegado (mediana de 3, mínimo 95; sin URLs, las toma del sitemap). Necesita `PAGESPEED_API_KEY`; sin ella mide en local y da el enlace a la nota de Google ([velocidad](docs/despliegue.md#velocidad)).
- `update [--check]`: gestiona solo el workflow. Para sitios anteriores sigue la [migración](docs/migracion.md).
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

`astro.config.mjs`: `integrations: [sansolea()]` (con `csp`, [política de contenido](docs/despliegue.md#cabeceras-de-seguridad)) y `session: false` (evita una KV de sesiones).

`src/worker.ts`:

```ts
import forms from 'virtual:sansolea/forms'
import { createSiteWorker } from 'sansolea/astro/worker'

export default createSiteWorker({ forms })
```

La integración añade una ruta bajo demanda en `/api/forms/` para que Astro genere siempre el Worker, aunque todas las páginas sean estáticas; si responde (501, `site_worker_missing`), la entrada no usa `createSiteWorker`.

En una página: `<Form id="contacto" />` (importado de `sansolea/astro/Form.astro`). El destinatario nunca llega al navegador.

El `<form>` se marca con `data-form="contacto"` (no con `id`, para no chocar con anclas de sección). `required`, `showIf` y `reqIf` se comprueban también en el servidor: un envío que no las cumple no se pierde, queda en revisión en el panel con el motivo «faltan campos obligatorios». `requireOneOf: ['Teléfono', 'Email']` exige al menos uno; sin ninguno, el envío se rechaza y se le explica al visitante ([docs/formularios.md](docs/formularios.md)).

`/admin/` carga Sveltia CMS y necesita `public/admin/config.yml` del proyecto (colecciones, medios y backend de GitHub). Si un cambio guardado no se publica, explica en el propio CMS qué campo corregir y lo manda por correo ([docs/cms.md](docs/cms.md#si-un-cambio-no-se-publica)). Si la organización de GitHub tiene restricciones de acceso para aplicaciones OAuth, hay que aprobar la app del relay de inicio de sesión para poder guardar.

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

La auditoría (`sansolea({ seo: { … } })`) lee el HTML compilado y **falla el build** si falta `lang`, `<title>`, description, canonical (o apunta fuera del sitio o a una página que no existe), `<h1>` o `alt` en una imagen, si un enlace interno o un ancla está roto, si el hreflang no se referencia a sí mismo o no es recíproco, o si a los datos estructurados les falta algo que Google exige (reglas en [docs/seo.md](docs/seo.md)). Avisos (no rompen): título o description largos o repetidos, varios `<h1>`, faltan Open Graph o datos estructurados recomendados. Opciones: `audit: 'error' | 'warn' | false`, `ignoreLinks` (prefijos de rutas que no son páginas prerenderizadas), `sitemapExtra` (páginas dinámicas para el sitemap), `schemaOmit` (datos recomendados que el proyecto no tiene, con el motivo), `robots`, `llms` (`name`, `summary`, `sections: { blog: 'Artículos' }`, `legalPaths` para rutas legales adicionales). `robots.txt` deja entrar a todos los rastreadores, también los de IA, salvo `/admin/` y `/api/`. Si `public/` trae su propio `sitemap.xml`, `robots.txt` o `llms.txt`, se respeta. Con `seo: false` se desactiva todo.

## Analítica

En el `<head>`, `<Analytics {...analytics} />` con `analytics` de `src/site.ts`: `ga4` (ID de medición `G-…`) y/o `custom` (el HTML de cualquier otro sistema). Vacío, sin analítica. Solo en producción y, en GA4, solo en el dominio de `site` (`domain` indica otros; `false`, todos): una vista previa no mide. `custom` se inserta tal cual en cualquier dirección. GA4 se carga cuando la página queda libre y no para bots.

Eventos de contacto: clics en enlaces de teléfono, WhatsApp, correo y mapas, elementos con `data-track` (`data-track="cita"` cambia el nombre; `"none"` lo silencia, también puesto en un contenedor) y formularios enviados. Cada uno llega a GA4 (`contact`, con `id` de la sección, `type` y `label`) y se emite como `sansolea:track` en `document`, de modo que cualquier otro sistema lo recoge con un `addEventListener`.

## Desarrollo

`pnpm typecheck`, `pnpm test` (Vitest dentro de workerd y, para la CLI, `node --test`) y `pnpm build`. El CI crea además un proyecto desde la plantilla empaquetada y lo compila. Consulta [formularios](docs/formularios.md) y [correo](docs/correo.md).

Licencia MIT.
