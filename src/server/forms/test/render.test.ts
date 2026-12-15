import { test } from 'vitest'
import assert from 'node:assert/strict'
import { renderOwner } from '../render.ts'

type RenderFile = Parameters<typeof renderOwner>[0]['submission']['files'][number]

test('el aviso HTML conserva los saltos de línea con <br> (Gmail ignora white-space)', () => {
  const { html, text } = renderOwner({
    submission: { fields: [['Mensaje', 'uno\ndos <b>']], files: [], page: '/', id: 'x' },
    authority: { subject: 's', site: 'example.com' }
  })
  assert.match(html, /uno<br>dos &lt;b&gt;/)
  assert.match(text, /Mensaje: uno\ndos <b>/)
})

test('el pie enlaza al formulario con página, ancla e id, en HTML y texto', () => {
  const { html, text } = renderOwner({
    submission: { fields: [['Mensaje', 'hola']], files: [], page: '/contacto/', form_key: '/contacto/#form-contacto', id: 'abc-123' },
    authority: { subject: 's', site: 'example.com', pageTitle: 'Contacto & ayuda' }
  })
  assert.match(html, /<a href="https:\/\/example\.com\/contacto\/#form-contacto"[^>]*>Contacto &amp; ayuda · #form-contacto<\/a>/)
  assert.match(html, /abc-123/)
  assert.match(text, /--\nContacto & ayuda · #form-contacto\nhttps:\/\/example\.com\/contacto\/#form-contacto\nabc-123\n$/)
})

test('un aviso en cola sin título usa la ruta de la página', () => {
  const { text } = renderOwner({
    submission: { fields: [], files: [], page: '/es/', form_key: '/es/#form-footer', id: 'x' },
    authority: { subject: 's', site: 'example.com' }
  })
  assert.match(text, /\n\/es\/ · #form-footer\nhttps:\/\/example\.com\/es\/#form-footer\nx\n$/)
})

test('los adjuntos que se quedan en el panel enlazan a Formularios dentro del CMS (14.36)', () => {
  const { html, text } = renderOwner({
    submission: { fields: [['Archivo', '']], files: [{ index: 0, name: 'plano.pdf', size: 30000000, type: 'application/pdf' } as RenderFile & { type: string }], page: '/', id: 'x' },
    authority: { subject: 's', site: 'example.com' },
    panel: true
  })
  assert.match(html + text, /https:\/\/example\.com\/admin\/#\/pages\/forms/)
  assert.doesNotMatch(html + text, /\/admin\/forms\//)
})
