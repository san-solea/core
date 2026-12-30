# Tienda

Catálogo en archivos, carrito, envío e impuestos calculados en el servidor y pago con Stripe. Es opcional: sin la opción `shop`, la web no carga nada de esto.

Hay catálogo, envío e IVA por destino, pago, panel de pedidos, avisos por correo, reembolsos, facturas, presupuestos, aviso de compra a medias y contactos. No hay variantes de producto, cupones, suscripciones ni descargas.

Dos tiendas de ejemplo, montadas solo con lo que se explica aquí: [`examples/tienda`](https://github.com/san-solea/core/tree/main/examples/tienda), que lo usa todo, y [`examples/tienda-2`](https://github.com/san-solea/core/tree/main/examples/tienda-2), en inglés, con existencias, un solo país y sin facturas propias.

## Montarla

Lo mínimo, en orden. Todo lo demás es opcional y se añade después en `src/shop.ts`.

| Qué | Dónde |
| --- | --- |
| Moneda, destinos y tarifas | `src/shop.ts` (paso 1) |
| Opción `shop` y dirección de la web | `astro.config.mjs` (paso 2) |
| El servidor de la tienda | `src/worker.ts` (paso 3) |
| Base de datos y secretos | `cloudflare.config.ts` (paso 4) |
| Los productos | `src/content.config.ts` y un archivo por producto ([Productos](#productos)) |
| Listado, carrito y página de vuelta, con el diseño de la web | `src/pages/` y `src/components/` ([Carrito](#carrito)) |
| Condiciones de venta, con su `legalVersion` | Una página de la web |
| Clave y aviso de Stripe | [Stripe](#stripe) |
| Cuenta de correo, mejor por la API de un proveedor que por SMTP ([Avisos](#avisos)) | `/admin/mail/` o el secreto `MAIL_ACCOUNTS`, con `"fallback": true` para que valga para todo ([correo](correo.md)) |

Después, `solea provision`, `solea migrate`, `solea deploy` y una compra de prueba.

1. `src/shop.ts`, con la moneda, los destinos y las tarifas. Los importes van en la moneda de la tienda (euros en el ejemplo) y los tipos en tanto por ciento. La compilación rechaza las monedas que Stripe cuenta con otros decimales (ISK, UGX, HUF o las de tres, como KWD):

   ```ts
   import { defineShop } from 'sansolea/shop'

   const IVA = { mode: 'inclusive', ratePercent: 21 } as const

   export default defineShop({
     currency: 'eur',
     version: '2026-12-27', // cámbiala con cada cambio de tarifas o impuestos
     legalVersion: 'v1', // versión de las condiciones de venta; se guarda en cada pedido
     returnPath: '/gracias/', // opcional; por defecto, la portada
     destinations: {
       ES: {
         tax: IVA,
         shipping: { amount: 6, tax: IVA },
         zones: [{
           name: 'canarias',
           postalPrefixes: ['35', '38'],
           tax: { mode: 'exempt', removeIncludedPercent: 21 },
           shipping: { tiers: [{ upToKg: 2, amount: 13 }, { upToKg: 10, amount: 46 }], tax: { mode: 'exempt' } }
         }]
       }
     }
   })
   ```

2. En `astro.config.mjs`: `sansolea({ shop: 'src/shop.ts' })`, con `site` puesto. La tienda solo cobra desde esa dirección.
3. En `src/worker.ts`:

   ```ts
   import catalog from 'virtual:sansolea/shop'
   import { createShopServer } from 'sansolea/shop/server'

   const shop = createShopServer(catalog)
   const site = createSiteWorker({ forms, shop, enrichers: shop.enrichers })
   ```

   `enrichers` es lo que entiende la [petición de presupuesto](#presupuestos); sin ella no estorba.

4. En `cloudflare.config.ts`, una D1 propia y las variables. Los pedidos nunca comparten base con los formularios; `solea` se para si las dos tienen el mismo ID.

   ```ts
   COMMERCE_DB: bindings.d1({ id: '00000000-0000-4000-8000-000000000001' }),
   COMMERCE_ENV: bindings.text('test'), // o 'live'
   COMMERCE_CHECKOUT_APPROVED: bindings.text('true'), // cualquier otro valor cierra la tienda
   COMMERCE_RATE_LIMIT_SALT: bindings.secret(),
   STRIPE_SECRET_KEY: bindings.secret(),
   STRIPE_WEBHOOK_SECRET: bindings.secret(),
   COMMERCE_NOTIFY_TO: bindings.secret(), // quién recibe los avisos de la tienda, separados por comas
   COMMERCE_NOTIFY_ACCOUNT: bindings.text('tienda'), // opcional: cuenta de MAIL_ACCOUNTS con la que salen
   COMMERCE_ADMIN_TOKEN: bindings.secret(), // opcional: automatizaciones; 32 caracteres o más
   PACKLINK_API_KEY: bindings.secret(), // si el envío lo calcula Packlink; en pruebas no hace falta
   BREVO_API_KEY: bindings.secret(), // si los contactos se pasan a Brevo
   BREVO_WEBHOOK_SECRET: bindings.secret() // lo mismo; 20 caracteres o más
   ```

   Con `compatibilityFlags: ['global_fetch_strictly_public']`, para que los avisos salgan en el momento (ver [Avisos](#avisos)).

   `solea provision` crea la base (`<web>-tienda`) y pone su ID. `solea migrate` aplica a cada base sus migraciones. En el primer despliegue, `solea deploy` inventa la sal y pide las claves de Stripe en el entorno. Si la tienda se añade a una web ya publicada, hay que crear antes los tres secretos en su Worker.

`src/shop.ts` lo carga Node, no Astro: solo puede importar `sansolea/shop` y archivos relativos con su extensión (`./tarifas.ts`).

## Productos

Un archivo `.md` por producto en `src/content/products/` (los que empiezan por `_` se saltan). Un error detiene la publicación y dice en qué archivo y campo está.

| Campo | Qué es |
| --- | --- |
| `id` | UUID. Se crea una vez (`uuidgen`) y no cambia: une el producto con sus pedidos y sus existencias |
| `sku` | Referencia única: de 3 a 64 mayúsculas, cifras y guiones |
| `code` | Código propio, opcional |
| `name` | Texto, o un texto por idioma (`{ es: …, en: … }`) |
| `price` | Euros con punto decimal (`12.50`), con el impuesto como diga `tax` del destino |
| `weightGrams` | Peso con embalaje. Hace falta donde el envío va por peso o por transportista |
| `dimensionsCm` | Largo, ancho y alto de su caja. Es la que se pregunta al transportista cuando va una sola unidad |
| `stock` | Unidades iniciales. Sin él, se fabrica por encargo y no se agota |
| `tax` | Clase de impuesto (`libro`), con su tipo en `taxClasses` de **cada** destino y zona |
| `quoteOnly` | `true`: sin precio, solo a presupuesto |
| `active` | `false`: fuera de la venta |

Para la colección de Astro: `z.object({ ...productFields(z), image: image() })`, con `productFields` de `sansolea/shop`.

**Existencias.** El `stock` del archivo solo cuenta en la primera venta del producto. Desde entonces manda la base: cambiar el archivo no repone. Para reponer, la pestaña «Existencias» de `/admin/orders/`, donde se escribe lo que queda a la venta. En la base, `on_hand` incluye lo ya vendido desde el principio: lo libre es `on_hand` menos las reservas `held` y `committed`.

En desarrollo, un producto nuevo se ve al reiniciar `astro dev`; los cambios en los que ya hay, al momento.

## Destinos, envío e impuestos

- Se puede vender a España y a los otros 26 países de la UE. El servidor cobra lo que diga cada regla: qué impuesto toca en cada país lo decide quien vende, con su gestoría.
- `mode`: `inclusive` (el precio ya lo lleva), `exclusive` (se suma) o `exempt`. `removeIncludedPercent` quita del precio un impuesto que ya llevaba.
- `shipping`: `amount` fijo, `tiers` por peso o `carrier` (el precio del [transportista](#transportista)); `maxKg` y `maxUnits` como límite. Lo que se pasa queda a presupuesto.
- `note`, con `exempt`: el motivo de la exención, tal como tiene que decirlo la factura. Lo escribe la gestoría. Sin él sale `invoices.exemptNote`.
- `idDocument: true`: la página de pago exige el DNI, NIE o NIF, para la aduana. Si llega mal escrito, el pedido no se para: el panel y el aviso dicen que hay que pedirlo antes de enviar.
- `business: { exemptNote }`: venta sin IVA a [empresas de otro país de la UE](#empresas-de-otro-país-de-la-ue).
- `zones`: comienzos de código postal con reglas propias, hasta 1000 por lista. `excludedPostalPrefixes`: lugares donde solo se vende a presupuesto.
- La dirección se escribe en Stripe, después de calcular el precio. Si cae fuera de la zona calculada, el pedido queda pagado y retenido (`inventory_exception`), para que lo revise quien vende. Donde cobra el transportista tiene que ser el mismo código postal, y la página de pago lo dice.

Un ejemplo con todo:

```ts
country: 'ES', // donde está dada de alta la tienda
taxId: true,
faceInvoices: true,
euSalesLimit: 10000,
carrier: {
  provider: 'packlink',
  company: 'Correos', // como lo escribe Packlink
  dropOff: true, // se lleva a una oficina; false, lo recogen
  from: { country: 'ES', postalCode: '28001' },
  boxCm: [40, 30, 15] // la caja cuando van varias unidades, o de un producto sin `dimensionsCm`
},
destinations: {
  ES: { … },
  FR: {
    tax: IVA,
    shipping: { carrier: { surcharge: 1, fallback: [{ upToKg: 2, amount: 25 }, { upToKg: 5, amount: 40 }] }, maxKg: 10, tax: IVA },
    business: { exemptNote: '…' }
  }
}
```

### Transportista

De Packlink se usa el servicio más barato de `company` que se entrega en el domicilio. A su precio sin IVA se le suma el de la regla y después `surcharge`, que va en los mismos términos que el resto de importes. Al comprador se le enseña solo el envío.

| Qué pasa | Qué se cobra |
| --- | --- |
| No responde en 3 segundos, falla o no conoce el código postal | `fallback`, y el pedido lo dice; sin `fallback`, a presupuesto |
| Responde, pero esa empresa no va | A presupuesto |

- Cada respuesta vale 30 minutos (5 si fue un fallo) y se guarda por su pregunta exacta: destino, caja y peso. Si caduca antes de pagar se pregunta otra vez, y si el precio es otro se enseña y no se cobra. Con la página de pago ya abierta, el importe no cambia: dura lo que `sessionMinutes`.
- A `fallback` no se le suma `surcharge`: ponlo ya incluido. Como el resto de importes, lleva el IVA de la regla, que se quita si la venta va exenta. Ponlo por país y peso: los precios cambian mucho (28/12/2026, 5 kg con Correos: 18,86 € a Alemania y 42,89 € a Finlandia). [`examples/tienda/src/shop.ts`](https://github.com/san-solea/core/blob/main/examples/tienda/src/shop.ts) trae una tabla con los precios de ese día, con IVA y más 1 € de recargo, redondeados hacia arriba; repásala de vez en cuando. A un país donde la empresa no va, no se le pone.
- Correos tiene hasta 2 kg «Paq Light», a menudo a la mitad de precio, si los tres lados de la caja suman 90 cm como mucho (visto el 28/12/2026): elige `boxCm` con eso en cuenta. Si la caja no cabe ahí, la reserva de hasta 2 kg tiene que ser la del envío normal.
- El peso es la suma de los productos con su embalaje. Varias unidades se preguntan como una sola caja de `boxCm`: comprueba que quepan con `maxKg` o `maxUnits`.
- Sin `PACKLINK_API_KEY` se pregunta el precio público, solo con `COMMERCE_ENV=test`. En una tienda real, sin clave se cobra `fallback`. **La consulta con clave está sin probar**: falta una cuenta.
- La API de Packlink no está documentada. `src/shop/server/packlink.ts` dice qué se ha comprobado; con Correos no hay servicio a Chipre, Letonia, Malta y Eslovaquia (28/12/2026).
- Otro transportista es otra función en `src/shop/server/carriers.ts`.

### Empresas de otro país de la UE

Con `taxId: true` el carrito pide el NIF y los datos fiscales de la empresa. Si el NIF es de otro país de la UE y el envío va a un destino con `business`, el servidor lo consulta en VIES, el registro de la Comisión Europea:

- **Válido**: los productos y el envío van sin IVA. El pedido guarda el justificante (número de consulta, fecha, nombre y dirección según VIES; algunos países no los dan) y la factura lleva `exemptNote`. La factura va a nombre de lo escrito en el carrito; si no se parece al nombre de VIES, el panel lo avisa.
- **No válido, o VIES no responde**: se cobra con IVA y el carrito explica cuál de las dos cosas pasó.

La respuesta vale 30 minutos si es válida, 10 si no lo es y uno si VIES falló. En la tienda de prueba se usa el servicio de pruebas de VIES, donde manda el número: `FR100` es válido, `FR200` no lo es y `FR300` no responde (sirve cualquier país).

### Límite de ventas a la UE

Con `euSalesLimit` (y `country`), el panel enseña lo vendido en el año con IVA al resto de la UE, sin el impuesto, con sus envíos y descontando lo devuelto. Avisa al 80 %. Cuenta por la fecha del pedido y reparte lo devuelto en proporción, así que es orientativo. Solo mira lo vendido en esta tienda y **no cambia ningún tipo**: qué hacer al pasarlo lo dice la gestoría.

### FACe

Con `faceInvoices: true`, una administración pública puede marcar en el carrito que necesita la factura por FACe. El pedido y el aviso lo recuerdan; presentarla es a mano.

## Carrito

Sin estilos ni HTML propios. En un script de la página:

```ts
import { storefront } from 'virtual:sansolea/shop'
import { initCart } from 'sansolea/shop/client'

initCart(storefront)
```

`storefront` es lo que se puede enseñar: al navegador nunca llegan pesos ni existencias. `initCart(storefront, { messages, lang })` cambia textos; vienen en español e inglés.

| Atributo | Dónde |
| --- | --- |
| `data-shop-add="<id>"` | Botón de añadir. Si está en un `<form>`, usa la cantidad de su `data-shop-quantity` |
| `<dialog data-shop-cart>` | Opcional: el carrito como panel. Se abre al añadir y con `data-shop-open`; se cierra con `data-shop-close` |
| `data-shop-lines` | Lista. Dentro, un `<template>` con un solo elemento: la línea |
| `data-line="…"` | Partes de la línea: `name`, `unit`, `total`, `quantity` (texto o `<input>`), `less`, `more`, `remove` |
| `<form data-shop-destination>` | Con los campos `country` y `postalCode` |
| `data-shop-text="…"` | `count`, `subtotal`, `shipping`, `tax-label`, `tax`, `total`, `status` |
| `data-shop-if="…"` | Se ve si se cumple alguno: `empty`, `filled`, `quoted`, `unquoted`, `ask` (a presupuesto), `business` (sin IVA por ser una empresa), `reminder` (casilla del aviso marcada), `status`, `error` |
| `data-shop-terms` | Casilla de las condiciones |
| `data-shop-invoice` | Casilla «Quiero recibir la factura». Solo sirve con `invoices.buyer: 'requested'`: muéstrala si `storefront.invoiceOnRequest` |
| `data-shop-company` | Datos de la empresa: `taxId`, `fiscalName` y `fiscalAddress` (`<textarea>`, una línea por renglón). Con un NIF escrito, los otros dos son obligatorios. Muéstralo si `storefront.taxId` |
| `data-shop-face` | Casilla de la factura por FACe. Muéstrala si `storefront.faceInvoices` |
| `data-shop-reminder` y `data-shop-reminder-email` | Casilla del [aviso de compra a medias](#compra-a-medias) y su campo de correo. Muéstralos si `storefront.recovery` |
| `data-shop-promotions` | Casilla para recibir [novedades](#contactos-y-brevo). Muéstrala si `storefront.promotions` |
| `data-shop-request="<campo>"` | Alrededor del formulario de la [petición de presupuesto](#presupuestos): escribe el carrito en ese campo oculto |
| `data-shop-pay` | Botón de pagar |

Puede haber varias copias (panel y página) y todas van a la par. El hueco de `status` lleva `role="status"` y está siempre en la página, no dentro de un `data-shop-if`: si aparece a la vez que el texto, el lector de pantalla no lo lee. Los botones traen su nombre accesible; no dejes el foco sin estilo.

Las casillas del aviso y de las novedades van siempre sin marcar.

Un producto `quoteOnly` también se añade al carrito: basta uno para que todo el carrito vaya a presupuesto.

El carrito vive en el navegador (`solea-shop-cart:v1`). El código postal, los datos de la empresa y el correo del aviso no se guardan en él. El campo del código postal admite letras (Países Bajos, Irlanda, Malta): no le pongas teclado numérico si vendes allí. Quien vuelve de Stripe trae `?commerce=success` o `cancel`; el carrito pregunta al servidor qué pasó y solo se vacía con el pago confirmado.

## Stripe

1. Clave restringida (`rk_`) con permiso de escritura en Checkout Sessions y en Refunds (lista «Charges and Refunds»), o la secreta. Sin el segundo, la tienda cobra pero el panel no puede devolver, y lo dice. Con `COMMERCE_ENV=test` solo se admiten claves de prueba; con `live`, solo reales.
2. Aviso (webhook) hacia `https://<web>/api/commerce/webhook`, **con la versión de API y los eventos del motor**, que exporta `sansolea/shop/server` (`STRIPE_VERSION` y `WEBHOOK_EVENTS`). El panel de Stripe usa la versión de la cuenta: créalo por API.

   ```sh
   curl https://api.stripe.com/v1/webhook_endpoints -u "$STRIPE_SECRET_KEY:" \
     -d url=https://<web>/api/commerce/webhook -d api_version=2026-12-16.endive \
     -d 'enabled_events[]=checkout.session.completed' \
     -d 'enabled_events[]=checkout.session.async_payment_succeeded' \
     -d 'enabled_events[]=checkout.session.async_payment_failed' \
     -d 'enabled_events[]=checkout.session.expired' \
     -d 'enabled_events[]=charge.refunded'
   ```

   La respuesta trae el `secret` (`whsec_…`) una sola vez: es `STRIPE_WEBHOOK_SECRET`.
3. Antes de publicar en real, una compra de prueba completa y otra cancelada.

Qué garantiza el servidor:

- El navegador solo manda productos, cantidades, destino y NIF. El total que vio se compara: si ya no es ese, se le enseña el nuevo y no se cobra.
- Un intento de compra es un pedido y una página de pago, aunque se pulse dos veces o se corte la conexión.
- Las unidades se reservan al abrir el pago, durante `sessionMinutes` (120 por defecto), y vuelven si se cancela o caduca. Antes de devolverlas se pregunta a Stripe: si alguien pagó y el aviso no llegó, el pedido queda pagado; si Stripe no contesta, siguen reservadas y se vuelve a preguntar en una hora.
- Quien abre un pago retiene esas unidades aunque no pague. Con muy pocas existencias, baja `sessionMinutes` (mínimo 30).
- Los avisos de otra web o de otra tienda de la misma cuenta de Stripe se contestan y se ignoran.
- Solo un aviso firmado por Stripe marca un pedido como pagado, y una sola vez. Debe coincidir en pedido, sesión, importe, moneda y entorno.
- Un aviso que llega antes que su pedido se guarda sin datos personales y se aplica después, con la dirección pedida otra vez a Stripe.
- La dirección, el contacto y los datos de la empresa se borran a los `deliveryRetentionDays` (seis años por defecto) de terminar el pedido; los de una compra sin pagar, a los 30 días.

Los pagos de la misma cuenta de Stripe que no son de la tienda se ignoran.

## Panel de pedidos

`/admin/orders/`, también en el menú del CMS. Entra quien edita la web (GitHub o el rol `editor` de `solea access`). Quien solo atiende formularios (rol `forms`) y el `FORMS_ADMIN_TOKEN` no pasan.

| Estado | Qué falta |
| --- | --- |
| Falta la dirección | «Preguntar a Stripe», que suele traerla |
| Por revisar | La dirección no es la que se usó para calcular el envío, faltan unidades o se devolvió una parte desde Stripe. «Está bien, prepararlo» sigue adelante; si no, se devuelve el dinero |
| Por preparar | «Empezar a fabricar» (opcional) o «Marcar como enviado» |
| En fabricación | «Marcar como enviado» |
| Enviado | Nada. El seguimiento se puede corregir; no sale otro correo |
| Cancelado | Nada |

- **Enviar** guarda transportista y seguimiento, los dos opcionales, y avisa al comprador.
- **Devolver dinero**, todo o por unidades, con el envío como una línea más. La decisión se guarda antes de pedírsela a Stripe y lleva su propio número: dos clics, dos personas o un corte son un solo reembolso. Mientras uno está sin confirmar no se abre otro, ni se envía el pedido. Las unidades vuelven a la venta si el pedido no se había enviado.
- **Cancelar** un pedido pagado exige devolver antes: devolverlo entero ya lo cancela. Uno sin pagar cierra su página de pago.
- Un reembolso hecho en Stripe también cambia el pedido, pero sin decir de qué artículos: el resto solo se puede devolver entero. Antes de cada devolución se pregunta a Stripe cuánto se ha devuelto ya: si es más de lo que consta, no devuelve nada, pone el pedido al día y pide decidir con la cifra nueva.
- **Documentos enviados**, con `documents: true` en `src/shop.ts`: una marca manual por pedido, para lo que se manda aparte.
- **Presupuestos** y **Contactos** son dos pestañas más, si la tienda los usa.
- **CSV** del filtro que se está viendo, con separador y decimales del idioma del navegador, para abrirlo en una hoja de cálculo.

Límite: un reembolso que Stripe acepta cuenta como hecho, aunque el medio de pago tarde días. Si el banco lo rechaza después (`refund.failed`), Stripe avisa por correo al titular de la cuenta; el panel sigue mostrándolo como hecho.

## Avisos

| Aviso | A quién | Cuándo |
| --- | --- | --- |
| Pedido nuevo, por revisar o reembolso hecho en Stripe | `COMMERCE_NOTIFY_TO` | Con el aviso de Stripe |
| `paid` | Comprador | Pago confirmado |
| `shipped` | Comprador | Al marcar el envío |
| `refunded` | Comprador | Con cada reembolso |
| Presupuesto | Cliente | Al enviarlo desde el panel |
| Compra a medias | Quien lo pidió | Una vez, al caducar el pago y pasar la espera |

En `src/shop.ts`, todo opcional:

```ts
notices: {
  merchant: 'full', // con nombre, contacto y dirección; 'summary' los deja en el panel; 'none' no avisa a la tienda
  language: 'es', // el de los avisos a la tienda
  buyer: { refunded: false }, // o false para no escribir al comprador
  senderName: 'Cordel',
  texts: { paid: { subject: { es: '…' }, intro: { es: '…' }, outro: { es: 'Preparamos los pedidos en **dos días**.' } } }
}
```

- Salen con las cuentas de `/admin/mail/`, tipos `commerce.merchant` y `commerce.buyer`, que solo existen en webs con tienda. `COMMERCE_NOTIFY_ACCOUNT` es la cuenta si el panel no elige otra.
- El aviso a la tienda lleva por defecto el nombre, el contacto, el NIF si lo dio y la dirección del comprador; el de reembolso, no. El motor borra esos datos de la base cuando toca, pero no del buzón: con `merchant: 'summary'` no salen del panel.
- Con `COMMERCE_ENV=test`, los del comprador van a `COMMERCE_NOTIFY_TO`: la dirección la escribió quien probaba y puede ser de cualquiera.
- Cada suceso tiene una fila y un correo. Un fallo pasajero se reintenta con esperas crecientes, doce veces.
- Sin cuenta o sin destinatario el aviso queda **retenido**, nunca como enviado. El panel lo dice arriba; una vez arreglado, «Enviar ahora».
- Si se corta cuando el correo podía haber salido, no se repite solo: el panel pide comprobarlo.
- El plan gratuito da 10 ms de CPU por petición y cifrar un correo gasta casi todo. Por eso cada correo sale en su propia petición: el Worker se llama a sí mismo en `/api/commerce/notices` con una firma. Si su dirección no le responde (un dominio que aún apunta a otro sitio), envía uno y el cron sigue con el resto cada media hora.
- Conecta el proveedor por su API (`smtp2go`, `brevo` o `resend`) y no por `smtp`: gasta menos en los peores casos. El correo de un presupuesto con su PDF, ocho envíos por cada vía en la demo con SMTP2GO: por SMTP, hasta 24 ms y mediana de 10; por la API, hasta 12 y mediana de 9. Lo que queda es, sobre todo, dibujar el PDF. A la clave le basta el permiso de enviar (`/email/send` en SMTP2GO). Cloudflare Email Sending no sirve para el comprador en el plan gratuito: solo llega a direcciones verificadas.

## Facturas

Por defecto la tienda no emite ninguna (`issuer: 'none'`): quien usa otro programa exporta los pedidos. Con `issuer: 'own'` las numera, las guarda y las envía ella:

```ts
seller: { name: 'Titular', taxId: '00000000T', address: ['Calle 1', '28001 Madrid'], email: 'hola@ejemplo.com' },
invoices: {
  issuer: 'own',
  // Sin valor por defecto: las decide la gestoría. Las cuatro distintas.
  series: { simplified: 'T', simplifiedCredit: 'RT', full: 'F', fullCredit: 'RF' },
  itemLabel: '{name} ({sku})', // también {code}
  logo: 'src/logo.svg',
  qr: true, // la dirección de la web; no es el QR de VERI*FACTU
  drive: 'Facturas de la web'
}
```

| Campo | Qué es |
| --- | --- |
| `yearly` | El año va en la serie (`T-2026-0001`) y el número vuelve a empezar cada enero. `false` lo quita |
| `digits`, `start` | Cifras del número (4) y primer número de cada serie (1), si ya se habían emitido otras |
| `language`, `timezone` | `es` o `en`, y la zona que decide el día (`Europe/Madrid`) |
| `shippingLabel`, `paymentText`, `exemptNote`, `footer` | Textos. `exemptNote` sale si algo va exento y lo escribe la gestoría; `paymentText: false` no imprime ninguno |
| `buyer` | Cuáles recibe el comprador por correo: `always`, `requested` (quien marca la casilla del carrito o da su NIF), `full` (solo con NIF) o `never`. La tienda las tiene todas en el panel |
| `drive`, `advisor` | Dos carpetas de Drive, la de la tienda y la de la gestoría |

El logo es un SVG de formas y colores planos: se convierte al publicar, y uno que no se puede imprimir detiene la publicación.

**Qué se emite.** Al cobrar, una simplificada, o una completa si el comprador dio su NIF en el carrito. Un pedido por revisar espera a que la tienda lo acepte, o a que se devuelva algo de él. Cada reembolso emite su rectificativa: con las líneas y el IVA de cada una si se hizo desde el panel, y repartida entre los tipos si se hizo en Stripe. La fecha es la del día en que se emite; si la venta o el reembolso fueron otro día, también sale ese.

**Domicilio.** La completa lleva el nombre y la dirección fiscal que la empresa escribe en el carrito, no la de entrega.

**No se cambian ni se borran**: lo impide la base. El número lo pone la misma orden que guarda la factura, así que dos a la vez no lo repiten ni lo saltan. Todas salen de una sola función, `issueInvoice` (`src/shop/server/invoices.ts`).

**Añadir un NIF después.** En el pedido, «Añadir el NIF» enseña un borrador y emite una completa que sustituye a la simplificada, por el mismo importe. Las dos quedan guardadas y el panel dice cuál está vigente. Si después hay un reembolso, sale la rectificativa de la primera y una completa en negativo que la sustituye. Con un reembolso anterior no se puede, y corregir una completa ya emitida, tampoco.

**Ventas anteriores.** Solo se facturan solas las compradas con `issuer: 'own'` ya publicado. Las demás tienen en su pedido el botón «Emitir la factura».

**Drive.** Usa la cuenta de Google elegida para Drive en `/admin/mail/`. Con un nombre, la web crea la carpeta en esa cuenta, y ahí se comparte con quien haga falta; dentro va una por año. Con `{ id: '…' }` usa una que ya existe, pero el permiso de la web (`drive.file`) solo abre las que creó ella misma u otra web con la misma credencial: si no puede, la copia queda retenida en Avisos con el motivo. Dos tiendas pueden compartir cuenta y carpeta: cada una reconoce sus archivos. En una tienda de prueba, la copia va a la subcarpeta `Pruebas` y la de la gestoría no se envía.

**Tienda de prueba.** Sus facturas llevan `PRUEBA-` delante de la serie. Un pedido hecho en pruebas lo sigue siendo si después se cambia `COMMERCE_ENV` a `live`: ni gasta números reales ni escribe a su comprador. Aun así, lo normal es estrenar la base al abrir.

Las facturas no llevan VERI*FACTU.

## Presupuestos

Para lo que no se cobra en la web: productos a medida, envíos pesados o destinos sin tarifa. Quien vende le pone precio en el panel y el cliente lo paga desde un enlace. No dependen de las facturas: valen también con `issuer: 'none'`.

```ts
seller: { … }, // quien firma; los mismos datos que en las facturas
quotes: {
  termsPath: '/condiciones/', // la página que se acepta al pagar
  transfer: { iban: 'ES91 2100 0418 4502 0005 1332' } // opcional; `holder` si el titular no es `seller.name`
}
```

| Campo | Qué es |
| --- | --- |
| `validityDays` | Días que se puede pagar (15), de 1 a 90. En cada presupuesto se puede cambiar |
| `language`, `timezone` | El idioma de partida (`es` o `en`) y la zona que decide el último día. Por defecto, los de las facturas |
| `note` | Texto que va en todos |
| `exemptNotes` | Motivos para ir sin IVA, además de los que ya tienen los destinos. Los escribe la gestoría |
| `shippingLabel`, `logo`, `qr` | Como en las facturas |

**La petición** es un formulario normal de la web, con un campo oculto y `enrich`:

```ts
defineForm({
  id: 'presupuesto', lang: 'es', subject: 'Petición de presupuesto', to: ['tienda@ejemplo.com'],
  // Qué campo es cada dato, para no volver a escribirlo en el panel. También `phone`, `business_name`, `tax_id`,
  // `line1`, `line2`, `locality`, `region` y `postal_code`.
  enrich: { type: 'commerce_quote', cart: 'Carrito', fields: { name: 'Nombre', email: 'Correo' } },
  fields: [
    { name: 'Nombre', type: 'text', required: true },
    { name: 'Correo', type: 'email', required: true },
    { name: 'Carrito', type: 'hidden' }
  ]
})
```

```astro
<div data-shop-if="filled" hidden data-shop-request="Carrito"><Form id="presupuesto" /></div>
```

El navegador solo manda productos y cantidades: los nombres y los precios los pone el servidor. El aviso que recibe la tienda dice por qué el carrito va a presupuesto y abre esa petición en el panel. El carrito no se vacía al pedirlo.

**En el panel**, pestaña «Presupuestos»: preparar una petición o hacer uno desde cero, con productos o líneas libres, envío, descuento, un tipo de IVA y nota. Se puede guardar a medias. Después:

- **Enviar.** El enlace se guarda antes de que salga el correo. Enviar otra vez sin cambios repite el mismo enlace con días nuevos.
- **Cambiar uno enviado** lo devuelve a borrador: el enlace deja de cobrar hasta que se vuelve a enviar.
- **Ha pagado por transferencia** crea el pedido pagado, igual que uno con tarjeta.
- **Cancelar** apaga el enlace.

**Nunca se cobra dos veces.** Cada versión tiene un único pago posible: dos pestañas o dos clics llegan a la misma página de Stripe. Antes de cambiar, cancelar o marcar la transferencia se cierra el pago abierto, y se comprueba. Si el cliente ya ha pagado, o Stripe no contesta, no se cambia nada y el panel lo dice. Si la tienda cambia de cuenta de Stripe, un presupuesto con un pago abierto en la antigua se queda bloqueado: haz uno nuevo. Lo mismo si un cargo bancario se queda semanas sin respuesta: Stripe es quien puede decir si ha fallado.

Lo que la web no puede impedir es que el cliente pague con tarjeta y además ordene la transferencia en su banco. El presupuesto le pide que use solo una; si llegan las dos, devuelve la transferencia.

**Límites.** Un solo tipo de IVA por presupuesto, de los que ya usa la tienda. Al quitar el IVA los precios no cambian solos: hay un botón para quitárselo a los del catálogo. Lo presupuestado no reserva ni descuenta existencias. Con tarjeta, desde 0,50 €. Devolver un pedido cobrado por transferencia solo lo apunta (y emite la rectificativa): el dinero se devuelve desde el banco.

## Compra a medias

Un solo correo a quien abrió el pago, no lo terminó y había pedido el aviso.

```ts
recovery: { consentVersion: 'v1', delayMinutes: 60 }
```

- Hace falta la casilla del carrito (`data-shop-reminder`), sin marcar. `consentVersion` es la versión de ese texto y se guarda con el pedido: cámbiala si cambia el texto.
- La espera (60 minutos si no se dice, hasta una semana) empieza cuando el pago caduca (`sessionMinutes`) o se cierra. El cron pasa cada media hora. Con `0` sale al momento, también a quien solo ha vuelto atrás para cambiar algo: vale para probar.
- No sale si esa persona compró después o abrió otro pago, si recibió otro en los últimos 7 días (o puede que lo recibiera) o si está de baja en los contactos.
- El enlace abre la web con el mismo carrito. Si ese navegador ya tiene otro, no lo cambia.
- El correo y el enlace se borran a los 30 días. Queda solo si se envió.

## Contactos y Brevo

Quien marca la casilla de las novedades (`data-shop-promotions`) y termina de pagar.

```ts
contacts: { consentVersion: 'v1', brevoListId: 7 } // sin `brevoListId`, solo se guardan
```

La pestaña «Contactos» los enseña, los descarga y los da de baja. Con `brevoListId` y `BREVO_API_KEY` se copian a esa lista:

- **Baja en la tienda**: sale de la lista de Brevo.
- **Baja en Brevo**: llega por un aviso (webhook) que se crea en Brevo, de tipo marketing y con el suceso `unsubscribed` (vale la baja de cualquiera de sus listas), hacia `https://<web>/api/commerce/audience/brevo?s=<BREVO_WEBHOOK_SECRET>`.
- Quien se dio de baja solo vuelve marcando otra vez la casilla. Si se dio de baja en Brevo, allí sigue bloqueado: hay que desbloquearlo en Brevo.
- Los pedidos de prueba no van nunca a Brevo.

## Rutas

| Ruta | Para qué |
| --- | --- |
| `POST /api/commerce/quote` | Total de un carrito. No guarda la compra; sí lo que contesten el transportista y VIES |
| `POST /api/commerce/checkout` | Crea el pedido y devuelve la página de pago. Cabecera `Idempotency-Key` |
| `GET /api/commerce/status/<pedido>` | Estado, solo para el navegador que compró |
| `POST /api/commerce/cancel/<pedido>` | Cierra la página de pago y devuelve las unidades |
| `POST /api/commerce/webhook` | Avisos de Stripe |
| `GET /api/commerce/quote/<enlace>` | La página de un presupuesto. `POST …/pay` abre su pago |
| `POST /api/commerce/audience/brevo` | Bajas que llegan de Brevo |
| `POST /api/commerce/notices` | Solo la propia web, con su firma: envía un correo |
| `GET /api/commerce/admin/orders` | Lista: `view`, `q`, `cursor`, `limit` |
| `GET /api/commerce/admin/orders/<pedido>` | Detalle |
| `POST /api/commerce/admin/orders/<pedido>/<acción>` | `manufacture`, `ship`, `tracking`, `review`, `cancel`, `sync`, `refund`, `documents`, `notice`, `invoice`, `taxid` (con `draft: true` devuelve el borrador en PDF), `resend` |
| `GET /api/commerce/admin/orders/<pedido>/invoices/<id>` | PDF de una factura |
| `GET /api/commerce/admin/eu-sales` | Ventas del año al resto de la UE |
| `GET /api/commerce/admin/export` | Filas para el CSV, de 100 en 100 |
| `GET` y `POST /api/commerce/admin/inventory` | Existencias |
| `GET` y `POST /api/commerce/admin/quotes` | Lista (con las peticiones pendientes) y guardar un presupuesto |
| `GET /api/commerce/admin/quotes/<id>` y `…/pdf` | Detalle y documento |
| `POST /api/commerce/admin/quotes/<id>/<acción>` | `send`, `transfer`, `cancel`, `mail` |
| `GET /api/commerce/admin/contacts` | Contactos. `POST …/unsubscribe` da de baja |
| `POST /api/commerce/admin/reconcile` | Pregunta a Stripe por lo pendiente |
| `POST /api/commerce/admin/outbox/dispatch` | Envía un aviso y dice cuántos quedan (`due`) |

Lo que cambia algo comprueba también el origen. `COMMERCE_ADMIN_TOKEN` (`Authorization: Bearer …`) solo abre las dos últimas; con él, `dispatch` no suelta los avisos retenidos.

El cron de la web cierra pagos abandonados (tres por turno, los que Stripe no avisó), aplica avisos pendientes de Stripe, averigua qué fue de los reembolsos sin confirmar, envía los correos que falten y borra direcciones, seguimientos, consultas antiguas, correos de compras a medias y los datos del cliente en presupuestos viejos.

## Datos guardados

Las migraciones de `migrations-shop/` solo añaden: nunca se cambia una publicada. El esquema es el de SanSoul 14.52.1, para poder traspasar una tienda con sus pedidos, más lo que añade el motor:

- `refunds`: un reembolso pedido desde el panel (`requested`, `done`, `failed`), como mucho uno abierto por pedido.
- `refund_items`: qué se devolvió. `item` es el producto, `shipping`, o `unassigned` cuando antes hubo un reembolso desde Stripe.
- `order_shipments`: transportista, seguimiento y fecha.
- `external_quotes`: lo que contestaron el transportista y VIES, unos minutos en uso y dos días guardado. La pregunta va cifrada con la sal: no dice ni el código postal ni el NIF.
- `order_rates`: la respuesta del transportista con la que se cobró el pedido y el código postal preguntado, que se borra con la dirección.
- `order_tax_evidence`: el justificante de VIES. Se conserva.
- `order_billing`: NIF, nombre y dirección fiscal del carrito. Se borran con la dirección; la factura guarda su copia.
- `order_delivery_details.id_document`: el DNI, NIE o NIF para la aduana.
- `quotes`: un presupuesto. `data_json` es lo escrito en el panel, `version` sube con cada envío distinto, `token_hash` es la huella del enlace (el enlace no se guarda) y `order_id` su único pago.
- `quote_outbox`: los correos de los presupuestos.
- `checkout_recoveries`: el aviso de compra a medias de un pedido. `email` se borra a los 30 días.
- `contacts`: quien aceptó recibir novedades, con la versión del texto y las bajas.
- `invoice_deliveries`: a dónde llegó cada factura (`buyer`, `drive`, `advisor`). Lo que falta por llegar está en `outbox`.

`invoices` es de SanSoul. `reference` dice qué es cada documento dentro de su pedido: `order` (la factura de la venta), `replacement` (la completa que la sustituye), `refund-<céntimos devueltos hasta entonces>` (rectificativa) y `replacement-refund-<…>` (la completa en negativo que sustituye a esa rectificativa).

`orders.snapshot_json` es lo comprado y no cambia nunca (lo impide la base). Importes en céntimos:

```jsonc
{
  "orderId": "…", "idempotencyKey": "…", "catalogRelease": "sha256 del catálogo",
  "currency": "eur", "minorUnit": 2, "createdAt": 0, "sessionExpiresAt": 0,
  "stockMode": "made_to_order", // o "finite" (todas las líneas reservan) o "mixed" (solo las de `tracked`)
  "locale": "es", // si el motor tiene textos en ese idioma
  "test": true, // solo si se compró con COMMERCE_ENV distinto de live
  "invoicing": "own", // si la tienda emitía facturas al comprarlo
  "invoiceRequested": true, // si pidió la factura en el carrito y la tienda solo envía las pedidas
  "faceInvoice": true, // si la pidió por FACe
  "quote": { "id": "…", "reference": "P-2026-0001", "version": 1 }, // si viene de un presupuesto; `stockMode` es "quote"
  "paymentMethod": "card", // o "transfer"; solo en presupuestos
  "rateId": "…", "postalKey": "…", // respuesta del transportista y huella del código postal, donde cobra él
  "vatId": "…", // respuesta de VIES, si fue sin IVA por ella
  "terms": { "version": "v1", "acceptedAt": 0 }, // si se piden
  "subtotalMinor": 0, "totalMinor": 0,
  "items": [{ "productId": "…", "sku": "…", "code": "…", "name": "…", "quantity": 1, "unitAmountMinor": 0, "lineTotalMinor": 0, "weightGrams": 0, "catalogUnitAmountMinor": 0, "tracked": true }],
  "totals": { "schemaVersion": 2, "policyVersion": "…", "destination": { "country": "ES", "zone": "…", "excludedPostalPrefixes": [], "includedPostalPrefixes": [], "exactPostalCode": true, "idDocument": true }, "business": true, "exemptNote": "…", "lines": [], "…": "desglose de impuestos y envío" }
}
```

`webhook_events.recovery_json` (`version: 1`) es un aviso sin pedido: `target` (`state`, `sessionId`, `paymentIntentId`, `refundAmount`, `amount`, `currency`), `metadataOrderId`, `clientReferenceId`, `amountTotal`, `amountReceived`, `amount` y `currency`. Se vacía al aplicarlo.

Quien cambie uno de estos formatos debe seguir leyendo los anteriores.

## Traspaso desde SanSoul

La base de una tienda de SanSoul sirve tal cual: no se copia, cambia de motor. **Solo uno puede trabajar con ella a la vez**, así que antes de cada cambio los dos tienen el cobro cerrado y el cron apagado, y la cola del que sale está vacía. Pon su ID en `COMMERCE_DB`, usa las mismas series de factura e importa las solicitudes ([formularios](formularios.md)).

```sh
pnpm exec solea shop-status --json > antes.json           # recuentos, importes y último número de cada serie
pnpm exec solea migrate --shop --desde-sansoul --check    # solo comprueba
pnpm exec solea migrate --shop --desde-sansoul
pnpm exec solea shop-status --compare antes.json          # «Igual que…», o qué ha cambiado
```

`--desde-sansoul` compara el esquema con el que conoce y, si algo no coincide, para sin escribir. Si coincide, apunta como hechas las migraciones que ya trae, aplica el resto y deja en su sitio lo que estaba a medias: un correo que quizá salió queda retenido, un presupuesto cuyo correo salió consta como enviado, y un pago rechazado con la página aún abierta vuelve a estar pendiente. También para si queda abierta la página de pago de un presupuesto que ya no es la vigente: podría cobrar un precio antiguo. Va antes de la primera publicación con esa base: `solea deploy` a secas fallaría al crear tablas que ya existen. Repetirlo no hace daño; hazlo también cuando el dominio y los avisos de Stripe ya lleguen a Soleá, antes de una hora. Entre tanto, que nadie devuelva dinero.

Los pagos abiertos en SanSoul se aplican al llegar su aviso. Su factura se emite con el botón del pedido, igual que la de las ventas que SanSoul no hubiera facturado. Tras un reembolso por importe hecho allí, solo se puede devolver el resto entero.

`solea migrate --shop --a-sansoul` es la vuelta: aparca los avisos que SanSoul no entiende hasta volver a Soleá, y se niega si queda un reembolso sin confirmar. SanSoul ve el total devuelto, no el desglose por artículo, y no deja enviar un pedido con una parte devuelta. No restaures una copia de la base para volver: borraría los pedidos y facturas posteriores.

Las tres órdenes trabajan con la base de Cloudflare, no con la local, y piden `CLOUDFLARE_API_TOKEN`.

## Límites

- 10 productos distintos y 10 unidades de cada uno por pedido.
- 20 intentos de pago por conexión cada 10 minutos, y 40 consultas nuevas al transportista o a VIES.
- D1 rechaza patrones `GLOB` de más de 50 bytes y consultas con más de 100 parámetros. Las pruebas usan la D1 de Miniflare, que también lo hace; otro SQLite no avisa.
