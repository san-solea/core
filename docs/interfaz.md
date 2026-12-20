# Pruebas de interfaz

- Recorre con teclado, zoom y pantalla estrecha la navegación, formularios, pie, blog, legales y 404. Comprueba contraste, foco visible, etiquetas, errores y que ningún elemento fijo tape contenido ni controles.
- Verifica nombres accesibles de iconos, referencias SVG y enlaces multilínea. Avisa de ventanas nuevas. Si hay diálogos, comprueba foco inicial, recorrido interno, Escape y devolución del foco al control de origen.
- Comprueba que los controles caben en su contenedor. Prueba estados sin JavaScript y con lector de pantalla. Mantén cifras finales y mensajes esenciales en HTML.
- Respeta `prefers-reduced-motion: reduce`. Ofrece un estado estático, detén trabajo fuera de pantalla y prueba sensores denegados, cambios de orientación y recortes. Mide desplazamientos de contenido y repintados en dispositivo real.
