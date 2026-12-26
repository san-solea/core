# Dependencias

Cómo se actualizan el paquete, la plantilla y las webs sin romper ninguna.

## Regla

- **Parches y menores**, juntos en una ronda y probados. Una vez al mes basta.
- **Saltos mayores**, de uno en uno, en su propio commit y con un motivo: seguridad, fin de soporte o algo que haga falta. «Hay una nueva» no lo es.
- **Una semana de vida** como mínimo antes de adoptar una versión. Lo aplica pnpm con `minimumReleaseAge`, aquí y en la plantilla. Excepciones: un arreglo de seguridad, con su línea en `minimumReleaseAgeExclude` (se borra en la ronda siguiente), y `sansolea` en las webs, que sale de su propio CI.
- **Node**, siempre la LTS que admitan a la vez Astro y Cloudflare. Se cambia en el mismo commit en `engines`, `devEngines`, `@types/node` y los workflows, aquí y en la plantilla.
- **Astro y `@astrojs/cloudflare`** van juntos: un adaptador nuevo suele pedir un Astro nuevo.
- **TypeScript** puede ir por delante aquí. En la plantilla manda lo que admita `@astrojs/check`.
- **Sveltia CMS** se carga siempre en su última versión por CDN y no entra en las rondas.

## Seguridad

`pnpm audit --prod` dice qué paquetes con fallos se instalan, no si se pueden aprovechar. Compila y busca `node_modules/.pnpm/<paquete>@` en los `.map` de `.cloudflare/output/v1/workers/default/bundle` (el código minificado puede no conservar el nombre) y mira si toca el HTML:

- Llega al Worker o al HTML: se corrige ya, sin esperar la semana.
- Solo actúa al compilar, con archivos propios: espera a la ronda siguiente.
- Sin versión arreglada: anota el motivo y no fuerces con `overrides` una versión mayor que su dependiente no admite.

## Ronda

1. Rama propia. `pnpm outdated` y `pnpm audit`. Para subir lo menor, `pnpm update`; las versiones exactas (`typescript`, `@cloudflare/workers-types`, `packageManager`) se cambian a mano. `pnpm update` también sube el mínimo de Node en `devEngines`: devuélvelo a su valor, también en `pnpm-lock.yaml`.
2. En `template/package.json`, los rangos `^` ya resuelven a lo último al crear una web. Toca solo `packageManager` (y su mención en `template/AGENTS.md`), los saltos mayores y los mínimos que hagan falta.
3. `pnpm install --frozen-lockfile`, que es lo que hace el CI, `pnpm typecheck`, `pnpm test` y `pnpm build`.
4. `pnpm pack` y, con ese archivo, un proyecto nuevo desde la plantilla, la demo y una web real: `pnpm check` y `pnpm build`. Compara `.cloudflare/output` con lo que sale usando la versión publicada. Compila las webs de una en una, porque comparten el puerto 9229.
5. Publica el paquete solo si cambia algo de lo que lleva dentro.

## En una web

```sh
pnpm update sansolea astro @astrojs/cloudflare
pnpm check && pnpm build
```

Mientras el motor sea 0.x, `^0.9.0` no llega a 0.10: escribe el rango nuevo en `package.json`. Lee antes los pasos de la [migración](migracion.md) desde tu versión y revisa la web en una vista previa antes de publicarla.
