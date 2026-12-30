# Tienda de ejemplo

«Cordel», una tienda inventada que usa todo lo de [docs/tienda.md](../../docs/tienda.md): un producto normal, uno con existencias, uno pesado y uno solo a presupuesto. No va en el paquete de npm.

Publicada, con Stripe en modo prueba, en https://sansolea-tienda.example-2d2.workers.dev. No vende nada: se paga con la tarjeta 4242 4242 4242 4242, cualquier fecha futura y cualquier código. Los pedidos se ven en `/admin/orders/`; los avisos, también los del comprador, van a la dirección de `COMMERCE_NOTIFY_TO`. Emite sus propias facturas, con datos y series inventados. La red a medida se pide en `/presupuesto/` y se presupuesta en la pestaña «Presupuestos». El envío a la UE usa precios reales de Packlink, y los NIF van al servicio de pruebas de VIES: `FR100` es válido, `FR200` no lo es y `FR300` no responde.

```sh
pnpm pack --out examples/tienda/sansolea.tgz   # desde la raíz del repositorio
cd examples/tienda && pnpm install
pnpm db:migrate:local && pnpm dev              # .dev.vars con los secretos de cloudflare.config.ts
```
