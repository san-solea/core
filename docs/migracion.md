# Migración desde la plantilla con bloques gestionados (hasta 0.5.1)

1. Guarda una revisión del proyecto e instala la versión candidata. Verifica qué versión resuelve el lockfile. Las instrucciones ya pertenecen al sitio, incluso si conservan los marcadores antiguos.
2. Ejecuta `pnpm exec solea update --check`. Solo compara el workflow. Si lo personalizaste, compara también con `template/.github/workflows/deploy.yml` del paquete y fusiona a mano. `update` sin esa opción lo reemplaza.
3. Para retirar los marcadores usa `node node_modules/sansolea/docs/migrar-agentes.mjs` en la raíz y revisa `git diff -- AGENTS.md`. Conserva el texto incluso dentro del bloque. Compara con `template/AGENTS.md`, incorpora las dos rutas de lectura y retira instrucciones obsoletas solo tras revisarlas. Copia únicamente los archivos ausentes de `template/dna/` y `template/CLAUDE.md`. Respeta los manuales existentes.
4. Si el sitio usaba otra tabla de migraciones, compara su historial y el esquema con los SQL instalados antes de usar `sansolea_migrations`. No reapliques migraciones ya ejecutadas. Prueba primero en local.

Tras `pnpm exec solea eject` usa `vendor/sansolea/` en las rutas anteriores. Ejecuta `pnpm install` para actualizar la copia instalada y vuelve a comprobar tipos y compilación.
