# CMS y paneles

El blog vive en `src/content/blog/`. Mantén los campos, tipos y fechas de `src/content.config.ts` alineados con `public/admin/config.yml`. Los medios de `public/uploads/` son públicos. Comprueba la portada del blog y la página del artículo tras compilar.

Sveltia en `/admin/` necesita el repositorio y la rama correctos, el relay de autenticación autorizado y permiso de escritura. Guardar puede activar el despliegue. Prueba ediciones en una rama aislada con destino revisado.

Los paneles `/admin/forms/` y `/admin/mail/` usan el repositorio de `src/forms.ts`. Verifica acceso a la API tanto con identidad autorizada como sin credenciales. Cargar el HTML del panel no acredita permiso para consultar datos.

En local, la API del panel responde 401 sin credenciales. Leer envíos exige una sesión de GitHub con escritura en el repositorio. `FORMS_ADMIN_TOKEN` (Bearer, 32+ caracteres, en `.dev.vars` y declarado con `bindings.secret()` en `cloudflare.config.ts`) solo permite `POST` a `dispatch`, `retention` y `jobs/…`; para leer, consulta la D1 local.
