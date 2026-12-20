# Formularios

Declara cada formulario con `defineForm` en `src/forms.ts` dentro de `defineSite`. Usa un ID único, destinatarios en `to` y nombres de campo estables. Por ejemplo, `{ name: 'email', type: 'email', label: 'Correo', required: true }`. El manifiesto del Worker y los controles salen de la misma definición.

Importa `Form` de `sansolea/astro/Form.astro` y monta `<Form id="contacto" />`. Personaliza consentimiento y botón mediante slots. Aplica el diseño en el proyecto. Conserva etiquetas, errores y atributos de estado. No envíes destinatarios al navegador.

## Prueba local

Ejecuta `pnpm db:migrate:local`, `pnpm build` y `pnpm preview` sin credenciales reales. Prueba campos vacíos, consentimiento, una entrega válida y, si procede, adjuntos. Si se pierde la respuesta, repite el mismo cuerpo con el mismo identificador. Debe volver el recibo original y existir una única solicitud en D1. Reutilizar ese ID con otro contenido debe fallar.

Un recibo acredita persistencia. Para verificar la notificación consulta [correo](correo.md). Ante un rechazo revisa origen, ruta, ID y campos antes de modificar el servidor.
