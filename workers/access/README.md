# Worker de acceso de la agencia

Un solo Worker para entrar en el CMS de todas las webs, con GitHub o [sin él](../../docs/cms.md#entrar-sin-github). No va en el paquete de npm ni guarda nada:

- `POST /token`: da a cada web un token de GitHub de una hora que solo alcanza su repositorio. La clave privada de la GitHub App vive aquí y nunca llega a la cuenta de Cloudflare de un cliente.
- `GET /auth` y `GET /callback`: entrar con GitHub (`base_url` en `config.yml`). `POST /auth` renueva el acceso, que caduca a las 8 horas. El token de cada persona sale de la misma GitHub App: solo alcanza los repositorios donde está instalada y nunca más de lo que esa persona ya puede.
- `GET /api/access/google/relay`: dirección de vuelta única para entrar con Google, así un dominio nuevo no obliga a tocar Google Cloud. Canjea el código y entrega a la web que empezó un pase de un minuto, firmado con su clave: las webs no reciben el código ni guardan el secreto de Google.
- `GET /api/forms/google/relay`: la de «Conectar Gmail». Reenvía el código a la web que diga el enlace, por eso no sirve para entrar.

## Montarlo

1. **GitHub App** de la agencia, instalable en otras organizaciones, sin webhook y con estos permisos de repositorio: Contents (lectura y escritura), Actions, Checks, Commit statuses y Deployments (lectura). Descarga su clave privada.
2. En los ajustes de la App, añade la dirección de vuelta («Callback URL») `https://<este worker>/callback`, deja «Request user authorization (OAuth) during installation» sin marcar, no quites la caducidad de los accesos («User-to-server token expiration», en «Optional features») y crea un «Client secret». Pon su «Client ID» en `GITHUB_APP_CLIENT_ID`, en `wrangler.jsonc`.
3. Publícalo en la cuenta de la agencia y dale los cinco secretos (`GOOGLE_CLIENT_SECRET`, solo si se entra con Google). GitHub entrega la clave en PKCS#1 y Workers la necesita en PKCS#8, de ahí `openssl`. `SITE_KEYS_SECRET` es la clave maestra: guárdala fuera del repositorio y legible solo por ti.

```bash
umask 077
openssl rand -base64 48 | tr -d '\n' > ~/acceso-site-keys   # o donde guardes tus secretos
export CLOUDFLARE_ACCOUNT_ID=<cuenta de la agencia>
C=workers/access/wrangler.jsonc
wrangler deploy -c $C
printf %s "$APP_ID" | wrangler secret put GITHUB_APP_ID -c $C
openssl pkcs8 -topk8 -nocrypt -in app.pem | wrangler secret put GITHUB_APP_KEY -c $C
wrangler secret put SITE_KEYS_SECRET -c $C < ~/acceso-site-keys
printf %s "$CLIENT_SECRET" | wrangler secret put GITHUB_APP_CLIENT_SECRET -c $C
printf %s "$GOOGLE_CLIENT_SECRET" | wrangler secret put GOOGLE_CLIENT_SECRET -c $C
```

4. Para entrar con Google, registra una vez en su cliente OAuth la dirección de vuelta `https://<este worker>/api/access/google/relay` y pon su «Client ID» en `GOOGLE_CLIENT_ID`, en `wrangler.jsonc`.

## Añadir una web

1. Instala la App en su repositorio.
2. Añade su dominio a `FORMS_OAUTH_RELAY_HOSTS`, aquí, y publica. Con `www` y sin él si se edita desde los dos; `*.cuenta.workers.dev` vale para sus vistas previas. Solo lo que ya controláis: quien tenga una página de esta lista puede pedir el acceso de quien la abra. Quita un dominio **antes** de soltarlo. El acceso de una persona alcanza todos los repositorios de la App en los que ella puede escribir: en la web de un cliente, quien lleva varias entra mejor con su correo ([por qué](../../docs/cms.md#entrar-sin-github)).
3. Para entrar con GitHub: `base_url: https://<este worker>` en su `config.yml`. Los paneles de Formularios y Correo aceptan estos tokens desde 0.15.0.
4. Para entrar sin GitHub, en su Worker, `CMS_TOKEN_URL` (texto, `https://<este worker>/token`; si su dominio tiene activado «Bot Fight Mode», usa la dirección `workers.dev`: Cloudflare rechaza ahí lo que pide un Worker de otra cuenta y el CMS dice que no puede comprobar el acceso al repositorio) y el secreto `CMS_TOKEN_KEY`. Quita `CMS_GITHUB_TOKEN` si lo tenía. Desde la raíz del motor y con la cuenta **de la web**:

```bash
SITE_KEYS_SECRET=$(cat ~/acceso-site-keys) node workers/access/site-key.ts organizacion/repositorio |
  CLOUDFLARE_ACCOUNT_ID=<cuenta de la web> wrangler secret put CMS_TOKEN_KEY --name <worker de la web>
```

5. Para entrar con Google, además del punto 4: `ACCESS_GOOGLE_CLIENT_ID` y `ACCESS_GOOGLE_REDIRECT` = `https://<este worker>/api/access/google/relay` en la web. El secreto del cliente no va en la web.

## Quitar una web o cambiar su clave

- **Quitar:** borra su dominio de `FORMS_OAUTH_RELAY_HOSTS`, retira la App de su repositorio y sube su número en `KEY_VERSIONS`, por si algún día otro repositorio lleva el mismo nombre. El último token caduca antes de una hora.
- **Clave filtrada:** sube su número en `KEY_VERSIONS`, publica y repite `site-key.ts` con ese número.
