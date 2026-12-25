# @@title@@

Web en español con páginas Astro, blog y formulario de contacto. Se sirve desde Cloudflare Workers con D1. Este archivo pertenece al proyecto. Anota aquí el objetivo comercial, las excepciones y los límites acordados con el cliente.

## Abre solo la ruta de tu tarea

- contenido, marca o diseño → dna/index.md
- formularios, correo, CMS, SEO, despliegue → node_modules/sansolea/docs/index.md (tras eject: vendor/sansolea/docs/index.md)

Las páginas viven en `src/pages/`, el blog en `src/content/blog/` y los datos comunes en `src/site.ts`. Para cabecera y pie edita `src/layouts/Base.astro`. Los estilos son locales en `src/styles/global.css`. Define los campos y destinatarios en `src/forms.ts`.

## Trabajo local y publicación

Usa Node ≥24.11 y pnpm 12.25.1. Ejecuta `pnpm install`, `pnpm db:migrate:local` y `pnpm dev`. Antes de entregar, pasa `pnpm check` y `pnpm build` y prueba la ruta afectada.

Tras publicar cambios visuales, mide la velocidad con `pnpm exec solea lighthouse`: 95 como mínimo en móvil. La nota que vale es la de Google: automática con `PAGESPEED_API_KEY` o, sin clave ni cuenta, pegando la URL publicada en https://pagespeed.web.dev.

Con Actions y secretos configurados, un push a `main` activa `.github/workflows/deploy.yml`. Revisa el diff y confirma el destino antes de publicar. Sin autorización, limita las pruebas a local y evita envíos reales, cambios de DNS, migraciones remotas y despliegues. Mantén las claves fuera del repositorio.
