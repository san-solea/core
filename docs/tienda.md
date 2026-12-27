# Tienda

Catálogo en archivos, carrito, envío e impuestos calculados en el servidor y pago con Stripe. Es opcional: sin la opción `shop`, la web no carga nada de esto.

Estado: primera fase. Todavía no hay panel de pedidos, correos, facturas ni reembolsos desde la web; los pedidos se ven en Stripe y en la D1.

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
   STRIPE_WEBHOOK_SECRET: bindings.secret()
   ```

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

**Existencias.** El `stock` del archivo solo cuenta en la primera venta del producto. Desde entonces manda la base: cambiar el archivo no repone. Para reponer, hasta que haya panel: `UPDATE inventory SET on_hand = 20 WHERE product_id = '…'`. `on_hand` incluye lo ya vendido desde el principio: lo libre es `on_hand` menos las reservas `held` y `committed`.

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
| `data-shop-pay` | Botón de pagar |

Puede haber varias copias (panel y página) y todas van a la par. El hueco de `status` lleva `role="status"` y está siempre en la página, no dentro de un `data-shop-if`: si aparece a la vez que el texto, el lector de pantalla no lo lee. Los botones traen su nombre accesible; no dejes el foco sin estilo.

El carrito vive en el navegador (`solea-shop-cart:v1`). El código postal no se guarda. Quien vuelve de Stripe trae `?commerce=success` o `cancel`; el carrito pregunta al servidor qué pasó y solo se vacía con el pago confirmado.

## Stripe

1. Clave restringida (`rk_`) con permiso de escritura en Checkout Sessions, o la secreta. Con `COMMERCE_ENV=test` solo se admiten claves de prueba; con `live`, solo reales.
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

## Rutas

| Ruta | Para qué |
| --- | --- |
| `POST /api/commerce/quote` | Total de un carrito. No guarda nada |
| `POST /api/commerce/checkout` | Crea el pedido y devuelve la página de pago. Cabecera `Idempotency-Key` |
| `GET /api/commerce/status/<pedido>` | Estado, solo para el navegador que compró |
| `POST /api/commerce/cancel/<pedido>` | Cierra la página de pago y devuelve las unidades |
| `POST /api/commerce/webhook` | Avisos de Stripe |

El cron de la web cierra pagos abandonados (tres por turno, los que Stripe no avisó), aplica avisos pendientes y borra direcciones antiguas.

## Datos guardados

Las migraciones de `migrations-shop/` solo añaden: nunca se cambia una publicada. El esquema es el de SanSoul 14.52, para poder traspasar una tienda con sus pedidos.

`orders.snapshot_json` es lo comprado y no cambia nunca (lo impide la base). Importes en céntimos:

```jsonc
{
  "orderId": "…", "idempotencyKey": "…", "catalogRelease": "sha256 del catálogo",
  "currency": "eur", "minorUnit": 2, "createdAt": 0, "sessionExpiresAt": 0,
  "stockMode": "made_to_order", // o "finite" (todas las líneas reservan) o "mixed" (solo las de `tracked`)
  "locale": "es", // si el motor tiene textos en ese idioma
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
