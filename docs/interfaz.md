# Pruebas de interfaz

- Recorre con teclado, zoom y pantalla estrecha la navegación, formularios, pie, blog, legales y 404. Comprueba contraste, foco visible, etiquetas, errores y que ningún elemento fijo tape contenido ni controles.
- Verifica nombres accesibles de iconos, referencias SVG y enlaces multilínea. Avisa de ventanas nuevas. Si hay diálogos, comprueba foco inicial, recorrido interno, Escape y devolución del foco al control de origen.
- Comprueba que los controles caben en su contenedor. Prueba estados sin JavaScript y con lector de pantalla. Mantén cifras finales y mensajes esenciales en HTML.
- Respeta `prefers-reduced-motion: reduce`. Ofrece un estado estático, detén trabajo fuera de pantalla y prueba sensores denegados, cambios de orientación y recortes. Mide desplazamientos de contenido y repintados en dispositivo real.
- Si una imagen se amplía, los gestos actúan sobre ella y no sobre la página: pellizco y arrastre en móvil, rueda y panel táctil en ordenador, y deslizar para pasar a la siguiente, con transición. Pruébalo con el dedo o con eventos táctiles, no solo con los botones.
- Un carrusel se recorre con el dedo y no estorba el desplazamiento de la página. Si avanza solo, cuenta desde el último movimiento y se para con el dedo puesto, con el foco o el cursor encima y con movimiento reducido.
- Mide fotograma a fotograma la altura de los desplegables al abrir y al cerrar: no debe saltar al principio ni al final. La causa habitual es un margen dentro de `::details-content`; usa relleno. `grid-template-rows: 0fr → 1fr` anima también donde no hay `interpolate-size`.
