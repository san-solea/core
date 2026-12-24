# Alta y publicación

1. Revisa cuenta, repositorio, dominio, destinos de correo y secretos. Confirma los archivos elegidos en Git. `pnpm exec solea provision` muestra el plan. `--apply` exige árbol limpio y puede crear recursos, migrar D1, crear el repositorio y sus secretos y escribir IDs y URLs en `cloudflare.config.ts`, `astro.config.mjs`, `src/forms.ts`, `public/admin/config.yml` y `provision.json`. No crea commits ni hace push. Los pasos de agencia y Netlify pueden cambiar secretos de un Worker ya desplegado, y eso crea una versión nueva.
2. Revisa y confirma en Git lo que escribió `provision`; sin eso, el siguiente `--apply` se detiene. Si la cuenta aún no tiene subdominio workers.dev, regístralo con autorización: `pnpm exec solea provision --production --only workers-dev --apply`.
3. Publica: revisa el diff, comprueba `git status --porcelain`, rama y destino de push. Si quedan cambios, detente. Pasa `pnpm check` y `pnpm build`. Con autorización explícita, publica el commit revisado en main con el workflow habilitado o ejecuta `pnpm run deploy` (no `pnpm deploy`, que es otro comando de pnpm) contra la cuenta confirmada. Comprueba la URL de workers.dev y los formularios.
4. Dominio propio, con el Worker ya desplegado: revisa primero `pnpm exec solea provision --production`. Acota con `--only`. Solo tras autorización añade `--apply`. Toca DNS: dominio, alias, registros de correo y, con agencia, TXT de Search Console. `--verify-mails` puede enviar correos reales. Confirma en Git el cambio de `site` y vuelve a publicar.

`cloudflare.config.ts` define recursos y `src/worker.ts` las rutas. Para pruebas usa `pnpm db:migrate:local`. El comando sin sufijo actúa en remoto. Si falta D1, revisa el identificador antes de repetir.

## Minutos de GitHub Actions

Cada publicación es un solo trabajo de `deploy.yml`. En un repositorio privado gasta los minutos de la cuenta u organización propietaria (2.000 al mes en Free, contando cada minuto empezado). Un guardado sin publicar y los cambios que solo tocan `dna/`, `AGENTS.md`, `CLAUDE.md` o `README.md` no gastan. No añadas `schedule` al workflow: aunque no publique nada, cada ejecución cuesta un minuto.

Fuera del workflow, a mano o desde una tarea programada propia:

- `pnpm exec solea lighthouse`, tras cambios visuales.
- `pnpm exec solea mirror --catch-up`, si hay espejo de Netlify, para publicar lo que dejó pendiente su límite por hora. Si no, sale con la siguiente publicación.

Si se agotan los minutos o GitHub no funciona, publica desde un clon al día con `pnpm run deploy`.

`deploy.yml` anota en la D1 el resultado de cada publicación y avisa si falla: [CMS](cms.md#si-un-cambio-no-se-publica).
