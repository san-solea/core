# Instrucciones para agentes

## Este proyecto

@@title@@. Lee `dna/index.md` antes de escribir textos o diseñar.

Añade aquí lo propio del proyecto (decisiones, excepciones, pendientes). `solea update` no toca esta parte.

<!-- sansolea:inicio — gestionado por `solea update`; no editar a mano -->
## Sistema (sansolea)

Web estática en Astro 7, desplegada en un Worker de Cloudflare (plan Free) con D1. El paquete `sansolea` aporta formularios, correo, paneles de administración, CMS y SEO. Documentación del paquete: `node_modules/sansolea/README.md`.

### Mapa

- `src/pages/`: una página = un archivo `.astro`. Sin page builder ni YAML de secciones: el diseño se escribe en código.
- `src/layouts/Base.astro`: `<head>` con `<Seo>` y `<Analytics>`, cabecera, pie. `src/site.ts`: nombre, descripción por defecto, imagen para compartir, analítica (`analytics`) y textos de la interfaz por idioma.
- `src/styles/global.css`: tokens del sistema de diseño en `@theme` (Tailwind 4). Colores, fuentes y espacios se cambian ahí, no en cada página.
- `src/content/` + `src/content.config.ts`: colecciones en Markdown (blog). Lo editable desde `/admin/` está en `public/admin/config.yml`: mantener ambos en sincronía.
- `src/forms.ts`: formularios (`defineForm`). En la página, `<Form id="…" />` de `sansolea/astro/Form.astro` (sin estilos: se los da la página).
- `src/worker.ts`: entrada del Worker. Rutas propias en `/api/...`: envolver `site.fetch` ahí.
- `cloudflare.config.ts`: cuenta, Worker, D1, KV, secretos y cron. `db/migrations/`: migraciones D1 propias (`cf d1 migrations create`).
- `provision.json`: dominio propio, alias, espejo de Netlify (`netlify`) y datos de agencia que usa `solea provision`.
- `dna/`: negocio, marca, copy, SEO. `public/`: archivos servidos tal cual (`uploads/` = medios del CMS).

### Comandos

- `pnpm dev` (servidor local), `pnpm check` (tipos y plantillas), `pnpm build` (compila y audita el SEO), `pnpm preview` (Worker local con D1 local).
- `pnpm db:migrate:local` antes de probar formularios en local. En local, `.dev.vars` lleva `FORMS_GRANT_KEY` (no se sube).
- Publicar: commit y push a `main`. El CI ejecuta `solea deploy` (check, build, migraciones y despliegue) el espejo de Netlify si lo hay (`solea mirror`) y después Lighthouse (≥ 95 en las cuatro categorías).
- `solea provision` (plan; `--apply` ejecuta, repetir es seguro): cuenta, D1, repositorio, CI, dominio propio (`--production`, toca DNS: con aprobación), espejo de Netlify (`--netlify sitio`) y, con `--agency`, lo de la agencia (GitHub, GitLab, GA4, Search Console, Drive, correo).
- `solea update`: trae los archivos gestionados de la versión instalada (este bloque y el workflow). `solea eject`: copia el paquete a `vendor/sansolea` para no depender de npm.

### Reglas

- La compilación **falla** si una página no tiene `lang`, `<title>`, description, canonical, `<h1>` o `alt` en las imágenes, si hay enlaces o anclas internos rotos o hreflang mal formado. Arreglar la causa; `ignoreLinks` solo para rutas que no son páginas prerenderizadas.
- Cada página pasa por `Base` con un `title` (sin el nombre del sitio, se añade solo) y una `description` propia de 70 a 160 caracteres. Datos estructurados con `schema` de `sansolea/astro` (`organization`, `webSite`, `article`, `breadcrumbs`, `faq`).
- Imágenes: en `src/assets/` con `<Image>`/`<Picture>` de `astro:assets` (genera AVIF/WebP y `srcset`); en `public/` solo lo que deba servirse tal cual. Subir originales razonables (≤ 2.500 px de lado largo).
- Iconos: SVG como componente (`import Icono from '@material-symbols/svg-400/outlined/menu.svg'` → `<Icono width={24} height={24} aria-hidden="true" />`), nunca fuentes de iconos.
- Fuentes: `fonts` de `astro.config.mjs` (las descarga y las sirve el propio sitio) + `<Font>` de `astro:assets` en el `<head>`; enlazar su variable en `--font-sans`/`--font-display`.
- JavaScript: solo el imprescindible (`<script>` de Astro). Preact solo para piezas con estado complejo.
- Idiomas: español sin prefijo. Para otro idioma, añadirlo a `i18n.locales`, crear `src/pages/<idioma>/`, sus textos en `src/site.ts` y `alternates` en `<Seo>` (cada versión enlaza a todas, ella incluida).
- Formularios: el servidor aplica `required`, `showIf` y `reqIf`; un envío que no cumple queda en revisión en `/admin/forms/`. Los envíos se guardan en D1 aunque no haya remitente de correo configurado.
- Correo de los formularios: Cloudflare Email Sending si el dominio está en la misma cuenta (`MAIL_SEND: bindings.sendEmail()` y `MAIL_CLOUDFLARE: bindings.text('web@dominio')`), o una cuenta SMTP, Resend o Gmail desde `/admin/mail/`.
- Textos legales: `src/pages/aviso-legal.astro` y `privacidad.astro` toman al titular de `legal` en `src/site.ts`. Completarlos (y revisarlos si el sitio usa analítica, cookies o pagos) antes de pasar al dominio propio; mientras falten datos muestran «[pendiente]».
- Analítica: `analytics` en `src/site.ts` (`ga4` y/o `custom` para otro sistema). Los clics en teléfono, WhatsApp, correo y mapas y los formularios enviados cuentan como `contact`; otro elemento, con `data-track` (`data-track="none"` lo excluye).
- Secretos: nunca en el repositorio. En producción, `cf workers secrets update`; en local, `.dev.vars`.
- Plan Free: Worker ≤ 3 MiB comprimido, KV 1.000 escrituras al día, D1 5 GB. No añadir dependencias pesadas al Worker.
- `/admin/`: si la organización de GitHub restringe las aplicaciones OAuth, hay que aprobar la del relay de inicio de sesión de Sveltia para poder guardar.

### Pautas de interfaz

Mínimos de cualquier web del sistema, sea cual sea su diseño. Un proyecto puede apartarse de una si su `dna/` lo justifica. Soluciones ya probadas (profundidad con giroscopio, correos protegidos, sprite de iconos, subrayados animados, contadores) y sus trampas: `node_modules/sansolea/RECETAS.md`.

- Iconos en SVG, nunca caracteres como ↗ ★ × ‹ › + ← → (cada sistema y fuente los dibuja distinto, a veces como emoji). Cada icono se define una vez por página (`<symbol>` en un `<svg>` oculto al final de `<body>`) y se usa con `<svg><use href="#icon-…"/></svg>`. Enlace externo: nueva pestaña, icono de salida y texto oculto «(se abre en otra pestaña)».
- Carruseles y tiras que no son infinitos: pasado el último, la flecha (o el avance automático) vuelve al primero, y antes del primero va al último.
- Ventanas emergentes contiguas (fichas de una lista, fotos de una galería): flechas de anterior y siguiente y teclas ← →, además de Escape y clic fuera para cerrar.
- Nada fijo o flotante tapa contenido: al final de la página se aparta (si el pie o un formulario ya ofrecen lo mismo) o se reserva su espacio.
- Toda página lleva su contenido dentro del contenedor del sitio; si `<main>` es de ancho completo, cada página pone el suyo (también legales, 404 y blog).
- URLs cortas y sin repetir palabras que ya están en el dominio o la marca si se entienden sin ellas (`/service/`, no `/marca-service/`).
- Formularios: columnas automáticas según el ancho del propio formulario, no de la pantalla (`grid-template-columns: repeat(auto-fill, minmax(min(100%, 14rem), 1fr))`): 1 en móvil y 2, 3 o más según quepan; mensaje, adjuntos, casillas y botón a todo el ancho.
- Correos: nunca en claro en el HTML, en `mailto:` ni en JSON-LD (los recolectores de spam leen el HTML sin JavaScript). Van codificados en un atributo y se escriben con JavaScript; sin JavaScript se leen bien porque el texto va al revés y CSS lo pinta al derecho. Al pasar, enfocar o tocar, un menú con «Copiar» y «Abrir en el correo».
- Teléfono, WhatsApp y mapas: enlaces normales, sin ocultar ni `nofollow`. `tel:` y `mailto:` no transmiten autoridad y los de WhatsApp o Maps son pocos; ocultarlos a los rastreadores no gana nada medible y quita a buscadores y asistentes de IA los datos de contacto del negocio.
- Aviso legal y privacidad: indexables y en el sitemap (identifican a la empresa responsable: razón social, NIF, domicilio). `noindex` no aporta nada en una web pequeña.
- Ficha de Google del negocio: enlazar siempre la ficha exacta, nunca una búsqueda por nombre (mezcla negocios parecidos). Ficha: `https://g.page/r/<id>`; escribir reseña: `https://g.page/r/<id>/review` (enlace «Pedir reseñas» de Business Profile); ver reseñas: `https://www.google.com/maps/place//data=!4m4!3m3!1s<id de ficha 0x…:0x…>!9m1!1b1`; cómo llegar: `https://www.google.com/maps/dir/?api=1&destination=<nombre>&destination_place_id=<place_id>`.
- Animaciones solo con `transform`/`translate`/`scale` y `opacity` (no repintan ni mueven el diseño), y quietas con «Reducir movimiento» (`prefers-reduced-motion`).
<!-- sansolea:fin -->
