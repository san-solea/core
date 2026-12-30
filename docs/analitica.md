# Analítica

Pasa `analytics` de `src/site.ts` a `<Analytics {...analytics} />` en el `<head>` del layout. `ga4` acepta el ID de medición `G-…`. En una compilación de producción, el motor limita la medición al dominio propio de `site` en Astro. Si el sitio está en `workers.dev`, declara `domain` para limitar los hosts medidos. Para ensayar en una vista previa, declara su host con un ID de prueba e intercepta las solicitudes a Google.

## Contactos

El motor conserva `contact` para llamadas, mensajería, correo, mapas y formularios enviados, con `id` (sección), `type` (tipo de interacción) y `label` (destino o ID de formulario). `data-track="nombre"` asigna otro evento y `data-track="none"` silencia la interacción. Los envíos apartados para revisión quedan fuera. El aviso `sansolea:track` sigue disponible para otras integraciones y permite ajustar el evento histórico antes de enviarlo.

Activa `leadContact: true` en `analytics` si quieres enviar además `lead_contact` a GA4. Incluye teléfono, WhatsApp, Telegram y enlaces de correo. Para reservar en un servicio externo, usa `data-track="contact" data-lead-contact="true"`. Para excluir un enlace directo, como la portada de un canal de Telegram, usa `data-lead-contact="false"`. En `src/forms.ts`, pon `leadContact: true` solo en las definiciones de los formularios de contacto. Se contabilizan al recibir la confirmación en el formulario. Los reintentos silenciosos de copias sin conexión quedan fuera de la analítica del navegador. Mapas, reseñas, formularios de inscripción y pedidos quedan fuera del nuevo evento.

`lead_contact` conserva las dimensiones `id`, `type` y `label`. La etiqueta usa el nombre del canal, `booking` para reservas o el ID del formulario. Si necesitas distinguir un enlace, añade un alias estable como `data-lead-label="whatsapp-reservas"`. Evita datos personales y destinos con mensajes. Al activar `leadContact`, se mide también el botón central de los enlaces ofuscados. Si una integración propia ajusta `sansolea:track` a partir del clic original, puede escuchar `sansolea:link-auxclick` en captura.

`solea provision --agency` propone el evento clave `lead_contact` si declaraste `leadContact: true` de forma literal en `src/site.ts`. Cuando la opción está apagada, sigue proponiendo `contact`. Se conservan las marcas ya presentes. Para una propiedad externa, haz el alta en su cuenta. `solea doctor` revisa la configuración local e indica lo que debes verificar en GA4. Comprueba los eventos clave, las tres dimensiones de evento, el flujo y cualquier regla que derive `lead_contact` de `contact`.

## Consent Mode v2

`consentMode: 'analytics-and-ads'` empieza con las cuatro señales en denegado. `consentMode: 'ads'` empieza con almacenamiento analítico concedido y las tres señales de publicidad denegadas. Usa este último perfil solo si el sitio puede conceder ese almacenamiento desde el inicio. Ambos perfiles son modo avanzado y pueden enviar señales sin cookies para las finalidades denegadas. El componente comunica los permisos a Google. Integra la elección en el aviso de cada sitio y explica dichas finalidades en su política de cookies.

Cuando el visitante acepte, rechace o cambie su elección, el aviso comunica los valores **explícitos** de sus controles:

```js
document.dispatchEvent(new CustomEvent('sansolea:consent', {
  detail: { analytics: permiteAnalitica, ads: permiteMedicionPublicitaria, personalization: permitePersonalizacion }
}))
```

La personalización requiere una autorización expresa además del permiso publicitario. El motor conserva la elección de Google en el navegador cuando puede, la aplica antes de `config` al volver y actualiza las señales en el momento de cambiarla. Actualiza `consentVersion` cuando el aviso vuelva a pedir consentimiento por una nueva política. Si el aviso o el CMP administra sus propios plazos y preferencias, usa `consentVersion: false` y comunica al cargar solo la elección que siga vigente. Si hay una preferencia anterior que no cubre publicidad, recopila esa elección antes de conceder el permiso. Comprueba primera visita, aceptar, rechazar, volver y revocar con [Tag Assistant](https://developers.google.com/tag-platform/security/guides/consent-debugging).

## CSP y Google Ads

Para una propiedad GA4 enlazada a Ads con la CSP de Soleá, añade `googleAdsDomains` junto a `csp` en `astro.config.mjs`. Por ejemplo, `sansolea({ csp: true, googleAdsDomains: ['google.es'] })`. Añade los dominios regionales que usa el sitio y verifica las solicitudes en el navegador. La opción amplía la CSP en páginas con GA4 e incluye los dominios publicitarios comunes y `google.com`. Con `[]` solo se incluyen los comunes. Sigue la [lista de Google](https://developers.google.com/tag-platform/security/guides/csp#google_analytics) si el proyecto usa una CSP propia o incorpora otras etiquetas de Ads.
