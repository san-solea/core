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
pnpm exec solea upgrade
```

Con el árbol limpio, sube el motor a la última versión, actualiza `deploy.yml` si nadie lo ha cambiado, compila antes y después y dice qué páginas, estilos o archivos publicados cambian y qué pasos de la [migración](migracion.md) son a mano. No confirma ni publica. Si la versión nueva no compila, deja la web como estaba. Una web anterior a la 0.15.0 aún no tiene la orden: `pnpm --package=sansolea@latest dlx solea upgrade`.

- **Lo que ha tocado el cliente no se pisa:** solo se escriben `package.json`, `pnpm-lock.yaml` y `deploy.yml`, este si sigue siendo el del motor.
- **Quedarse en una versión:** `"solea": { "upgrade": false }` en `package.json`. Con [`eject`](migracion.md), el motor es del proyecto y se actualiza a mano.
- **Volver atrás después de publicar:** `git revert` del commit y push. Las migraciones de la D1 no se deshacen; solo añaden, y la versión anterior funciona con ellas.

Para el resto de paquetes, `pnpm update astro @astrojs/cloudflare`, `pnpm check` y `pnpm build`.

## Al publicar una versión del motor

- Cada novedad que afecte a una web lleva su línea «Desde X.Y.Z:» en [migración](migracion.md). Si obliga a tocar la web, «Desde X.Y.Z (a mano):»: esas webs no se actualizan solas.
- Una migración de la D1 solo añade tablas o columnas: la versión anterior tiene que seguir funcionando.
