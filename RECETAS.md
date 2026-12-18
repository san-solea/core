# Recetas probadas

Soluciones ya probadas en webs del sistema, con lo que costó descubrir. Antes de inventar una pieza de este tipo, partir
de aquí. Las que se repitan en varios proyectos pasarán a ser componentes del paquete.

## Profundidad por capas (scroll, ratón e inclinación del móvil)

Capas `data-depth="n"` dentro de un `[data-depth-scene]`: 1 = fondo, 0 = quieto, negativo = primer plano. Las fotos
de fondo llevan `data-depth-fill` y se amplían (`scale`) lo justo para que nunca se vea el borde. Su contenedor recorta.
Un solo bucle de `requestAnimationFrame` que solo corre con una escena en pantalla y mientras algo se mueve. Solo se
tocan `translate` y `scale`. Quieto con `prefers-reduced-motion`. Coste: ~2 KB, sin dependencias, sin CLS ni efecto
en el LCP.

- **Scroll**: recorrido de ~20 % del desplazamiento. Una escena al principio de la página (el hero) no hace todo el
  recorrido: se centra el que sí hace y se amplía la foto solo para cubrirlo. Con ~50 px de recorrido no se nota.
- **Ratón**: solo con `pointerType === 'mouse'`, no con `matchMedia('(pointer: fine)')`, que también deja fuera a
  móviles reales.
- **Inclinación: giroscopio, no ángulos.** Integrar `devicemotion.rotationRate` con fuga, como el fondo con profundidad
  del iPhone: `giro = giro × e^(−dt/2,5 s) + velocidad × dt` y `desplazamiento = −tanh(giro / 15°)`. Capta cualquier
  giro en cualquier postura y vuelve solo al centro. El resultado se siente natural; las alternativas probadas no:
  - Los ángulos de `deviceorientation` (beta, gamma) saltan cerca de la vertical, justo como se sujeta el móvil, y
    con el móvil vertical no ven el giro a los lados.
  - La gravedad de `devicemotion` sirve de respaldo sin giroscopio (vector «arriba», filtro paso bajo 0,15), pero
    tampoco ve el giro a los lados con el móvil vertical.
  - Un primer evento a cero (antes de que el sensor tenga datos) tomado como reposo deja el efecto saturado.
- **Ejes de `rotationRate` en Chrome y Samsung Internet**: `alpha` = eje X del móvil, `beta` = eje Y, `gamma` = eje Z
  (en grados por segundo). No es el orden que sugieren los nombres. Medido con sensores virtuales.
- **iPhone/iPad**: los sensores exigen `DeviceOrientationEvent.requestPermission()` tras un toque. Pedirlo solo junto
  a otro aviso (p. ej. cookies); si no lo hay, solo scroll.
- **Probarlo sin móvil** (Playwright por CDP): `Emulation.setSensorOverrideEnabled` con `gyroscope`, `accelerometer`,
  `linear-acceleration` y `gravity`, y lecturas con `Emulation.setSensorOverrideReadings` (giroscopio en rad/s).
  `DeviceOrientation.setDeviceOrientationOverride` solo emula `deviceorientation`, no el giroscopio. Dejar un modo de
  diagnóstico en la propia página (`?depth=debug`: eventos por sensor, fuente usada y valores) para probar en móviles
  reales.

## Correos protegidos con menú de copiar y abrir

En el HTML, la dirección al revés y en Base64 en `data-email`. El texto visible también va al revés, pintado al derecho
con `unicode-bidi: bidi-override; direction: rtl`: se lee sin JavaScript y no hay salto al cargar. Con JavaScript se
escribe al derecho (para copiar y para lectores de pantalla). Al pasar, enfocar o tocar, un menú con «Copiar»
(`navigator.clipboard`) y «Abrir en el correo» (`mailto:`, que la analítica cuenta como contacto). Al salir con el ratón
se cierra, salvo que el foco visible esté dentro (`:focus-visible`). Nunca la dirección en JSON-LD.

## Iconos: un `<symbol>` por página

`<Icon>` registra su nombre en `Astro.locals` y pinta `<svg><use href="#icon-…"/></svg>`. `<IconSprite>`, lo último
de `<body>`, define solo los usados. Astro pinta en orden, así que un icono pintado después del sprite no saldría: una
integración comprueba en `astro:build:done` que cada `use` tenga su `symbol` en la misma página. Medido en una Home
con 108 iconos de 10 tipos: −8 % de HTML sin comprimir, −1 % comprimido (gzip ya aprovecha las repeticiones). Lo que
más se gana es en nodos del DOM.

## Subrayados animados

El subrayado es un fondo de 1 px (`linear-gradient` + `background-size`), no `text-decoration`: se anima y sigue a
varias líneas.
- **Fijos**: al pasar, animación que lo recoge hacia la derecha y lo saca desde la izquierda.
- **Solo al pasar**: transición de `background-size` de `0` a `100%`, cambiando el origen a la izquierda.
- **Página actual**: entra con una animación al cargar o al abrir el menú. En táctil, al tocar se navega al momento:
  es la única animación de subrayado que se llega a ver.
- **Trampa**: un `transition` en la misma pieza desde un `<style>` de componente (sin `@layer`) anula el de la capa
  `components` de Tailwind, sea cual sea la especificidad: la línea aparece de golpe. Incluir `background-size` en esa
  transición o no declarar otra.

## Cifras con conteo

La cifra final en el HTML. Con JavaScript, a 0 y conteo al entrar en pantalla (`IntersectionObserver`, umbral 0,6),
todas con la misma duración y un retraso acumulado (cascada). Ancho reservado en `ch` para que no se mueva nada
alrededor. `es-ES` no agrupa los números de 4 cifras: `useGrouping: 'always'`.

## Halo en ondas (puntos interactivos)

`::before` con `scale` 1 → 2,4 y `opacity` → 0 en bucle de 2,4 s, con un desfase negativo distinto por punto
(`animation-delay`) para que no latan a la vez.
