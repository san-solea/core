# Alta y publicación

1. Revisa cuenta, repositorio, dominio, destinos de correo y secretos. Confirma los archivos elegidos en Git. `pnpm exec solea provision` muestra el plan. `--apply` exige árbol limpio y puede crear recursos, migrar D1 y modificar configuración local. No crea commits ni publica.
2. Para actuar sobre DNS revisa primero `pnpm exec solea provision --production`. Acota con `--only`. Solo tras autorización añade `--apply`. Incluye registro de workers.dev, dominio, alias, registros de correo y, con agencia, TXT de Search Console. `--verify-mails` puede enviar correos reales.
3. Revisa el diff, guarda únicamente lo aprobado y comprueba `git status --porcelain`, rama y destino de push. Si quedan cambios, detente. Pasa `pnpm check` y `pnpm build`. Con autorización explícita, publica el commit revisado en main con el workflow habilitado o ejecuta `pnpm run deploy` (no `pnpm deploy`, que es otro comando de pnpm) contra la cuenta confirmada. Comprueba la URL final y los formularios.

`cloudflare.config.ts` define recursos y `src/worker.ts` las rutas. Para pruebas usa `pnpm db:migrate:local`. El comando sin sufijo actúa en remoto. Si falta D1, revisa el identificador antes de repetir.
