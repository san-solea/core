# Lista de entrega

Lo que tiene que cumplir una web antes de dársela al cliente, y después de cada cambio grande.

## Lo que comprueba la orden

```sh
pnpm exec solea doctor
```

Solo lee. `✓` está bien, `✗` falta y dice cómo se arregla, `?` no se ha podido mirar desde aquí. Termina con error si falta algo. Con `CLOUDFLARE_API_TOKEN` mira además la D1 (personas, cuentas de correo, avisos atascados); con `gh` autenticado, la última publicación, y con acceso a GitLab, la copia.

| Punto | Está bien si |
|---|---|
| Motor y workflow | Última versión y `deploy.yml` del motor |
| Logo del panel | Icono propio que se distingue sobre claro y oscuro |
| Ayuda | Dice a quién escribir (`panel.contact`) |
| Acceso | Alguien puede entrar en `/admin/` y no usa la dirección antigua |
| Correo | Hay remitente, el último aviso salió por la cuenta de ahora, no queda ninguno atascado y el último recurso no es la cuenta compartida de Gmail |
| Avisos de publicación | Los fallos técnicos van a mantenimiento, no al cliente |
| Medios | El panel limita el tamaño y ningún archivo pesa demasiado |
| Guía para agentes | `AGENTS.md` lleva a las guías del motor y `CLAUDE.md` a `AGENTS.md` |
| Copia en GitLab y última publicación | La última salió bien y GitLab tiene la última correcta |
| Dominio, portada y panel | `site` es el dominio definitivo y responde |

Un punto que no va con esa web (una copia que el cliente no quiere, un ensayo sin dominio) se deja en `✗` y se anota el motivo en `AGENTS.md`.

## Lo que se mira a mano

1. **Cada formulario desde el navegador.** Rellena `_gotcha`, comprueba que queda en «Revisión» con los avisos retenidos y borra solo el envío de prueba por su ID. Haz un solo correo real por web al estrenarla o al cambiar el remitente. Comprueba entonces la bandeja y el spam. Tras publicar, `solea check-forms` comprueba la ruta pública sin guardar envíos.
2. **Entrar en `/admin/` con la cuenta del cliente**, no con la tuya: ve lo suyo y la ayuda le vale. Si edita, que guarde y publique una entrada.
3. **Datos legales** completos: sin «[pendiente]» en aviso legal ni privacidad.
4. **Velocidad**: `pnpm exec solea lighthouse`, 95 en móvil ([velocidad](despliegue.md#velocidad)).
5. **`AGENTS.md` y `dna/`** dicen lo que un agente ajeno necesita de este cliente: qué no tocar, quién aprueba, qué está en producción.
6. **El agente del cliente tiene permiso** de escritura en el repositorio y sabe que un push a `main` publica.
