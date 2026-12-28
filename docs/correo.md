# Correo

Separa la dirección pública de `legal.email` en `src/site.ts` de los destinos privados de `src/forms.ts`. Completa los datos del titular antes de publicar. No reutilices una dirección privada sin aprobación.

## Dirección visible

Pinta cualquier correo visible con `<Email address="…" />` (`sansolea/astro/Email.astro`), también en el aviso legal y la privacidad. El HTML la lleva al revés y en base64; sin JavaScript se lee al derecho, y con JavaScript queda escrita bien y con su `mailto:` (abre la aplicación de correo y la analítica la cuenta como `email_send`). Nunca la pongas en claro, en un `href="mailto:"`, en JSON-LD (`organization()` descarta `email`) ni en otro atributo. El componente no impone estilo: pasa `class` o un texto propio (`<Email address="…">Escríbenos</Email>`). Un menú de copiar y abrir se monta encima con el mismo `data-email` (`encodeEmail`, `decodeEmail` y `mailtoHref` en `sansolea/astro/client/email`). Sin JavaScript, un texto propio no muestra la dirección: úsalo solo donde la dirección ya esté visible. Al verificar, busca la dirección y su dominio en `dist/`: no debe aparecer.

Para contar el botón de copiar, `track({ name: 'contact', id: 'contacto', type: 'email_copy', label: direccion })` de `sansolea/astro/client/track`.

## Remitente

Configura un remitente en `/admin/mail/` o el envío del dominio en Cloudflare. Comprueba el destinatario verificado y los permisos del proveedor. Activar correo de dominio puede modificar DNS. Consulta [despliegue](despliegue.md).

Si el remitente falla y es seguro que no salió nada, el aviso pasa al siguiente: la cuenta elegida en el panel, el envío del dominio en Cloudflare (`MAIL_CLOUDFLARE`) y las cuentas de la agencia (`MAIL_SHARED`), en el orden en que estén escritas. Si fallan todas, el aviso espera y se reintenta.

Con una cuenta de Gmail de la agencia hasta que el cliente conecte la suya: `FORMS_PROVIDER` = `gmail`, `FORMS_GMAIL_DEFAULT` = la referencia y el secreto `FORMS_GMAIL_CREDENTIALS`, que compone `node node_modules/sansolea/dist/server/forms/scripts/gmail-credentials.js <ref>=<archivo del permiso> --no-drive` (con `--no-drive`, también `FORMS_DRIVE` = `'false'`). En el primer despliegue ese valor va en el entorno. Un aviso enviado desde un Gmail ajeno al dominio puede acabar en spam: compruébalo en la bandeja real de destino antes de darlo por bueno, y prefiere el correo del dominio.

El mismo remitente avisa de los cambios del CMS que no se publican: destinos en [CMS](cms.md#si-un-cambio-no-se-publica).

## Si falta un aviso

Busca el recibo y el estado del trabajo en `/admin/forms/`. Sin remitente, el contacto queda guardado y su aviso espera. Revisa la cuenta, la cuota y el último error. Tras un rechazo temporal respeta la espera de la cola. Si el proveedor pudo aceptar el mensaje, verifica la entrega antes de reenviar. En pruebas usa destinatarios y proveedores simulados.
