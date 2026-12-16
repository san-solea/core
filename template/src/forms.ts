import { defineForm, defineSite } from 'sansolea'

// Fuente única de cada formulario: el HTML de <Form id="…" /> y lo que el servidor acepta.
// Los destinatarios (`to`) nunca llegan al navegador.
export default defineSite({
  site: '@@host@@',
  project: '@@name@@',
  // Quien tenga permiso de escritura en este repositorio entra en /admin/forms/ y /admin/mail/.
  repo: '@@repo@@',
  forms: [
    defineForm({
      id: 'contacto',
      lang: 'es',
      subject: 'Contacto desde la web',
      to: ['@@email@@'],
      fields: [
        { name: 'nombre', type: 'text', label: 'Nombre', required: true },
        { name: 'email', type: 'email', label: 'Correo', required: true },
        { name: 'mensaje', type: 'area', label: 'Mensaje', required: true }
      ]
    })
  ]
})
