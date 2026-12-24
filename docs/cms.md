# CMS y paneles

El blog vive en `src/content/blog/`. Mantén los campos, tipos y fechas de `src/content.config.ts` alineados con `public/admin/config.yml`. Los medios de `public/uploads/` son públicos. Comprueba la portada del blog y la página del artículo tras compilar.

Sveltia en `/admin/` necesita el repositorio y la rama correctos, el relay de autenticación autorizado y permiso de escritura. Prueba ediciones en una rama aislada con destino revisado.

## Que el cliente no pueda romper nada

Quien edita en el CMS no ve la consola ni puede arreglar una plantilla. Al crear o cambiar una colección:

- Todo lo que acepte el CMS debe compilar. Lo obligatorio en `src/content.config.ts` lo es también en `config.yml`, y lo opcional tiene alternativa en la plantilla (imagen común, organización como autora).
- Limita en el campo, con `hint` que diga por qué: `minlength` y `maxlength` (título ≤ 70 y descripción de 70 a 160), `pattern` con su mensaje, `select` o `relation` en vez de texto libre, `number` con `min` y `max`, `datetime` para fechas.
- Si un campo alimenta datos estructurados, lo que Google exige es obligatorio (precio, disponibilidad, lugar y fecha del evento). Lo recomendado queda opcional y su `hint` dice qué se pierde. No ofrezcas campos para valoraciones sin reseñas reales.
- El contenido no lleva H1: sin `heading-one` en `buttons`.
- Pruébalo con una entrada que solo tenga lo obligatorio y otra con todos los campos al límite. `pnpm build` debe pasar sin errores ni avisos nuevos.

Con `skip_ci: true` en `backend`, «Guardar» deja el cambio en el repositorio con `[skip ci]` y no publica. «Guardar y publicar» y el botón «Publicar cambios» publican todo lo guardado hasta ese momento, también lo de otras personas: guardar sin publicar no es un borrador privado. Borrar una entrada publica siempre. El botón manda a GitHub el evento `sveltia-cms-publish`, que atiende `deploy.yml`. Un sitio anterior necesita `solea update` y añadir esa línea a su `config.yml`.

`commit_messages` termina cada guardado en `[cms]`. En el CI, si el último commit lleva esa marca, los errores de SEO y de datos estructurados se avisan y la web se publica. Lo que impide compilar sigue sin publicarse. Cualquier otro commit, y toda compilación fuera del CI, conserva el bloqueo. Un sitio anterior necesita copiar ese bloque de la plantilla en su `config.yml`; `seo.audit` en `astro.config.mjs` fija un modo único para todos los casos.

## Paneles

Los paneles `/admin/forms/` y `/admin/mail/` usan el repositorio de `src/forms.ts`. Verifica acceso a la API tanto con identidad autorizada como sin credenciales. Cargar el HTML del panel no acredita permiso para consultar datos.

En local, la API del panel responde 401 sin credenciales. Leer envíos exige una sesión de GitHub con escritura en el repositorio. `FORMS_ADMIN_TOKEN` (Bearer, 32+ caracteres, en `.dev.vars` y declarado con `bindings.secret()` en `cloudflare.config.ts`) solo permite `POST` a `dispatch`, `retention` y `jobs/…`; para leer, consulta la D1 local.
