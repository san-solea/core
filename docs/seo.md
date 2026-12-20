# SEO

Consulta la fila de la URL en `dna/seo.md`. Define título y descripción en la página, imagen y nombre comunes en `src/site.ts` y URL base en `astro.config.mjs`. El layout usa `Seo` y añade el nombre al título cuando es distinto. Genera datos estructurados con `schema` solo para hechos visibles y comprobados.

Ejecuta `pnpm build`. Revisa HTML, enlaces, canonical, idiomas, H1, textos alternativos, JSON-LD, sitemap, robots.txt y llms.txt. El auditor avisa si el título supera 70 caracteres o la descripción queda por debajo de 50 o supera 175. Distingue avisos de errores de compilación.

Decide la indexación de legales por sitio. Conserva rutas existentes o redirígelas y comprueba destino, parámetros y ausencia de bucles. Si el canonical apunta fuera del sitio, revisa primero `site`.
