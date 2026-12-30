# CMS y paneles

El blog vive en `src/content/blog/`. Mantén los campos, tipos y fechas de `src/content.config.ts` alineados con `public/admin/config.yml`. Los medios de `public/uploads/` son públicos. Comprueba la portada del blog y la página del artículo tras compilar.

Sveltia en `/admin/` necesita el repositorio y la rama correctos, el relay de autenticación autorizado y permiso de escritura. Prueba ediciones en una rama aislada con destino revisado.

## Medios y tamaño de los archivos

- Para quien edita contenidos, la biblioteca de Sveltia permite abrir las carpetas del sitio. En móvil, entra desde «Recursos» en la barra inferior. Dentro de una carpeta de medios con ruta fija, pulsa «Nueva carpeta» en la barra de herramientas. Git conserva una carpeta vacía con `.gitkeep`. Para quien solo usa Formularios, Correo o Pedidos, deja el panel sin editor ni biblioteca. Activa la edición cuando haya una necesidad concreta de mantener contenido. [Biblioteca de Sveltia](https://sveltiacms.app/docs/ui/asset-library) · [Carpetas](https://sveltiacms.app/docs/ui/asset-library/folders).
- La plantilla convierte fotos a WebP con calidad 85 y un máximo de 2048 px por lado. Astro puede derivar AVIF en los componentes que lo piden. Los SVG quedan intactos al usar Git directamente. El puente impide que el papel `editor` los suba. Sveltia conserva las animaciones GIF, PNG y WebP sin transformarlas. [Transformaciones de Sveltia](https://sveltiacms.app/docs/media/features#image-optimization).
- Sveltia rechaza y avisa si un archivo supera **25 MB (25 000 000 bytes)** tras las transformaciones. GitHub también puede rechazar peticiones grandes al guardar. Sveltia solo transforma imágenes, así que compacta los PDF y recodifica los vídeos antes de subirlos. Para vídeos largos, enlaza a YouTube o insértalos en una página que admita ese formato. Workers Free admite **25 MiB (26 214 400 bytes)** por archivo estático y 20 000 archivos por versión del Worker. [Límites de Sveltia](https://sveltiacms.app/docs/media/features#file-size-limits) · [Límites de Workers](https://developers.cloudflare.com/workers/platform/limits/#static-assets).
- Conserva originales, brutos y duplicados fuera del repositorio. `pnpm build` y `solea deploy` avisan si una imagen raster de `srcDir` o `publicDir` pasa de **1 MB**, un PDF de **5 MB** o un vídeo de **10 MB**. También avisan si cualquier archivo estático compilado supera el límite de Workers. El aviso incluye una forma de reducir el peso.

Para las fotos basta el motor; los PDF y los vídeos necesitan Ghostscript y FFmpeg. Revisa el aspecto, las referencias y la legibilidad del archivo final antes de reemplazarlo. Para una animación, usa una herramienta que conserve sus fotogramas o pásala a vídeo.

```bash
pnpm exec solea photo entrada.jpg foto.webp
gs -sDEVICE=pdfwrite -dPDFSETTINGS=/ebook -o ligero.pdf entrada.pdf
ffmpeg -i entrada.mov -c:v libx264 -pix_fmt yuv420p -crf 24 -c:a aac -movflags +faststart ligero.mp4
```

Mantén los medios en Git normal. Git LFS añade descargas de objetos al clonar e instalar, y el backend GitHub de Sveltia carece de soporte LFS. El puente de Soleá usa ese backend y la copia actual a GitLab solo replica las referencias y objetos Git. La posibilidad de usar LFS en GitLab directamente no resuelve esos dos recorridos. [Backends de Sveltia](https://sveltiacms.app/docs/backends/supported) · [Git LFS en GitLab](https://docs.gitlab.com/topics/git/lfs/).

## Entrar sin GitHub

Quien edita la web o solo atiende los formularios puede entrar en `/admin/` con un código que le llega por correo o con su cuenta de Google. GitHub sigue valiendo para quien ya lo usa. Es opcional por sitio:

1. `access: true` en `defineSite` (`src/forms.ts`). `config.yml` necesita carpetas concretas en `folder`, `file` y `media_folder`: son lo único que se podrá escribir.
2. Con qué se escribe en GitHub, declarado en `cloudflare.config.ts`:
   - **Una agencia con varias webs:** `CMS_TOKEN_URL` (`bindings.text()`) y `CMS_TOKEN_KEY` (`bindings.secret()`). El Worker de la agencia le da un token de una hora que solo alcanza este repositorio. Se monta una vez: `workers/access/README.md` en el repositorio del motor.
   - **Una sola web:** un token de GitHub en `CMS_GITHUB_TOKEN` (`bindings.secret()`), limitado a este repositorio, con `Contents: write` y `Actions: read`. No uses uno que alcance otros: quien administre la cuenta de Cloudflare de la web podría leerlo.
3. Publica (trae la migración `0014_access.sql`) y da de alta a cada persona:

```bash
solea access add ana@ejemplo.com --name Ana          # todo el panel
solea access add luis@ejemplo.com --role forms       # solo ver y atender los formularios
solea access remove ana@ejemplo.com                  # deja de entrar al momento
solea access list
```

- **Código por correo:** sale con la cuenta de `/admin/mail/` (se puede elegir otra para «Códigos para entrar en el panel»). En el plan Free de Cloudflare solo llega a direcciones verificadas en la cuenta: verifica la de cada persona o usa otra cuenta de envío.
- **Google:** con el Worker de la agencia, `ACCESS_GOOGLE_CLIENT_ID` y `ACCESS_GOOGLE_REDIRECT` (`bindings.text()`, `https://<worker de la agencia>/api/access/google/relay`), además de `CMS_TOKEN_KEY`; el secreto del cliente solo lo tiene ese Worker. Con un cliente de la propia web, `ACCESS_GOOGLE_CLIENT_ID` y `ACCESS_GOOGLE_CLIENT_SECRET`, sin `ACCESS_GOOGLE_REDIRECT`. Sin ninguno usa los de «Conectar Gmail» (`FORMS_GOOGLE_*`), si no llevan `FORMS_GOOGLE_REDIRECT`. No pongas ahí el cliente de entrar: un Gmail ya conectado dejaría de enviar, porque su permiso solo vale con el cliente que lo pidió. La dirección de vuelta es la misma para los dos y hace falta `FORMS_GRANT_KEY`. Solo entran así las cuentas de Gmail y Workspace; una dirección de otro proveedor entra con código, porque Google no sabe si su buzón sigue siendo de la misma persona.
- **`forms`** ve los envíos, los etiqueta, los anota y da por buenos los que están en revisión. No borra, no descarta, no ve el correo ni el CMS.
- **`editor`** tiene todo el panel, pero solo escribe en las carpetas y archivos de `config.yml`, nunca código, workflows ni esa configuración. Tampoco SVG ni XML, que pueden llevar un script: el logotipo lo sube quien mantiene la web. Una colección en MDX o HTML no compila con `access`.
- **Tú también sin GitHub:** el HTML que se escriba en una entrada Markdown se publica tal cual, y un script ahí podría leer la sesión de quien abra esa página con el panel iniciado. En estos sitios entra con tu correo: así en el navegador nunca hay un token de GitHub que alcance otros repositorios.

El navegador recibe una sesión de este sitio (30 días, en la D1 solo su hash), nunca un token de GitHub: Sveltia habla con `/api/cms/`, que reenvía a GitHub lo que necesita de este repositorio y rechaza lo demás. Los commits salen a nombre del token; quién guardó cada uno queda en la tabla `admin_commits`, y a esa persona le llega el aviso si su cambio no se publica. Los correos de las personas no se escriben en el repositorio.

Si Sveltia empieza a pedir algo nuevo a GitHub, el puente responde `cms_forbidden`: revisa `src/server/access/cms.ts` y `graphql.ts` del paquete. Entrar con GitHub no pasa por ahí.

## Con edición o sin ella

La mayoría de los clientes no edita la web desde el panel. Ofrece edición **solo a quien la pida o cuando lo decida quien mantiene la web**, y solo de lo que vaya a cambiar (artículos, eventos, productos), con lo que pide [el apartado siguiente](#que-el-cliente-no-pueda-romper-nada).

Para los demás, quita `collections` (y `singletons`) de `public/admin/config.yml` y deja `backend`. `/admin/` enseña entonces una barra con Formularios, Correo y Ayuda, sin CMS. Se entra igual y con las mismas personas. Con `access`, el puente con GitHub queda cerrado y no hacen falta `CMS_TOKEN_*` ni `CMS_GITHUB_TOKEN`. Para ofrecer edición más adelante, añade las colecciones y esos secretos. El cambio se aplica al compilar; en `pnpm dev`, al reiniciar.

Sin `access` ni `base_url` en `backend`, nadie puede entrar. La plantilla usa el de la agencia (`workers/access/README.md` en el repositorio del motor), que solo atiende a las webs dadas de alta: con otro dominio, monta el tuyo. Su acceso caduca a las 8 horas; el CMS lo renueva solo, y este panel sin CMS pide entrar otra vez.

## Logo

El panel nunca enseña el logo de Sveltia. No hay que configurar nada si la web tiene favicon:

| Dónde | Qué se usa, por orden |
|---|---|
| Esquina superior izquierda y pestaña del navegador | `logo.src` de `config.yml` · `public/admin/icon.svg` o `.png` · `public/favicon.svg` · `favicon.png` · `apple-touch-icon.png` · `favicon.ico` |
| Pantalla de entrada, en grande | `public/admin/logo.svg`, `.png` o `.webp` · el anterior, si es SVG o mide 128 px o más · ninguno |

- Al compilar se avisa si falta el logo, si es pequeño para la entrada o si no se distingue sobre fondo claro u oscuro. En ese caso va sobre una placa del color contrario. Un SVG que cambia con `prefers-color-scheme` se usa tal cual.
- `public/admin/logo.*` sirve para el logotipo completo, con el nombre. El icono pequeño debe ser cuadrado.
- El título de la entrada, también con Google o código, es «Admin» y, debajo, el nombre del proyecto: `panel.name` en `src/forms.ts`; si no está, `nombre` o `name` de `site` en `src/site.ts`; si tampoco, el dominio. `app_title` en `config.yml` cambia el título entero.
- La entrada no enseña «Con la tecnología de Sveltia CMS».

## Ayuda

Antes de entrar hay un botón «Ayuda» abajo a la derecha; después, un icono «?» junto a Correo y Formularios (`/admin/help/`). El texto sale de la configuración: las formas de entrar que funcionan, guardar y publicar si hay contenido editable, y solo los paneles que existen y que esa persona puede usar. No se escribe por web. Lo único que se añade, si se quiere, va en `src/forms.ts`:

```ts
panel: {
  contact: 'ayuda@agencia.com',              // o un enlace https: o tel:
  video: 'https://ejemplo.com/video-panel',
  links: [{ label: 'Hoja con los accesos', url: 'https://docs.google.com/…' }]
}
```

`contact` y `video` son **públicos**: se ven sin entrar. `links` se guarda solo en el Worker, que se lo da a quien tiene todo el panel después de entrar. No pongas claves en ninguno.

## Que el cliente no pueda romper nada

Quien edita en el CMS no ve la consola ni puede arreglar una plantilla. Al crear o cambiar una colección:

- Todo lo que acepte el CMS debe compilar. Lo obligatorio en `src/content.config.ts` lo es también en `config.yml`, y lo opcional tiene alternativa en la plantilla (imagen común, organización como autora).
- Limita en el campo, con `hint` que diga por qué: `minlength` y `maxlength` (título ≤ 70 y descripción de 70 a 160), `pattern` con su mensaje, `select` o `relation` en vez de texto libre, `number` con `min` y `max`, `datetime` para fechas.
- Si un campo alimenta datos estructurados, lo que Google exige es obligatorio (precio, disponibilidad, lugar y fecha del evento). Lo recomendado queda opcional y su `hint` dice qué se pierde. No ofrezcas campos para valoraciones sin reseñas reales.
- Las imágenes que pasan por `astro:assets` (`import.meta.glob`, `image()`) detienen la publicación si el archivo falta o su formato no está en el patrón. El panel convierte a WebP lo que se sube: el patrón admite `jpg`, `jpeg`, `png`, `webp` y `avif`, y el campo lleva `choose_url: false` y el mismo `accept`. Un campo de texto donde escribir el nombre de un archivo no vale: quien edita no puede subirlo.
- `min: 1` en las listas de un JSON que lee una página: vacía, cambia el tipo y `astro check` falla.
- El contenido no lleva H1: sin `heading-one` en `buttons`.
- Pruébalo con una entrada que solo tenga lo obligatorio y otra con todos los campos al límite. `pnpm build` debe pasar sin errores ni avisos nuevos.

Con `skip_ci: true` en `backend`, «Guardar» deja el cambio en el repositorio con `[skip ci]` y no publica. «Guardar y publicar» y el botón «Publicar cambios» publican todo lo guardado hasta ese momento, también lo de otras personas: guardar sin publicar no es un borrador privado. Borrar una entrada publica siempre. El botón manda a GitHub el evento `sveltia-cms-publish`, que atiende `deploy.yml`. Un sitio anterior necesita `solea update` y añadir esa línea a su `config.yml`.

`commit_messages` termina cada guardado en `[cms]`. En el CI, si el último commit lleva esa marca, los errores de SEO y de datos estructurados se avisan y la web se publica. Lo que impide compilar sigue sin publicarse. Cualquier otro commit, y toda compilación fuera del CI, conserva el bloqueo. Un sitio anterior necesita copiar ese bloque de la plantilla en su `config.yml`; `seo.audit` en `astro.config.mjs` fija un modo único para todos los casos.

## Reglas entre varios campos

Lo que depende de un solo campo se limita en `config.yml` (arriba): `required`, `pattern`, `min`, `unique` (no vale dentro de listas ni en colecciones de archivos) o `condition`, que esconde un campo según otro. Ojo con `condition`: al guardar una entrada, borra lo que tenga escrito un campo escondido.

Lo que depende de varios campos se comprueba al guardar, con el mensaje en el propio campo. El paquete trae una regla, sin configurar nada: una fecha de modificación no puede ser anterior a la de publicación, ni la de fin a la de inicio. La aplica a los campos `datetime` que se llamen `updated`, `actualizado`, `modified` o `lastmod` junto a `date`, `fecha`, `published` o `publicado`; y `end`, `fin`, `end_date` o `fecha_fin` junto a `start`, `inicio`, `start_date`, `fecha_inicio`, `date` o `fecha`, también dentro de una lista.

Las del sitio van en `src/cms.ts` (opcional):

```ts
import type { CmsRule } from 'sansolea/astro'

export default [
  {
    collection: 'agenda',               // sin ella, todas; en una de archivos, también `file`
    check: ({ data }) => data.precio && !data.moneda ? { moneda: 'Hay un precio: elige su moneda.' } : null
  },
  {
    collection: 'agenda',
    warn: true,                         // deja guardar; se avisa al publicar
    check: ({ data }) => data.cartel && !data.cartelAlt ? { cartelAlt: 'Describe el cartel en una frase.' } : null
  }
] satisfies CmsRule[]
```

- **Sin `warn` se bloquea el guardado:** solo para lo que impediría compilar. Lo demás, con `warn`, o déjalo a la auditoría, que ya avisa.
- La clave es la ruta del campo (`precio`, `sesiones.0.fin`); el mensaje dice qué pasa y cómo se arregla. Un texto suelto se refiere a toda la entrada. Una clave que no está en `config.yml` bloquearía sin que nadie pueda corregirlo.
- Comprueba que el valor existe: un campo opcional puede faltar. Una regla que falla se ignora y queda en la consola. No puede ser asíncrona.
- Una imagen recién añadida llega como `blob:`: no mires su nombre ni su formato.
- `solea deploy` ejecuta las mismas reglas sobre todo el contenido y las explica igual en el panel, porque el CMS no las pasa al editar en bloque, al volver a guardar todo ni al actualizar referencias. Para que las lea, `src/cms.ts` solo puede importar tipos o archivos con su extensión. No detienen la publicación: si la plantilla no soporta ese dato, exígelo también en `src/content.config.ts`.

## Publicar y retirar por fecha

Una entrada con fecha futura sale sola ese día, y otra se retira sola. Es opcional por sitio y por colección: **ofrécelo solo a quien lo pida**.

1. En `astro.config.mjs`, qué fecha cuenta en cada colección (el mismo nombre en `src/content.config.ts` y en `config.yml`):

```js
sansolea({
  schedule: {
    collections: {
      blog: { publish: 'date', retire: 'retire_on' },         // la fecha de la entrada la programa
      servicios: { publish: 'publish_on', retire: 'retire_on' }, // páginas sin fecha: un campo solo para esto
      agenda: { retire: 'retire_on', page: '/agenda/{id}/', redirect: '/agenda/' } // eventos: su fecha no los programa
    }
  }
})
```

2. En `src/content.config.ts`, envuelve el cargador de esas colecciones: `loader: scheduled(glob({ … }))`, con `import { scheduled } from 'sansolea/astro/schedule'`. Si falta, la compilación se detiene. Solo vale con `glob()` y un archivo YAML, JSON o Markdown por entrada. Si la colección ya tiene borradores, declara su campo booleano (`draft: 'borrador'`) para omitir sus fechas. El filtro de borradores de la web sigue siendo el que decide si se ven.
3. En `config.yml`, los campos. El de la entrada, con hora si el cliente la quiere elegir:

```yaml
- { name: date, label: Fecha, widget: datetime, date_format: YYYY-MM-DD, time_format: 'HH:mm', format: 'YYYY-MM-DD HH:mm', hint: 'Hora de España. Si es futura, la entrada sale sola ese día.' }
- { name: retire_on, label: Retirar el, widget: datetime, required: false, date_format: YYYY-MM-DD, time_format: 'HH:mm', format: 'YYYY-MM-DD HH:mm', hint: 'Opcional. Ese día deja de verse en la web; aquí se conserva.' }
```

4. En `cloudflare.config.ts`, el cron cada cinco minutos (`'*/5 * * * *'`, el mismo `triggers.scheduled` que ya hay, no otro) y con qué se pide la publicación: `CMS_TOKEN_URL` y `CMS_TOKEN_KEY`, o `CMS_GITHUB_TOKEN`, los de [entrar sin GitHub](#entrar-sin-github), aunque no uses `access`. Crea el secreto antes de publicar.
5. Publica y comprueba con `solea doctor`.

**Qué hace.** Lo que aún no toca y lo retirado no están en la colección al compilar: no salen en páginas, listados, sitemap, RSS, `llms.txt` ni buscador, siempre que salgan de `getCollection()`. En `pnpm dev` se ve todo. Una plantilla que use `reference()` o `getEntry()` debe admitir que la otra entrada no esté, y una portada con «lo último», que la lista venga vacía.

**Las horas** son las de España, con su cambio de hora; otra zona, en `schedule.timeZone`. Sin hora, el día empieza a las 0:00, también en «Retirar el». Una fecha con zona (`Z`, `+02:00`) se respeta. En el cambio de marzo, las 2:30 pasan a ser las 3:30; en el de octubre, cuentan las primeras.

**Al llegar la hora**, el próximo cron del Worker pide a GitHub la misma publicación que el botón «Publicar cambios». La espera normal es de hasta cinco minutos para el cron, más la cola y la compilación. Se agrupan las fechas que hayan llegado desde la última compilación. Como ese botón, publica **todo lo guardado**, también lo que alguien dejó con «Guardar» sin publicar. Una fecha recién guardada empieza a contar cuando una compilación instala ese calendario en el Worker. Cada petición aceptada inicia una ejecución de Actions.

**Si falla**, la web se queda como estaba. El Worker reintenta a los 15 minutos, a la hora, a las 4 y a las 16 horas y luego una vez al día. Mantenimiento recibe un aviso tras dos rechazos seguidos o si persiste al tercer intento. El fallo de compilación también sigue el [aviso habitual del CMS](#si-un-cambio-no-se-publica).

**Al retirar**, la dirección responde 404. Para llevarla a otra página, pon `page` con su dirección (`{id}` es el identificador de Astro) y `redirect`, o `redirectField` con el nombre de un campo para que cada entrada elija la suya (vacío: `redirect`). Es una redirección 302, porque la entrada vuelve si se le cambia la fecha. El archivo sigue en el repositorio y en el CMS. Usa como destino la URL final. El espejo de Netlify puede ir por detrás del Worker por su límite de una publicación por hora o por su cupo. Si el espejo se aplaza en una compilación que pidió el cron por fecha, mantenimiento recibe un aviso. Al reabrirse el cupo, `solea mirror --catch-up` recupera la edición del Worker. Los enlaces a una página retirada sin redirección pasan a estar rotos y el panel los avisa.

**En el panel**, al guardar y al abrir la entrada pone «Se publicará el…» o «Se retirará el…», y en los listados, cuántas tienen fecha. El CMS no deja retirar antes de publicar.

No es un secreto: las imágenes subidas son públicas desde que se publica cualquier cambio, y el texto está en el repositorio.

| Opción | Plan Free, permisos y recuperación |
| --- | --- |
| Cron del Worker | Reutiliza el cron de formularios, uno de los cinco por cuenta. El Worker pide `repository_dispatch` con un token de la App acotado al repositorio, que necesita `Contents: write`. D1 espacia y conserva los reintentos. |
| Alarma de Durable Object | Usa una alarma por objeto. En Free cuenta para las 100 000 solicitudes diarias de Durable Objects y necesita almacenamiento SQLite. Cloudflare reintenta hasta seis veces si la alarma lanza un error. El sitio tendría que rearmar la alarma y comprobar si GitHub terminó. Usa el mismo permiso GitHub y sigue esperando la compilación. |
| Programador de la agencia | Un cron central o temporizador del VPS recibe el calendario de cada web. Necesita un token por repositorio o una App instalada en todos ellos y debe conservar reintentos y alertas si el programador se cae. |

[Límites de Workers](https://developers.cloudflare.com/workers/platform/limits/) · [Alarmas de Durable Objects](https://developers.cloudflare.com/durable-objects/api/alarms/) · [Cuotas de Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [Permisos del evento de GitHub](https://docs.github.com/en/rest/repos/repos#create-a-repository-dispatch-event)

## Si un cambio no se publica

Sveltia enseña en su barra si la web se está compilando, está actualizada o ha fallado; lo lee de las ejecuciones de GitHub y no hay que configurarlo. Encima, `/admin/` explica lo que hace falta explicar, con el nombre de la entrada y la etiqueta del campo que tiene en `config.yml`:

- **No publicado por el contenido:** qué campo, qué le pasa y cómo se arregla. Se manda además un correo por commit a quien guardó, si su dirección en GitHub es real; si no, a la de avisos del sitio.
- **No publicado por otra causa** (migración, despliegue, Actions sin minutos): se le dice que no es por su cambio y se avisa por correo a mantenimiento, con el final del registro si `publish.maintenance` está definido.
- **Publicado con avisos** (enlace roto, título largo, imagen sin texto alternativo…): se ven en el panel, sin correo. Los de otras entradas y las recomendaciones no abren el aviso, solo dejan un botón.
- **Publicado, pero falla el espejo de Netlify o la copia en GitLab:** el trabajo no se da por fallido, porque la web sí se ha actualizado; se avisa a mantenimiento.

Los destinos van en `src/forms.ts`; lo que falte sale de `to` del primer formulario:

```ts
publish: {
  notify: ['hola@ejemplo.com'],       // lo que puede corregir quien edita
  maintenance: ['web@agencia.com'],   // lo que no
  branch: 'main'                      // solo si el CMS escribe en otra
}
```

Los correos salen con las cuentas de `/admin/mail/`. En el plan Free de Cloudflare solo llegan a direcciones verificadas en la cuenta: si rechaza la de quien guardó o la de mantenimiento, se escribe a la del sitio. Verifica las dos o usa otra cuenta de envío.

El resultado lo anota `solea deploy` en la tabla `publish_runs` de la D1. Los demás pasos de `deploy.yml` llaman a `solea report workflow|mirror|copy`. Nada de esto detiene una publicación. Si la ejecución ni siquiera arranca (Actions sin minutos), lo descubre el panel: el aviso y el correo salen cuando alguien abre `/admin/`. Si la dirección de una colección no lleva su nombre ni el de su carpeta, indícala en `preview_path` para que los avisos de SEO den con la entrada. Un cambio que no viene del CMS también queda anotado, sin correo si falla: lo ve quien lo hizo.

Si tu renderizador convierte `![](/ruta/video.mp4)` en un reproductor, añade `export const markdownVideo = true` a `src/cms.ts`. Soleá trata esas referencias Markdown con destino terminado en `.mp4` como vídeos al generar el informe de publicación.

Un sitio anterior necesita `solea update` (trae `deploy.yml` y la migración), copiar `commit_messages` de la plantilla y, si quiere, `publish`. En la primera publicación tras actualizar no se anota el inicio, porque la tabla aún no existe.

## Versión de Sveltia

`/admin/` carga siempre la última, sin fijarla ni `integrity`. Lo que añade el paquete (logo, menú de Formularios, Correo y Ayuda, reglas entre campos, aviso de publicación) se omite si Sveltia cambia, y el CMS abre igual. Los paneles siguen en `/admin/forms/` y `/admin/mail/`.

## Paneles

Los paneles `/admin/forms/` y `/admin/mail/` usan el repositorio de `src/forms.ts`. Verifica acceso a la API tanto con identidad autorizada como sin credenciales. Cargar el HTML del panel no acredita permiso para consultar datos.

En local, la API del panel responde 401 sin credenciales. Leer envíos exige una sesión de GitHub con escritura en el repositorio o, con `access`, una del sitio. `FORMS_ADMIN_TOKEN` (Bearer, 32+ caracteres, en `.dev.vars` y declarado con `bindings.secret()` en `cloudflare.config.ts`) solo permite `POST` a `dispatch`, `retention` y `jobs/…`; para leer, consulta la D1 local.
