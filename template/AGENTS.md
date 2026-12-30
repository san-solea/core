# @@title@@

Web en español con páginas Astro, blog y formulario de contacto. Se sirve desde Cloudflare Workers con D1. Este archivo pertenece al proyecto. Anota aquí el objetivo comercial, las excepciones y los límites acordados con el cliente.

## Abre solo la ruta de tu tarea

Ejecuta antes `pnpm install`: las guías del motor vienen en el paquete y no existen hasta entonces.

- cambiar un texto o una foto, añadir una página o un campo, publicar, «no se ha publicado» → node_modules/sansolea/docs/tareas.md
- contenido, marca o diseño → dna/index.md
- formularios, correo, CMS, SEO, despliegue → node_modules/sansolea/docs/index.md (tras eject: vendor/sansolea/docs/index.md)

Las páginas viven en `src/pages/`, el blog en `src/content/blog/` y los datos comunes en `src/site.ts`. Para cabecera y pie edita `src/layouts/Base.astro`; las etiquetas del menú están en `ui`, en `src/site.ts`. Los estilos son locales en `src/styles/global.css`. Define los campos y destinatarios en `src/forms.ts`.

## Medios

Guarda en Git solo lo que usa la web y conserva los originales pesados fuera del repositorio. Prepara cada foto con `pnpm exec solea photo original.jpg src/assets/nombre.webp`. Conserva los SVG de confianza. Optimiza PDF y vídeos antes de subirlos. Para vídeos largos, usa un enlace de YouTube. Atiende los avisos de `pnpm build` y comprueba la calidad en la página final. Los comandos de compresión están en `node_modules/sansolea/docs/cms.md` (tras eject: `vendor/sansolea/docs/cms.md`).

## Trabajo local y publicación

Usa pnpm 12.30.1, nunca npm ni npx; pnpm descarga el Node que hace falta (≥24.11). Ejecuta `pnpm install`, `pnpm db:migrate:local` y `pnpm dev` (se para con `pnpm exec astro dev stop`). Antes de entregar, pasa `pnpm check` y `pnpm build` y prueba la ruta afectada.

Tras publicar cambios de diseño, fotos o scripts, mide la velocidad con `pnpm exec solea lighthouse`: 95 como mínimo en móvil. La nota que vale es la de Google: automática con `PAGESPEED_API_KEY` o, sin clave ni cuenta, pegando la URL publicada en https://pagespeed.web.dev.

La web publicada es la de `site` en `astro.config.mjs`. Un push a `main` la publica con `.github/workflows/deploy.yml`, si Actions y sus secretos están configurados; comprueba después el cambio en esa dirección. Revisa el diff y confirma el destino antes de publicar. Sin autorización, limita las pruebas a local y evita envíos reales, cambios de DNS, migraciones remotas y despliegues. Mantén las claves fuera del repositorio.
