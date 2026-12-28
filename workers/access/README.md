# Worker de acceso de la agencia

Un solo Worker para todas las webs que dejan [entrar sin GitHub](../../docs/cms.md#entrar-sin-github). No va en el paquete de npm ni guarda nada:

- `POST /token`: da a cada web un token de GitHub de una hora que solo alcanza su repositorio. La clave privada de la GitHub App vive aquí y nunca llega a la cuenta de Cloudflare de un cliente.
- `GET /api/forms/google/relay`: dirección de vuelta única para entrar con Google, así un dominio nuevo no obliga a tocar Google Cloud.

## Montarlo

1. **GitHub App** de la agencia, instalable en otras organizaciones, sin webhook y con estos permisos de repositorio: Contents (lectura y escritura), Actions, Checks, Commit statuses y Deployments (lectura). Descarga su clave privada.
2. Publícalo en la cuenta de la agencia y dale los tres secretos. GitHub entrega la clave en PKCS#1 y Workers la necesita en PKCS#8, de ahí `openssl`. `SITE_KEYS_SECRET` es la clave maestra: guárdala fuera del repositorio y legible solo por ti.

```bash
umask 077
openssl rand -base64 48 | tr -d '\n' > ~/acceso-site-keys   # o donde guardes tus secretos
export CLOUDFLARE_ACCOUNT_ID=<cuenta de la agencia>
C=workers/access/wrangler.jsonc
wrangler deploy -c $C
printf %s "$APP_ID" | wrangler secret put GITHUB_APP_ID -c $C
openssl pkcs8 -topk8 -nocrypt -in app.pem | wrangler secret put GITHUB_APP_KEY -c $C
wrangler secret put SITE_KEYS_SECRET -c $C < ~/acceso-site-keys
```

3. Para entrar con Google, registra una vez en su cliente OAuth la dirección de vuelta `https://<este worker>/api/forms/google/relay`.

## Añadir una web

1. Instala la App en su repositorio.
2. En su Worker, `CMS_TOKEN_URL` (texto, `https://<este worker>/token`) y el secreto `CMS_TOKEN_KEY`. Quita `CMS_GITHUB_TOKEN` si lo tenía. Desde la raíz del motor y con la cuenta **de la web**:

```bash
SITE_KEYS_SECRET=$(cat ~/acceso-site-keys) node workers/access/site-key.ts organizacion/repositorio |
  CLOUDFLARE_ACCOUNT_ID=<cuenta de la web> wrangler secret put CMS_TOKEN_KEY --name <worker de la web>
```

3. Para entrar con Google: `ACCESS_GOOGLE_CLIENT_ID`, `ACCESS_GOOGLE_CLIENT_SECRET` y `ACCESS_GOOGLE_REDIRECT` = `https://<este worker>/api/forms/google/relay` en la web, y su dominio en `FORMS_OAUTH_RELAY_HOSTS` aquí.

## Quitar una web o cambiar su clave

- **Quitar:** retira la App de su repositorio y sube su número en `KEY_VERSIONS`, por si algún día otro repositorio lleva el mismo nombre. El último token caduca antes de una hora.
- **Clave filtrada:** sube su número en `KEY_VERSIONS`, publica y repite `site-key.ts` con ese número.
