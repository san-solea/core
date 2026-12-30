import type { Panel } from '../panel.ts'

// Help of /admin/, before and after signing in. The text comes from what the site has: nobody
// writes it for each one. This part is public (it is seen before signing in), so what is private,
// the links of the project, is not here: the Worker gives it to whoever may see it.

export interface HelpInput {
  panel: Pick<Panel, 'editing' | 'manual' | 'workflow' | 'github' | 'dates'>
  // Host of the site and what `panel` in defineSite adds.
  site: string
  contact?: string
  video?: string
  // Google or a code by mail besides GitHub.
  access: boolean
  forms: boolean
  shop: boolean
}

// `if`: a way in that has to be working (`google`, `code`). `role`: only for them, once known.
export interface HelpLine { text: string, if?: 'google' | 'code', role?: 'editor' | 'forms' }
export interface HelpBlock { title: string, icon: string, role?: 'editor', lines: HelpLine[] }
export interface HelpText { title: string, intro: string, blocks: HelpBlock[], more: string, video: string, contact: string, links: string, close: string, back: string }

const line = (condition: unknown, text: string, extra: Omit<HelpLine, 'text'> = {}): HelpLine[] => condition ? [{ text, ...extra }] : []

export function helpText (input: HelpInput, lang: 'es' | 'en'): HelpText {
  const { panel: { editing, manual, workflow, github, dates }, site, access, forms, shop } = input
  const es = lang === 'es'
  const t = (spanish: string, english: string) => es ? spanish : english
  const blocks: HelpBlock[] = [{
    title: t('Entrar', 'Signing in'),
    icon: 'login',
    lines: [
      ...line(access, t('Con Google: pulsa «Continuar con Google» y elige tu cuenta.', 'With Google: press “Continue with Google” and choose your account.'), { if: 'google' }),
      ...line(access, t('Con tu correo: escríbelo, pulsa «Enviarme un código» y copia las 8 cifras que te llegan. Si tardan, mira en correo no deseado.', 'With your email: type it, press “Send me a code” and copy the 8 digits you get. If they take long, check the spam folder.'), { if: 'code' }),
      ...line(access && (editing || github), t('Con GitHub: si tu cuenta puede escribir en el repositorio de la web.', 'With GitHub: if your account can write to the site’s repository.')),
      ...line(access, t('Si no te deja entrar, pide que den de alta tu correo.', 'If you cannot get in, ask for your email to be added.')),
      ...line(!access && !editing && !github, t('Todavía no se puede entrar en este panel. Avisa a quien gestiona la web.', 'Nobody can sign in to this panel yet. Tell whoever manages the site.')),
      ...line(!access && (editing || github), t('Con tu cuenta de GitHub, que necesita permiso de escritura en el repositorio de la web. Si no lo tienes, pídelo.', 'With your GitHub account, which needs write access to the site’s repository. If you do not have it, ask for it.'))
    ]
  }]
  if (editing) {
    blocks.push({
      title: t('Cambiar la web', 'Changing the site'),
      icon: 'edit',
      role: 'editor',
      lines: [
        ...line(workflow, t('Al guardar se crea un borrador. Se ve en la web cuando se publica desde el flujo de trabajo.', 'Saving creates a draft. It is on the site once it is published from the workflow.')),
        ...line(manual && !workflow, t('«Guardar» no publica. Para que se vea en la web, pulsa «Guardar y publicar» o, al terminar varios cambios, «Publicar cambios» en el menú de tu cuenta.', '“Save” does not publish. To see it on the site, press “Save and Publish” or, after several changes, “Publish Changes” in your account menu.')),
        ...line(manual && !workflow, t('Se publica todo lo guardado, también lo de otras personas.', 'Everything saved is published, other people’s changes included.')),
        ...line(!manual && !workflow, t('Al guardar, el cambio se publica solo.', 'When you save, the change is published on its own.')),
        ...line(Boolean(dates), t('Si le pones una fecha futura a lo que se publica por fecha, sale solo ese día. Hasta entonces no se ve en la web, y el panel dice cuándo saldrá.', 'If what is published by date has a future date, it comes out on its own that day. Until then it is not on the site, and the panel says when it will.')),
        ...line(true, t('La web tarda uno o dos minutos en actualizarse. Si algo lo impide, el panel te dice qué corregir.', 'The site takes a minute or two to update. If something stops it, the panel tells you what to fix.'))
      ]
    })
    blocks.push({
      title: t('Archivos e imágenes', 'Files and images'),
      icon: 'folder',
      role: 'editor',
      lines: [
        { text: t('En «Recursos» (icono de foto) puedes abrir carpetas y crear subcarpetas para organizar los archivos de la web.', 'In “Assets” you can browse folders and create subfolders to organise the site’s files.') },
        { text: t('Si un PDF o vídeo supera el tamaño que indica el aviso de subida, comprímelo antes de volver a intentarlo. Para un vídeo largo, puedes enlazarlo desde YouTube.', 'If a PDF or video exceeds the size shown in the upload warning, compress it before retrying. For a long video, you can link to it from YouTube.') }
      ]
    })
  }
  if (shop) {
    blocks.push({ title: t('Pedidos', 'Orders'), icon: 'shopping_bag', role: 'editor', lines: line(true, t('En «Pedidos» están las ventas de la tienda y lo que falta por preparar o enviar.', '“Orders” has the sales of the shop and what is left to prepare or send.')) })
  }
  if (forms) {
    blocks.push({
      title: t('Formularios', 'Forms'),
      icon: 'inbox',
      lines: [
        ...line(true, t('En «Formularios» están los mensajes que llegan desde la web. «Atención» reúne los que tienen un problema y «Revisión», los que parecen dudosos.', '“Forms” has the messages sent from the site. “Attention” gathers those with a problem and “Review”, those that look doubtful.')),
        ...line(true, t('Puedes etiquetarlos y anotarlos, pero no borrarlos.', 'You can label them and add notes, but not delete them.'), { role: 'forms' })
      ]
    })
  }
  blocks.push({ title: t('Correo', 'Mail'), icon: 'mail', role: 'editor', lines: line(true, t('En «Correo» eliges desde qué cuenta salen los correos de la web y puedes enviar una prueba.', '“Mail” is where you choose the account the site sends from, and you can send a test.')) })
  return {
    title: t('Ayuda', 'Help'),
    intro: t(`Cómo usar el panel de ${site}`, `How to use the panel of ${site}`),
    blocks,
    more: t('Más ayuda', 'More help'),
    video: t('Ver el vídeo', 'Watch the video'),
    contact: t('Pedir ayuda', 'Ask for help'),
    links: t('Enlaces del proyecto', 'Project links'),
    close: t('Cerrar la ayuda', 'Close the help'),
    back: t('Volver', 'Back')
  }
}

// The address is not left in clear in a public page.
export const helpData = (input: HelpInput): string => JSON.stringify({
  es: helpText(input, 'es'),
  en: helpText(input, 'en'),
  access: input.access,
  ...(input.video ? { video: input.video } : {}),
  ...(input.contact ? { contact: btoa(encodeURIComponent(input.contact)) } : {})
})

interface Site { site: string, access?: boolean, forms: unknown[], panel?: { contact?: string, video?: string } }

export const helpOf = ({ site, access, forms, panel: { contact, video } = {} }: Site, panel: Panel, shop: boolean): string =>
  helpData({ panel, site, contact, video, access: Boolean(access), forms: forms.length > 0, shop })
