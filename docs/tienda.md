# Tienda

Catálogo en archivos, carrito, envío e impuestos calculados en el servidor y pago con Stripe. Es opcional: sin la opción `shop`, la web no carga nada de esto.

Estado: tercera fase. Hay catálogo, pago, panel de pedidos, avisos por correo, reembolsos y facturas. Todavía no hay presupuestos ni descuentos.

## Montarla

1. `src/shop.ts`, con la moneda, los destinos y las tarifas. Los importes van en euros y los tipos en tanto por ciento:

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

   const site = createSiteWorker({ forms, shop: createShopServer(catalog) })
   ```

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
   COMMERCE_ADMIN_TOKEN: bindings.secret() // opcional: automatizaciones; 32 caracteres o más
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
| `weightGrams` | Peso con embalaje. Hace falta donde el envío va por peso |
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
- `shipping`: `amount` fijo o `tiers` por peso; `maxKg` y `maxUnits` como límite. Lo que se pasa queda a presupuesto.
- `zones`: comienzos de código postal con reglas propias, hasta 1000 por lista. `excludedPostalPrefixes`: lugares donde solo se vende a presupuesto.
- La dirección se escribe en Stripe, después de calcular el precio. Si cae fuera de la zona calculada, el pedido queda pagado y retenido (`inventory_exception`), para que lo revise quien vende.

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
| `data-shop-if="…"` | Se ve si se cumple alguno: `empty`, `filled`, `quoted`, `unquoted`, `ask` (a presupuesto), `status`, `error` |
| `data-shop-terms` | Casilla de las condiciones |
| `data-shop-invoice` | Casilla «Quiero recibir la factura». Solo sirve con `invoices.buyer: 'requested'`: muéstrala si `storefront.invoiceOnRequest` |
| `data-shop-pay` | Botón de pagar |

Puede haber varias copias (panel y página) y todas van a la par. El hueco de `status` lleva `role="status"` y está siempre en la página, no dentro de un `data-shop-if`: si aparece a la vez que el texto, el lector de pantalla no lo lee. Los botones traen su nombre accesible; no dejes el foco sin estilo.

El carrito vive en el navegador (`solea-shop-cart:v1`). El código postal no se guarda. Quien vuelve de Stripe trae `?commerce=success` o `cancel`; el carrito pregunta al servidor qué pasó y solo se vacía con el pago confirmado.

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

- El navegador solo manda productos, cantidades y destino. El total que vio se compara: si ya no es ese, se le enseña el nuevo y no se cobra.
- Un intento de compra es un pedido y una página de pago, aunque se pulse dos veces o se corte la conexión.
- Las unidades se reservan al abrir el pago, durante `sessionMinutes` (120 por defecto), y vuelven si se cancela o caduca. Antes de devolverlas se pregunta a Stripe: si alguien pagó y el aviso no llegó, el pedido queda pagado; si Stripe no contesta, siguen reservadas y se vuelve a preguntar en una hora.
- Quien abre un pago retiene esas unidades aunque no pague. Con muy pocas existencias, baja `sessionMinutes` (mínimo 30).
- Los avisos de otra web o de otra tienda de la misma cuenta de Stripe se contestan y se ignoran.
- Solo un aviso firmado por Stripe marca un pedido como pagado, y una sola vez. Debe coincidir en pedido, sesión, importe, moneda y entorno.
- Un aviso que llega antes que su pedido se guarda sin datos personales y se aplica después, con la dirección pedida otra vez a Stripe.
- La dirección y el contacto se borran a los `deliveryRetentionDays` (seis años por defecto) de terminar el pedido.

Los pagos de la misma cuenta de Stripe que no son de la tienda se ignoran.

## Panel de pedidos

`/admin/orders/`, también en el menú del CMS. Entra quien edita la web (GitHub o el rol `editor` de `solea access`). Quien solo atiende formularios (rol `forms`) y el `FORMS_ADMIN_TOKEN` no pasan.

| Estado | Qué falta |
| --- | --- |
| Falta la dirección | «Preguntar a Stripe», que suele traerla |
| Por revisar | La dirección cae fuera de la zona cobrada, faltan unidades o se devolvió una parte desde Stripe. «Está bien, prepararlo» sigue adelante; si no, se devuelve el dinero |
| Por preparar | «Empezar a fabricar» (opcional) o «Marcar como enviado» |
| En fabricación | «Marcar como enviado» |
| Enviado | Nada. El seguimiento se puede corregir; no sale otro correo |
| Cancelado | Nada |

- **Enviar** guarda transportista y seguimiento, los dos opcionales, y avisa al comprador.
- **Devolver dinero**, todo o por unidades, con el envío como una línea más. La decisión se guarda antes de pedírsela a Stripe y lleva su propio número: dos clics, dos personas o un corte son un solo reembolso. Mientras uno está sin confirmar no se abre otro, ni se envía el pedido. Las unidades vuelven a la venta si el pedido no se había enviado.
- **Cancelar** un pedido pagado exige devolver antes: devolverlo entero ya lo cancela. Uno sin pagar cierra su página de pago.
- Un reembolso hecho en Stripe también cambia el pedido, pero sin decir de qué artículos: el resto solo se puede devolver entero.
- **Documentos enviados**, con `documents: true` en `src/shop.ts`: una marca manual por pedido, para lo que se manda aparte.
- **CSV** del filtro que se está viendo, con separador y decimales del idioma del navegador, para abrirlo en una hoja de cálculo.

Límite: un reembolso que Stripe acepta cuenta como hecho, aunque el medio de pago tarde días. Si el banco lo rechaza después (`refund.failed`), Stripe avisa por correo al titular de la cuenta; el panel sigue mostrándolo como hecho.

## Avisos

| Aviso | A quién | Cuándo |
| --- | --- | --- |
| Pedido nuevo, por revisar o reembolso hecho en Stripe | `COMMERCE_NOTIFY_TO` | Con el aviso de Stripe |
| `paid` | Comprador | Pago confirmado |
| `shipped` | Comprador | Al marcar el envío |
| `refunded` | Comprador | Con cada reembolso |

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

**Qué se emite.** Al cobrar, una simplificada, o una completa si el comprador dio su NIF al pagar. Un pedido por revisar espera a que la tienda lo acepte, o a que se devuelva algo de él. Cada reembolso emite su rectificativa: con las líneas y el IVA de cada una si se hizo desde el panel, y repartida entre los tipos si se hizo en Stripe. La fecha es la del día en que se emite; si la venta o el reembolso fueron otro día, también sale ese.

**Domicilio.** La completa de quien da su NIF al pagar lleva la dirección de entrega. Mientras el carrito no pida la fiscal, no abras una tienda real con `taxId: true`: añade el NIF desde el panel, donde sí se escribe.

**No se cambian ni se borran**: lo impide la base. El número lo pone la misma orden que guarda la factura, así que dos a la vez no lo repiten ni lo saltan. Todas salen de una sola función, `issueInvoice` (`src/shop/server/invoices.ts`).

**Añadir un NIF después.** En el pedido, «Añadir el NIF» enseña un borrador y emite una completa que sustituye a la simplificada, por el mismo importe. Las dos quedan guardadas y el panel dice cuál está vigente. Si después hay un reembolso, sale la rectificativa de la primera y una completa en negativo que la sustituye. Con un reembolso anterior no se puede, y corregir una completa ya emitida, tampoco.

**Ventas anteriores.** Solo se facturan solas las compradas con `issuer: 'own'` ya publicado. Las demás tienen en su pedido el botón «Emitir la factura».

**Drive.** Usa la cuenta de Google elegida para Drive en `/admin/mail/`. Con un nombre, la web crea la carpeta en esa cuenta, y ahí se comparte con quien haga falta; dentro va una por año. Con `{ id: '…' }` usa una que ya existe, pero el permiso de la web (`drive.file`) solo abre las que creó ella misma u otra web con la misma credencial: si no puede, la copia queda retenida en Avisos con el motivo. Dos tiendas pueden compartir cuenta y carpeta: cada una reconoce sus archivos. En una tienda de prueba, la copia va a la subcarpeta `Pruebas` y la de la gestoría no se envía.

**Tienda de prueba.** Sus facturas llevan `PRUEBA-` delante de la serie. Un pedido hecho en pruebas lo sigue siendo si después se cambia `COMMERCE_ENV` a `live`: ni gasta números reales ni escribe a su comprador. Aun así, lo normal es estrenar la base al abrir.

Las facturas no llevan VERI*FACTU.

## Rutas

| Ruta | Para qué |
| --- | --- |
| `POST /api/commerce/quote` | Total de un carrito. No guarda nada |
| `POST /api/commerce/checkout` | Crea el pedido y devuelve la página de pago. Cabecera `Idempotency-Key` |
| `GET /api/commerce/status/<pedido>` | Estado, solo para el navegador que compró |
| `POST /api/commerce/cancel/<pedido>` | Cierra la página de pago y devuelve las unidades |
| `POST /api/commerce/webhook` | Avisos de Stripe |
| `POST /api/commerce/notices` | Solo la propia web, con su firma: envía un correo |
| `GET /api/commerce/admin/orders` | Lista: `view`, `q`, `cursor`, `limit` |
| `GET /api/commerce/admin/orders/<pedido>` | Detalle |
| `POST /api/commerce/admin/orders/<pedido>/<acción>` | `manufacture`, `ship`, `tracking`, `review`, `cancel`, `sync`, `refund`, `documents`, `notice`, `invoice`, `taxid` (con `draft: true` devuelve el borrador en PDF), `resend` |
| `GET /api/commerce/admin/orders/<pedido>/invoices/<id>` | PDF de una factura |
| `GET /api/commerce/admin/export` | Filas para el CSV, de 100 en 100 |
| `GET` y `POST /api/commerce/admin/inventory` | Existencias |
| `POST /api/commerce/admin/reconcile` | Pregunta a Stripe por lo pendiente |
| `POST /api/commerce/admin/outbox/dispatch` | Envía un aviso y dice cuántos quedan (`due`) |

Lo que cambia algo comprueba también el origen. `COMMERCE_ADMIN_TOKEN` (`Authorization: Bearer …`) solo abre las dos últimas; con él, `dispatch` no suelta los avisos retenidos.

El cron de la web cierra pagos abandonados (tres por turno, los que Stripe no avisó), aplica avisos pendientes de Stripe, averigua qué fue de los reembolsos sin confirmar, envía los correos que falten y borra direcciones y seguimientos antiguos.

## Datos guardados

Las migraciones de `migrations-shop/` solo añaden: nunca se cambia una publicada. El esquema es el de SanSoul 14.52, para poder traspasar una tienda con sus pedidos, más lo que añade el motor:

- `refunds`: un reembolso pedido desde el panel (`requested`, `done`, `failed`), como mucho uno abierto por pedido.
- `refund_items`: qué se devolvió. `item` es el producto, `shipping`, o `unassigned` cuando antes hubo un reembolso desde Stripe.
- `order_shipments`: transportista, seguimiento y fecha.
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
  "terms": { "version": "v1", "acceptedAt": 0 }, // si se piden
  "subtotalMinor": 0, "totalMinor": 0,
  "items": [{ "productId": "…", "sku": "…", "code": "…", "name": "…", "quantity": 1, "unitAmountMinor": 0, "lineTotalMinor": 0, "weightGrams": 0, "catalogUnitAmountMinor": 0, "tracked": true }],
  "totals": { "schemaVersion": 2, "policyVersion": "…", "destination": { "country": "ES", "zone": "…", "excludedPostalPrefixes": [], "includedPostalPrefixes": [] }, "lines": [], "…": "desglose de impuestos y envío" }
}
```

`webhook_events.recovery_json` (`version: 1`) es un aviso sin pedido: `target` (`state`, `sessionId`, `paymentIntentId`, `refundAmount`, `amount`, `currency`), `metadataOrderId`, `clientReferenceId`, `amountTotal`, `amountReceived`, `amount` y `currency`. Se vacía al aplicarlo.

Quien cambie uno de estos formatos debe seguir leyendo los anteriores.

## Límites

- 10 productos distintos y 10 unidades de cada uno por pedido.
- 20 intentos de pago por conexión cada 10 minutos.
- D1 rechaza patrones `GLOB` de más de 50 bytes y consultas con más de 100 parámetros. Las pruebas usan la D1 de Miniflare, que también lo hace; otro SQLite no avisa.
