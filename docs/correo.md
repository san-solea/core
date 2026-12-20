# Correo

Separa la dirección pública de `legal.email` en `src/site.ts` de los destinos privados de `src/forms.ts`. El aviso legal y la política de privacidad muestran la dirección pública como enlace `mailto:`, legible y copiable sin JavaScript. Completa los datos del titular y verifica ambos enlaces antes de publicar. No reutilices una dirección privada sin aprobación.

Configura un remitente en `/admin/mail/` o el envío del dominio en Cloudflare. Comprueba el destinatario verificado y los permisos del proveedor. Activar correo de dominio puede modificar DNS. Consulta [despliegue](despliegue.md).

## Si falta un aviso

Busca el recibo y el estado del trabajo en `/admin/forms/`. Sin remitente, el contacto queda guardado y su aviso espera. Revisa la cuenta, la cuota y el último error. Tras un rechazo temporal respeta la espera de la cola. Si el proveedor pudo aceptar el mensaje, verifica la entrega antes de reenviar. En pruebas usa destinatarios y proveedores simulados.
