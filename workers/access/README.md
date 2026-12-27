# Worker de acceso de la agencia

Un solo Worker para todas las webs que dejan [entrar sin GitHub](../../docs/cms.md#entrar-sin-github). No va en el paquete de npm ni guarda nada:

- `POST /token`: da a cada web un token de GitHub de una hora que solo alcanza su repositorio. La clave privada de la GitHub App vive aquí y nunca llega a la cuenta de Cloudflare de un cliente.
- `GET /api/forms/google/relay`: dirección de vuelta única para entrar con Google, así un dominio nuevo no obliga a tocar Google Cloud.

## Montarlo

1. **GitHub App** de la agencia, instalable en otras organizaciones, sin webhook y con estos permisos de repositorio: Contents (lectura y escritura), Actions, Checks, Commit statuses y Deployments (lectura). Descarga su clave privada.
2. Publícalo en la cuenta de la agencia y dale los tres secretos. GitHub entrega la clave en PKCS#1 y Workers la necesita en PKCS#8, de ahí `openssl`:

```bash
cd workers/access
wrangler deploy
printf %s "$APP_ID" | wrangler secret put GITHUB_APP_ID
openssl pkcs8 -topk8 -nocrypt -in app.pem | wrangler secret put GITHUB_APP_KEY
openssl rand -base64 48 | tr -d '\n' | tee site-keys.secret | wrangler secret put SITE_KEYS_SECRET   # guárdalo fuera del repositorio
```

## Añadir una web

1. Instala la App en su repositorio.
2. En su Worker: `CMS_TOKEN_URL` (texto, `https://<este worker>/token`) y el secreto `CMS_TOKEN_KEY`:

```bash
SITE_KEYS_SECRET=… node workers/access/site-key.ts organizacion/repositorio | wrangler secret put CMS_TOKEN_KEY --name <worker de la web>
```

3. Para entrar con Google: `FORMS_GOOGLE_REDIRECT` = `https://<este worker>/api/forms/google/relay` en la web, y su dominio en `FORMS_OAUTH_RELAY_HOSTS` aquí.

## Quitar una web o cambiar su clave

- Quitar: retira la App de su repositorio. El último token caduca antes de una hora.
- Clave filtrada: sube su número en `KEY_VERSIONS`, publica y repite `site-key.ts` con ese número.
