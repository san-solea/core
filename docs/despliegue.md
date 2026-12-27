# Alta y publicación

1. Revisa cuenta, repositorio, dominio, destinos de correo y secretos. Confirma los archivos elegidos en Git. `pnpm exec solea provision` muestra el plan. `--apply` exige árbol limpio y puede crear recursos, migrar D1, crear el repositorio y sus secretos y escribir IDs y URLs en `cloudflare.config.ts`, `astro.config.mjs`, `src/forms.ts`, `public/admin/config.yml` y `provision.json`. No crea commits ni hace push. Los pasos de agencia y Netlify pueden cambiar secretos de un Worker ya desplegado, y eso crea una versión nueva.
2. Revisa y confirma en Git lo que escribió `provision`; sin eso, el siguiente `--apply` se detiene. Si la cuenta aún no tiene subdominio workers.dev, regístralo con autorización: `pnpm exec solea provision --production --only workers-dev --apply`.
3. Publica: revisa el diff, comprueba `git status --porcelain`, rama y destino de push. Si quedan cambios, detente. Pasa `pnpm check` y `pnpm build`. Con autorización explícita, publica el commit revisado en main con el workflow habilitado o ejecuta `pnpm run deploy` (no `pnpm deploy`, que es otro comando de pnpm) contra la cuenta confirmada. Comprueba la URL de workers.dev y los formularios.
4. Dominio propio, con el Worker ya desplegado: revisa primero `pnpm exec solea provision --production`. Acota con `--only`. Solo tras autorización añade `--apply`. Toca DNS: dominio, alias, registros de correo y, con agencia, TXT de Search Console. `--verify-mails` puede enviar correos reales. Confirma en Git el cambio de `site` y vuelve a publicar.

## Dominio servido por Netlify

Si el dominio ya apunta a Netlify, se queda ahí: `provision` lo detecta, comprueba que el dominio sea del sitio indicado y no toca DNS ni Worker. La web cambia cuando `solea mirror` publica en ese sitio de Netlify, así que **no pongas `--netlify <sitio de producción>` hasta el día del cambio**: desde entonces, cada publicación del CI sale en el dominio. Para ensayar usa otro nombre de sitio; antes de pasar al de producción, borra `SANSOUL_PROXY_SECRET` del Worker (la publicación siguiente lo repone): cada sitio firma con el suyo y, si no coincide, el límite de envíos cuenta a todos los visitantes como uno.

`solea mirror` filtra los bloques con URL absoluta de `_headers` en la copia para Netlify. Escribe por ruta las reglas que deban aplicarse en Netlify. Cloudflare conserva todos los bloques, incluido el `noindex` de `workers.dev`.

`pnpm exec solea mirror --rollback` dice a qué publicación se volvería y con `--apply` la sirve en segundos, sin compilar. Con `--previous-site` vuelve a la web que había antes de Soleá, con sus formularios en su Worker. Mientras la web antigua esté puesta, lo que reciba queda en su D1: al volver a Soleá, repite `solea import-forms`. La recuperación programada (`--catch-up`) respeta la vuelta atrás; una publicación normal la deshace, así que detén antes el workflow de la que no quieras.

## Cabeceras de seguridad

`public/_headers` trae de serie `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `frame-ancestors` y `Permissions-Policy`, y `noindex` en `/admin/` y en las direcciones de `workers.dev`. Solo se aplica a lo compilado: en una página con `prerender = false` pon las cabeceras en su respuesta. Los mapas y vídeos incrustados y los adjuntos de los formularios (también la foto hecha con el móvil) funcionan igual.

**Enseñar la web dentro de otra** (un comparador de versiones para el cliente): por defecto el navegador bloquea el marco. Permítelo solo en la vista previa, en el bloque de `workers.dev`, que ya es el último y no pasa a Netlify. Las líneas con `!` quitan las reglas generales; sin ellas se suman y sigue bloqueado:

```
https://:worker.:account.workers.dev/*
  X-Robots-Tag: noindex
  ! X-Frame-Options
  ! Content-Security-Policy
  Content-Security-Policy: frame-ancestors 'self' https://comparador.cuenta.workers.dev
```

Para permitirlo en el dominio, cambia las dos reglas en `/*`: quita `X-Frame-Options`, que no admite una lista de orígenes, y añade el origen a `frame-ancestors`.

**Pedir la ubicación** («cerca de mí»): cambia `geolocation=()` por `geolocation=(self)` en `Permissions-Policy`. Mientras esté vacío, `navigator.geolocation` falla sin preguntar al visitante. Si la pide un mapa incrustado, `geolocation=(self "https://origen-del-mapa")` y `allow="geolocation"` en su `<iframe>`. Cámara y micrófono en directo, igual.

La política de contenido (CSP) limita de dónde se cargan scripts, imágenes y marcos. Es opcional, en `astro.config.mjs`:

```js
sansolea({ csp: true })
sansolea({ csp: { 'frame-src': ['https://www.youtube-nocookie.com'] } }) // y además, estos orígenes
```

Va en un `<meta>` de cada página compilada, con la huella de sus scripts en línea. Admite lo propio y, si la página lleva GA4, sus dominios (los de publicidad, con Google Ads enlazado, [se añaden](https://developers.google.com/tag-platform/security/guides/csp#google_analytics)). No toca `/admin/`, los HTML sueltos de `public/` ni las páginas que ya traen la suya. La compilación avisa de los orígenes y atributos `onclick` que ve en el HTML y quedarían bloqueados, pero no ve lo que un script carga después (vídeo al pulsar, mapa, `custom` de la analítica): pruébalo con `pnpm build` y `pnpm preview`, con la consola abierta. En `pnpm dev` no se aplica. Con `<ClientRouter>` sigue vigente la política de la primera página y se bloquean los scripts en línea de las siguientes: usa las transiciones del navegador.

No la sustituyas por `security.csp` de Astro: alcanza a `/admin/`, donde bloquea el CMS, y no cuenta los scripts `is:inline`, como el de GA4.

## Vuelta atrás con el dominio en el Worker

No borres el Worker ni la D1 anteriores hasta dar el cambio por bueno. El dominio vuelve reasignándolo a su Worker en Cloudflare (Workers → *worker anterior* → Domains), y `provision --production` dice cuál era antes de cambiarlo.

`cloudflare.config.ts` define recursos y `src/worker.ts` las rutas. Para pruebas usa `pnpm db:migrate:local`. El comando sin sufijo actúa en remoto. Si falta D1, revisa el identificador antes de repetir.

## Velocidad

La nota que vale es la de PageSpeed Insights en **móvil**: servidores de Google, móvil de gama media, 4G lenta y CPU frenada. `pnpm exec solea lighthouse [URL…]` la pide tres veces por página y da la mediana, con LCP, TBT y CLS. Si las pasadas difieren, añade entre paréntesis la peor y la mejor: una diferencia grande suele ser un fallo intermitente de la página (fuentes, scripts de terceros), no ruido. Exige 95 en rendimiento, accesibilidad, buenas prácticas y SEO; con `noindex`, el SEO no cuenta la indexación. No hay opciones para suavizar CPU ni red. `--desktop` mide en escritorio y no sustituye a la de móvil.

Sin clave ni cuenta, abre [pagespeed.web.dev](https://pagespeed.web.dev) y pega la URL publicada: es la misma medida. La orden imprime el enlace de cada página.

Para que la orden la pida sola hace falta una clave gratuita de Google, sin facturación:

1. En un proyecto de [Google Cloud](https://console.cloud.google.com/apis/library/pagespeedonline.googleapis.com), habilita «PageSpeed Insights API».
2. En «Credenciales», crea una clave de API y restríngela a esa API.
3. Defínela como `PAGESPEED_API_KEY` en el entorno de quien mide. No va en el repositorio ni en el Worker.

Sin clave, o en `localhost`, mide el Lighthouse instalado con sus valores por defecto y lo avisa: esa nota depende de la CPU de la máquina y no es la de Google, aunque la orden termine bien. Si hay clave y Google no puede abrir la URL (red privada, conexión cortada, DNS), da la nota local como orientación y termina con error. Una clave incorrecta o la cuota agotada también son un error, sin medida local.

**Repite la medida en producción.** En las vistas previas GA4 está apagado, así que su nota no incluye ese script. Con el dominio definitivo publicado, mide otra vez la portada y una página de cada tipo antes de dar la velocidad por buena.

## Minutos de GitHub Actions

Cada publicación es un solo trabajo de `deploy.yml`. En un repositorio privado gasta los minutos de la cuenta u organización propietaria (2.000 al mes en Free, contando cada minuto empezado). Un guardado sin publicar y los cambios que solo tocan `dna/`, `AGENTS.md`, `CLAUDE.md` o `README.md` no gastan. No añadas `schedule` al workflow: aunque no publique nada, cada ejecución cuesta un minuto.

Fuera del workflow, a mano o desde una tarea programada propia:

- `pnpm exec solea lighthouse`, tras cambios visuales ([velocidad](#velocidad)).
- `pnpm exec solea mirror --catch-up`, si hay espejo de Netlify, para publicar lo que dejó pendiente su límite por hora. Si no, sale con la siguiente publicación.

Si se agotan los minutos o GitHub no funciona, publica desde un clon al día con `pnpm run deploy`.

`deploy.yml` anota en la D1 el resultado de cada publicación y avisa si falla: [CMS](cms.md#si-un-cambio-no-se-publica).
