# SEO

Consulta la fila de la URL en `dna/seo.md`. Define título y descripción en la página, imagen y nombre comunes en `src/site.ts` y URL base en `astro.config.mjs`. El layout usa `Seo` y añade el nombre al título cuando es distinto. Genera datos estructurados con `schema` solo para hechos visibles y comprobados (abajo).

Ejecuta `pnpm build`. Revisa HTML, enlaces, canonical, idiomas, H1, textos alternativos, JSON-LD, sitemap, robots.txt y llms.txt. El auditor avisa si el título supera 70 caracteres o la descripción queda por debajo de 50 o supera 175. Distingue avisos de errores de compilación.

En `<Seo>`, `titleSuffix={false}` deja el título tal cual y `siteName` solo en `og:site_name`.

En `public/_redirects` escribe cada dirección antigua una vez, con o sin barra final: al compilar se añade la otra y un 301 de cada página sin barra (Workers respondería 307). `seo.slashRedirects: false` lo evita. Pon las reglas exactas antes de la primera con `*`: desde esa, Cloudflare solo admite 100 y descarta el resto sin avisar; la compilación lo dice.

No pongas en `public/` el archivo `google….html` de Search Console: Workers lo redirige y la verificación puede fallar. Usa el registro DNS o la etiqueta meta.

Conserva las rutas existentes o redirígelas y comprueba el destino, los parámetros y la ausencia de bucles. Si el canonical apunta fuera del sitio, revisa primero `site`.

## Qué se indexa y qué se enlaza

Una página con `noindex` no recibe enlaces HTML normales. Si merece un enlace normal, merece indexarse. Nunca uses `nofollow` para repartir autoridad.

- **Firma Sea Como SEO y políticas de tienda:** la firma y las páginas indexables de condiciones de venta, envíos y devoluciones se enlazan normalmente en la portada de cada idioma. En el interior se ofuscan.
- **Legales con `noindex`, redes, Google Maps, reseñas y botones de compartir:** se ofuscan también en portada. La política de privacidad del formulario abre una pestaña nueva para conservar los datos. En el JSON-LD de portada, declara las redes en `sameAs` y la ficha en `hasMap` de un `LocalBusiness` o en `location: { hasMap: … }` de la organización. [LocalBusiness en Schema.org](https://schema.org/LocalBusiness)
- **WhatsApp y Telegram:** se ofuscan en todas las páginas y llevan un botón que funciona sin JavaScript. **Teléfono y correo:** conserva los enlaces normales `tel:` y `mailto:`. `Email` protege del spam las direcciones públicas según la guía de correo.
- **Categorías, etiquetas y archivos sin contenido propio:** `noindex` y enlaces ofuscados. En webs nuevas, usa filtros dentro del listado cuando sea posible. Los artículos deben poder alcanzarse desde páginas indexables.
- **Buscador interno, mapa del sitio en HTML y otras páginas auxiliares `noindex`:** ofusca sus enlaces también en portada. Añade buscador si el cliente lo pide o hay mucho que buscar, por ejemplo, un catálogo o unas 30 páginas de contenido. El mapa en HTML puede servir si la paginación deja contenidos a más de 3 clics de la portada.
- **`sitemap.xml`:** solo direcciones indexables. Quedan fuera las páginas con `noindex` (en su `<meta>` o en `X-Robots-Tag` de `public/_headers`) y las que tienen el canonical en otra. La compilación no ve las páginas de servidor. En `seo.sitemapExtra` pon solo las indexables y comprueba el HTML y la cabecera de su respuesta.
- **`llms.txt`:** en «Legales» incluye aviso legal, privacidad y cookies aunque lleven `noindex`. Para rutas distintas o traducidas, añádelas en `seo.llms.legalPaths`. El `sameAs` de la organización en la portada alimenta «Perfiles sociales». Quedan fuera el 404, el panel y las rutas habituales de búsqueda y mapa del sitio en la raíz. Marca las rutas auxiliares personalizadas o traducidas con `noindex` para que también queden fuera.

Importa el componente con `import ObfuscatedLink from 'sansolea/astro/ObfuscatedLink.astro'`. Por defecto ofusca siempre. `mode="except-home"` enlaza normalmente en la raíz. En proyectos con i18n, pasa la portada del idioma con `home={getRelativeLocaleUrl(Astro.currentLocale ?? "es")}`, como en la plantilla.

Usa un nombre que diga qué se abre y dónde. Con `target="_blank"`, indica «se abre en otra pestaña» en el texto o en `aria-label`. El botón tiene foco nativo y se activa con Enter, clic, Ctrl/Cmd y botón central.

Para el contacto, añade `fallback="message"` con una URL `https://wa.me/<número>` o `https://t.me/<usuario>`. Con JavaScript abre el destino directamente. Si el script falta, un formulario GET envía los parámetros en otra pestaña. Coloca el botón fuera de párrafos y de otros formularios. Para compartir una página, usa el modo ofuscado habitual sin respaldo de mensajería. Con la CSP del motor, se permiten en `form-action` los destinos y redirecciones de mensajería en la página que tiene el botón. Si añades una CSP propia, permite esos destinos también en ella. [Directiva form-action](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/form-action)

La auditoría comprueba los destinos internos y sus anclas. Avisa si una indexable recibe solo enlaces ofuscados o queda fuera de las rutas indexables desde la portada. También avisa de enlaces HTML a páginas `noindex` y de `nofollow` internos y externos.

## Datos estructurados

Usa los constructores de `schema` (`import { schema } from 'sansolea/astro'`) y pásalos a `<Seo jsonLd={…}>`. Sus campos obligatorios son los que Google exige, más `availability` en las ofertas, que Google solo recomienda pero es el aviso más habitual. Al compilar, la auditoría revisa cada página indexable:

- **Error, rompe la compilación** (si el cambio se guardó en el CMS, solo avisa: `docs/cms.md`)**:** falta algo que Google exige, un valor o una fecha no valen, una URL es relativa o no existe en el sitio, un `@id` no lo define nadie, el tipo no existe en schema.org.
- **Aviso, con página y campo:** falta algo recomendado, una propiedad no corresponde al tipo, un `@id` solo se define en otra página (Google no une páginas) o algo marcado no se lee en la página. Una lista que apunta a muchas páginas sale en una sola línea.

Ante un aviso, por este orden: usa el dato si el proyecto lo tiene, pídelo al cliente o justifica la omisión en `astro.config.mjs`. **No inventes** valoraciones, disponibilidad, plazos ni precios para callarlo.

```js
sansolea({ seo: { schemaOmit: { 'Product.gtin': 'Fabricación propia, sin código de barras' } } })
```

La clave es la que muestra el aviso (`Tipo.campo`). `schemaOmit` solo calla avisos, nunca errores.

### Qué constructor usar

| Página | Constructor | Notas |
|---|---|---|
| Portada | `webSite` + `organization` | En `type`, el subtipo más concreto que sea cierto (`Dentist`, `OnlineStore`…). Un negocio con local necesita `address`; añade `hours`, `geo`, `telephone`, `priceRange`. |
| Servicio, o producto sin precio público | `service` | Sin resultado propio en Google. No admite valoraciones. |
| Ficha de un producto | `product` o `productGroup` (tallas, colores) | Solo en la ficha, no en listados. `availability` es obligatorio: el estado real del stock. |
| Envíos y devoluciones | `organization({ type: 'OnlineStore', shipping, returns })` | Una vez, en la página que los explica; cubre todos los productos. Si varían por producto, en su oferta. |
| Entrada de blog | `article` + `breadcrumbs` | Autor real con `url`, o la organización si firma ella. Fechas con zona horaria. |
| Evento | `event` | Una página por evento, con lugar físico. |
| Página cuyo contenido principal es un vídeo | `video` | Miniatura, fecha con hora y zona, `embedUrl` o `contentUrl`. |
| Preguntas frecuentes | `faq` | Opcional: Google ya no las muestra. |

Para enlazar elementos de la misma página, `schema.graph(…)`, `id` y `schema.ref(id)`. La auditoría solo ve el HTML compilado: no añadas datos estructurados con JavaScript, y comprueba con las herramientas de abajo las páginas generadas en el servidor.

### Qué pide Google

Comprobado el 23/12/2026 en su documentación. Si un requisito cambia, actualiza `schema-audit.ts` y esta tabla en el paquete.

| Tipo | Obligatorio | Recomendado que se avisa |
|---|---|---|
| [Producto (fragmento)](https://developers.google.com/search/docs/appearance/structured-data/product-snippet) | `name` y una de `offers`, `review`, `aggregateRating`; en la oferta, `price` | `availability`, `priceCurrency` (aquí se exige) |
| [Producto (ficha de comerciante)](https://developers.google.com/search/docs/appearance/structured-data/merchant-listing) | `name`, `image`, `offers` con `price` > 0 y `priceCurrency` | `description`, `brand`, `gtin` o `mpn`, `availability`, envío, devoluciones |
| [Variantes](https://developers.google.com/search/docs/appearance/structured-data/product-variants) | `name`; cada variante, `sku` o `gtin` | `productGroupID`, `variesBy`, `hasVariant` |
| [Envío](https://developers.google.com/search/docs/appearance/structured-data/shipping-policy) | en la oferta: tarifa, destino y plazos; en la tienda: `shippingConditions` | plazos de preparación y tránsito |
| [Devoluciones](https://developers.google.com/search/docs/appearance/structured-data/return-policy) | país y categoría (y días, si hay plazo), o un enlace a la política de la tienda | `returnPolicyCountry`, `returnFees`, `returnMethod` |
| [Negocio local](https://developers.google.com/search/docs/appearance/structured-data/local-business) | `name`, `address` | `telephone`, `url`, `geo` (5 decimales), horario, `priceRange`, `image` |
| [Organización](https://developers.google.com/search/docs/appearance/structured-data/organization) | nada | `name`, `url`, `logo` |
| [Migas](https://developers.google.com/search/docs/appearance/structured-data/breadcrumb) | `position`, `name` e `item` en cada nivel (el último puede ir sin `item`) | dos niveles o más |
| [Artículo](https://developers.google.com/search/docs/appearance/structured-data/article) | nada | `headline`, `image`, `datePublished`, `author` con `url` |
| [Evento](https://developers.google.com/search/docs/appearance/structured-data/event) | `name`, `startDate`, `location` física con `address` | fin, descripción, imagen, estado, entradas, organizador, artista |
| [Vídeo](https://developers.google.com/search/docs/appearance/structured-data/video) | `name`, `thumbnailUrl`, `uploadDate` | `description`, `duration`, `contentUrl` o `embedUrl` |
| [Reseñas](https://developers.google.com/search/docs/appearance/structured-data/review-snippet) | autor (≤ 100 caracteres), nota; en la media, número de reseñas | – |

También se comprueban los requisitos de `ProfilePage`, `QAPage`, `Course`, `SoftwareApplication` y `Recipe`. `aggregateRating` y `review` son recomendables en un producto, pero no se avisa si faltan: solo se marcan si hay reseñas reales de compradores a la vista. Search Console seguirá mostrando esos dos avisos en productos sin reseñas: es una omisión correcta y no impide que el producto aparezca.

**Lo que Google ya no muestra** ([cambios](https://developers.google.com/search/updates)): preguntas frecuentes (desde el 7/5/2026), información de curso, vídeo educativo, salario estimado, anuncio especial y ficha de vehículo (2025), ejercicios prácticos (enero de 2026) y eventos solo en línea (junio de 2025). El marcado sigue siendo válido, pero no da resultado enriquecido.

**Reseñas del propio negocio:** Google no da estrellas a un `LocalBusiness` u `Organization` por reseñas publicadas en su propia web, tampoco con un widget de Google o Facebook. Enséñalas en la página y no las marques.

### Comprobación final

Con la página publicada, pasa una URL de cada tipo por la [prueba de resultados enriquecidos](https://search.google.com/test/rich-results) y por [validator.schema.org](https://validator.schema.org/).
