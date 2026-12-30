# Tareas habituales

Para quien cambia la web de un cliente sin conocer Soleá. Cada tarea dice dónde se toca, cómo se comprueba y qué suele fallar.

## Antes de empezar

1. `git pull` y `pnpm install`. Usa siempre pnpm: `npm` y `npx` fallan aquí. Si tu Node es otro, pnpm descarga el que pide el proyecto y no hay que hacer nada.
2. `pnpm build`. Así sabes qué avisos ya estaban. Los **avisos** (`WARN`) no impiden publicar; los **errores** sí. No hace falta arreglar avisos que no son de tu cambio: díselo al cliente si importan.

## Ver el cambio sin publicarlo

`pnpm dev` mientras trabajas; `pnpm build && pnpm preview` para ver el resultado final. Los dos imprimen la dirección local y, si los lanza un agente, pueden quedarse en segundo plano: se paran con `pnpm exec astro dev stop` y `pnpm exec astro preview stop`. Antes de la primera vez, `pnpm db:migrate:local`. El HTML compilado queda en `.cloudflare/output/v1/workers/default/assets/`. Sin navegador, pide las páginas con `curl` a la dirección local y di que falta mirarlo.

Guarda el cambio en un commit solo cuando te digan que vale, o en una rama: **un push a `main` publica**.

## Cambiar un texto o un dato

Busca la frase en `src/` con `grep -rn`. Los textos de cada página están en `src/pages/`; los del blog, en `src/content/` (el cuerpo no repite el título con `#`: ya sale de la cabecera); el nombre del negocio, el pie, las redes, los datos legales y las etiquetas del menú, en `src/site.ts`. Un dato que se repite (horario, teléfono, precio) puede estar en varios sitios: cámbialo en todos, también en los datos estructurados (`schema`). Sigue la voz de `dna/copy.md`.

## Añadir una página

1. Crea `src/pages/<ruta>.astro` copiando la estructura de otra: `<Base title="…" description="…">` y un solo `<h1>`. La dirección será `/<ruta>/`, con barra final. Título de hasta 70 caracteres y descripción de 70 a 160, distintos de los de otras páginas.
2. Enlázala desde el menú (`nav` en `src/layouts/Base.astro`; su etiqueta, en `ui` de `src/site.ts`) o desde otra página. Una página sin enlaces da aviso y Google no la encuentra.
3. Añade su fila en `dna/seo.md`.
4. No inventes precios, plazos ni datos del negocio: lo que falte, se pregunta.

## Cambiar o añadir una foto

```sh
pnpm exec solea photo ~/Descargas/original.jpg src/assets/portada.webp
```

La gira, la reduce a 2048 px, la pasa a WebP y le quita los datos de la cámara. No necesita ningún programa más. Mira qué se ve en la foto antes de escribir su `alt`.

- En `src/assets/`, se importa y se pinta con `<Image>` de `astro:assets`, que hace las versiones para móvil. Es lo normal.
- En `public/uploads/`, las que se eligen desde el panel.
- Borra la anterior si nadie más la usa (`grep -rn nombre src public`). El original pesado no va al repositorio.

Vídeos, PDF y límites: [CMS](cms.md#medios-y-tamaño-de-los-archivos).

## Añadir un campo a un formulario

Solo en `src/forms.ts`: la página y el servidor salen de ahí. Tipos, campos que dependen de otro y cómo ver lo recibido en local: [formularios](formularios.md#campos). Si pides un dato personal nuevo (teléfono, fecha de nacimiento), añádelo a la política de privacidad.

## Publicar y comprobar que ha salido

1. Con permiso para publicar, `git pull` en `main` y, si trabajaste en una rama, únela. `git status` limpio y `git log origin/main..main`: tiene que salir solo tu cambio.
2. `pnpm check` y `pnpm build` sin errores, ya con todo unido: es lo que se va a publicar. Apunta el commit (`sha=$(git rev-parse HEAD)`) y haz `git push origin main` (si lo rechaza, alguien ha subido algo: vuelve al paso 1); saca también lo que el cliente haya guardado en el panel sin publicar, así que avísale si `git log` de `origin/main` muestra guardados `[skip ci]` recientes. GitHub Actions compila y publica en 1 o 2 minutos.
3. Compruébalo en la dirección pública (`site` en `astro.config.mjs`): busca el texto nuevo. El push por sí solo no lo demuestra. `gh run list --workflow deploy.yml --commit $sha` dice cómo ha terminado la de tu commit; sin `gh`, está en la pestaña «Actions» del repositorio.

`pnpm exec solea doctor` dice si a la web le falta algo: motor, panel, correo, copia, última publicación.

## No se ha publicado

La web sigue como estaba: un fallo nunca la deja a medias. Busca la causa en este orden:

1. **El final del registro.** GitHub → «Actions» → la ejecución en rojo → el paso en rojo. Si el fallo es del contenido, termina con «solea: no se ha publicado…» y dice qué entrada, qué campo y cómo se corrige. Lo mismo sale en `/admin/` y en el correo.
2. **Sin acceso a GitHub**, repítelo en tu máquina con el mismo commit: `pnpm install --frozen-lockfile`, `pnpm check` y `pnpm build`. Corrige y repite: la compilación se para en el primer error y puede haber más.

| Lo que dice | Qué es |
|---|---|
| `InvalidContentEntryDataError` y un campo | La cabecera de una entrada no cumple `src/content.config.ts`. Las fechas van como `2026-12-28` |
| `enlace roto «/…/»` | Se enlaza una página que no existe |
| `falta meta description`, `falta <h1>`, `imagen(es) sin alt` | Lo que dice, en esa página |
| `ERR_PNPM_OUTDATED_LOCKFILE` | `package.json` cambió sin su lockfile: `pnpm install` y confirma `pnpm-lock.yaml` |
| `Authentication error`, `CLOUDFLARE_API_TOKEN`, `HTTP 403` | El permiso de publicar ha caducado o falta. No es del cambio: avisa a quien mantiene la web |
| La ejecución no arranca o dice `billing`, `spending limit` | GitHub sin minutos. Avisa a quien mantiene la web; se puede publicar con `pnpm run deploy` |

Desde el panel, un enlace roto o un título largo se avisan pero no frenan la publicación. En un push, sí.

## Subir la versión del motor

`pnpm exec solea upgrade` la sube, compila y dice qué cambia. Si no compila, lo deja como estaba. Detalles: [dependencias](dependencias.md#en-una-web).
