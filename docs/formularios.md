# Formularios

Declara cada formulario con `defineForm` en `src/forms.ts` dentro de `defineSite`. Usa un ID único, destinatarios en `to` y nombres de campo estables. Por ejemplo, `{ name: 'email', type: 'email', label: 'Correo', required: true }`. El manifiesto del Worker y los controles salen de la misma definición.

Importa `Form` de `sansolea/astro/Form.astro` y monta `<Form id="contacto" />`. Personaliza consentimiento y botón mediante slots. Aplica el diseño en el proyecto. Conserva etiquetas, errores y atributos de estado. No envíes destinatarios al navegador.

## Campos

`type`: `text`, `email`, `tel`, `number`, `date`, `time`, `range`, `area` (texto largo), `select`, `radio`, `checkbox`, `file` y `hidden`. Opciones comunes: `label`, `required`, `placeholder`, `options` (en `select` y `radio`: textos o `{ value, label }`) y `attrs` para atributos HTML (`{ min: '1', autocomplete: 'tel' }`).

Un campo que depende de otro no necesita código propio:

```ts
{ name: 'tipo', type: 'radio', label: '¿Qué necesitas?', options: ['Duda', 'Encargo'], required: true },
{ name: 'dia', type: 'date', label: '¿Para qué día?', required: true, showIf: '{tipo} = Encargo' }
```

- `showIf`: el campo solo se ve, se exige y se envía si se cumple. `reqIf`: se ve siempre y es obligatorio si se cumple.
- `{campo}` se cumple si tiene algún valor (una casilla, si está marcada); `{campo} = valor`, si es ese (el `value` de la opción). Se combinan con `&&` y `||`. Un campo o una opción que no existen detienen la compilación.
- Lo comprueba también el servidor: si falta un obligatorio, el mensaje se guarda para revisar en `/admin/forms/` y no se avisa por correo. Sin JavaScript no se ve un campo con `showIf`: si es obligatorio, dilo también en el texto de la página.

## Aspecto, consentimiento y otras reglas

El enlace legal sigue la frase de la casilla en la misma línea, sin CSS propio. Escribe la frase una sola vez, repartida en dos slots:

```astro
<Form id="contacto">
  <Fragment slot="consent">Acepto la</Fragment>
  <ObfuscatedLink slot="consentLink" href="/privacidad/" target="_blank" aria-label="política de privacidad (se abre en otra pestaña)">política de privacidad</ObfuscatedLink>
</Form>
```

Rellena siempre los dos: el texto por defecto de `consent` ya es la frase entera. Pulsar la frase marca la casilla y pulsar el enlace solo abre el texto legal. El motor pone el espacio entre ambos. Para un punto final o dos enlaces, envuélvelo todo en `<Fragment slot="consentLink">`. El enlace es un botón y no se parte entre líneas: que sea corto. Como todo enlace ofuscado, necesita JavaScript; el formulario se puede enviar sin él. El contenedor es `.sform__consent`, ahora un `div` con la casilla y el texto. No metas el enlace en `consent`: quedaría dentro de la etiqueta.

`consentAfter` pinta contenido aparte, debajo de la casilla, y sigue igual. Si una web lo usaba para simular la misma línea (frase oculta repetida, `height: 0` en `.sform__consent`), al pasar a `consentLink` borra ese CSS y la frase oculta.

En un campo `tel`, `prefix: '+34'` añade el prefijo al enviar si el visitante no escribió otro. Con un selector de país, escribe el elegido en `data-prefix` del control. No lo añadas en `submit`: el número se valida sin él.

En un `select`, `placeholder: 'Elige una opción'` es el texto de la primera opción, la vacía; sin él sale en blanco.

Si basta con uno de varios campos (teléfono o correo), decláralo en el formulario, no en los campos:

```ts
requireOneOf: ['Teléfono', 'Email'],
requireOneOfText: 'Déjame tu teléfono o tu correo: con uno me basta'
```

Son nombres de campo (`name`), dos como mínimo; no valen los de tipo `hidden` o `range` ni los que llevan `showIf`. Sin ninguno relleno, el navegador marca todos y muestra el texto; si el envío llega igualmente (sin JavaScript), el Worker responde 422 con una página que lo explica y **no guarda el mensaje**, a diferencia de `required`, que lo deja en revisión. Un teléfono sin cifras o unos espacios no cuentan. Sin `requireOneOfText` sale un texto general en el idioma del formulario. Los campos no llevan asterisco: di junto al formulario que basta con uno y enlázalo con `attrs: { 'aria-describedby': '…' }`.

Los textos de la interfaz están en español, inglés, alemán, francés y catalán, según `lang`; en otro idioma salen en inglés salvo que los pases en `messages`. La página que responde sin JavaScript usa solo `lang`: `messages` no le llega. El visitante lee qué puede hacer (sin conexión, demasiados envíos, archivo rechazado). El código del fallo va en `detail.errors` del evento `sansolea:form-error`.

## Si algo falla en el navegador

- **Sin conexión:** un mensaje sin archivos queda en `localStorage` (`sansolea.form.pending.*`) y sale solo al recuperar la conexión o al volver a abrir una página con formulario, durante siete días como máximo. La política de privacidad debe decirlo: la plantilla ya lo hace.
- **Sin JavaScript** (o antes de que cargue): el navegador valida lo obligatorio y el consentimiento, y el Worker responde con una página en el idioma del formulario. De un archivo solo llega el nombre: el dueño recibe el resto del envío y al visitante se le avisa.

## Si Google Drive falla

El aviso sale igual y dice que los archivos están en `/admin/forms/` y hasta qué día. La web reintenta la copia sola y no manda otro correo cuando lo consigue. Si no lo consigue, el envío aparece en Atención y quien recibe el formulario tiene dos avisos, 14 y 3 días antes de que los archivos se borren (a los 90 días). Para arreglarlo, vuelve a conectar la cuenta de Google o libera espacio. Necesita el cron de `cloudflare.config.ts` (`triggers.scheduled`). Quien reciba el aviso debe poder entrar en el panel: dale acceso con [`solea access`](cms.md#entrar-sin-github).

## Traer el histórico de la web anterior

`pnpm exec solea import-forms --from <ID de su D1> --form form-contacto=contacto` lee la D1 de SanSoul (o de otra Soleá), dice cuántos envíos hay por formulario y qué no se puede traer. Con `--apply` los copia con sus notas, etiquetas y enlaces de Drive. No reenvía avisos. Pásalo al preparar la web y otra vez después del cambio de dominio: al repetir solo entra lo que no se copió antes, así que lo borrado en el panel nuevo no vuelve (`--all` lo repasa entero). No se copian las cuentas de correo conectadas ni los adjuntos que solo estén en la KV antigua. El token necesita permiso de D1 en las dos cuentas. Los ID se leen del texto de `src/forms.ts`: si los crea una función, anótalos ahí en un comentario (`// id: 'contacto'`).

Si hay que volver a SanSoul, `pnpm exec solea export-forms --to <ID de su D1> --form contacto=form-contacto` hace lo contrario: le lleva lo recibido aquí desde el cambio, sin repetir. Los adjuntos que no estén en Drive se quedan en este panel.

Para hojas de Google exportadas a CSV: `node node_modules/sansolea/dist/server/forms/scripts/import-sheet.js`.

## Prueba local

Ejecuta `pnpm db:migrate:local`, `pnpm build` y `pnpm preview` sin credenciales reales. Rellena el formulario en el navegador; si no tienes ninguno, envía casos con `curl` a `/api/forms/submit` y di que la parte visual queda sin probar. Prueba campos vacíos, consentimiento, una entrega válida y, si procede, adjuntos. Si se pierde la respuesta, repite el mismo cuerpo con el mismo identificador. Debe volver el recibo original y existir una única solicitud en D1. Reutilizar ese ID con otro contenido debe fallar.

Lo recibido en local se lee así, sin entrar al panel:

```sh
pnpm exec node -e "const{DatabaseSync:D}=require('node:sqlite');for(const f of require('fs').globSync('.cloudflare/state/**/d1/**/*.sqlite')){try{console.table(new D(f,{readOnly:true}).prepare('SELECT status, reasons, fields FROM forms_submissions ORDER BY created_at DESC LIMIT 5').all())}catch{}}"
```

Para simular con `curl` el envío sin JavaScript, añade `-H 'Origin: http://localhost:4321' -H 'Sec-Fetch-Mode: navigate' -H 'Accept: text/html'` y los campos `_form` y `_page`. En local no sale ningún correo: el aviso queda en espera.

Un recibo acredita persistencia. Para verificar la notificación consulta [correo](correo.md). Ante un rechazo revisa origen, ruta, ID y campos antes de modificar el servidor.
