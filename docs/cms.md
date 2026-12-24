# CMS y paneles

El blog vive en `src/content/blog/`. Mantén los campos, tipos y fechas de `src/content.config.ts` alineados con `public/admin/config.yml`. Los medios de `public/uploads/` son públicos. Comprueba la portada del blog y la página del artículo tras compilar.

Sveltia en `/admin/` necesita el repositorio y la rama correctos, el relay de autenticación autorizado y permiso de escritura. Prueba ediciones en una rama aislada con destino revisado.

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

Un sitio anterior necesita `solea update` (trae `deploy.yml` y la migración), copiar `commit_messages` de la plantilla y, si quiere, `publish`. En la primera publicación tras actualizar no se anota el inicio, porque la tabla aún no existe.

## Versión de Sveltia

`/admin/` carga siempre la última, sin fijarla ni `integrity`. Lo que añade el paquete (menú de Formularios y Correo, aviso de publicación) se omite si Sveltia cambia, y el CMS abre igual. Los paneles siguen en `/admin/forms/` y `/admin/mail/`.

## Paneles

Los paneles `/admin/forms/` y `/admin/mail/` usan el repositorio de `src/forms.ts`. Verifica acceso a la API tanto con identidad autorizada como sin credenciales. Cargar el HTML del panel no acredita permiso para consultar datos.

En local, la API del panel responde 401 sin credenciales. Leer envíos exige una sesión de GitHub con escritura en el repositorio. `FORMS_ADMIN_TOKEN` (Bearer, 32+ caracteres, en `.dev.vars` y declarado con `bindings.secret()` en `cloudflare.config.ts`) solo permite `POST` a `dispatch`, `retention` y `jobs/…`; para leer, consulta la D1 local.
