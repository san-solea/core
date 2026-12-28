# Segunda tienda de ejemplo

«Drill & Dibble», semillas inventadas. Comprueba que otra tienda se monta con datos y diseño, sin tocar el motor: en inglés, con existencias reales, un solo país (Irlanda), sin facturas propias (`issuer: 'none'`) y con presupuestos. Cómo se monta: [docs/tienda.md](../../docs/tienda.md). No va en el paquete de npm.

Publicada, con Stripe en modo prueba, en https://sansolea-tienda-2.example-2d2.workers.dev. No vende nada: se paga con la tarjeta 4242 4242 4242 4242. Los correos, también los del comprador, van a `COMMERCE_NOTIFY_TO`.

Se compila y se despliega como [la primera](../tienda/README.md).
