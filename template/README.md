# @@title@@

Web en [Astro](https://astro.build) sobre Cloudflare Workers con [sansolea](https://github.com/san-solea/core): formularios, correo, CMS y SEO.

- Desarrollo: `pnpm install`, `pnpm db:migrate:local` y `pnpm dev`.
- Publicación: con Actions y secretos configurados, cada push a `main` compila, comprueba y despliega (`.github/workflows/deploy.yml`).
- Edición de contenidos: `/admin/` (blog e imágenes); formularios recibidos en `/admin/forms/`.
- Instrucciones para agentes: [AGENTS.md](AGENTS.md). Contexto de negocio y marca: [dna/](dna/index.md).
- Formularios, correo, CMS, SEO y despliegue → `node_modules/sansolea/docs/index.md` (tras eject, `vendor/sansolea/docs/index.md`).
