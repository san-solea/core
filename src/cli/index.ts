#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { access } from './access.ts'
import { checkPublishedForms } from './publish/forms.ts'
import { create, deploy, eject, migrate, moveShop, update } from './commands.ts'
import { doctor, explainDoctor } from './doctor.ts'
import { exportForms, importForms } from './history.ts'
import { lighthouse } from './lighthouse.ts'
import { photo } from './photo.ts'
import { CliError, PACKAGE_VERSION, readProject } from './project.ts'
import { mirror, rollback } from './netlify.ts'
import { provision } from './provision.ts'
import { reportFailure } from './publish/report.ts'
import { reportStatus } from './shop-base.ts'
import { explainUpgrade, upgrade } from './upgrade.ts'

const HELP = `solea ${PACKAGE_VERSION}: sitios Astro en Cloudflare Workers con sansolea

  solea create <carpeta> --email <destinatario> [--title "Nombre"] [--repo org/repo]
               [--account <ID de Cloudflare>] [--site https://…] [--name <worker>]
               [--no-install] [--no-git]
      Proyecto nuevo desde la plantilla (no toca ninguna cuenta).

  solea provision [--apply] [--account ID] [--domain dominio] [--alias host]… [--production] [--netlify sitio]
                  [--agency [--project "Nombre"] [--mails a,b] [--members u1,u2] [--analytics agency|client|none]]
                  [--rotate] [--verify-mails] [--only paso,paso]
      Cuenta y workers.dev, D1, migraciones, repositorio de GitHub, token de CI, dominio propio,
      correo de Cloudflare. Sin commits ni push. Sin --apply solo muestra el plan; repetir es seguro (busca antes
      de crear). --production permite registrar workers.dev y cambiar DNS (dominio, alias, correo y TXT de Search Console).
      --agency añade lo de la agencia (~/.config/solea/agency.json): equipos de GitHub, copia en
      GitLab, GA4 (de la agencia, del cliente o ninguna), Search Console, Drive, Gmail y correo de
      respaldo. Las opciones de dominio y agencia se guardan en provision.json con --apply.
      --netlify activa el espejo de Netlify (sitio <sitio>.netlify.app; token en NETLIFY_AUTH_TOKEN o
      en agency.json netlify.secret): sitio, secreto del repositorio y firma del proxy.
      --verify-mails manda la verificación de Cloudflare a los destinatarios (es un correo al cliente).
      Entorno: CLOUDFLARE_API_TOKEN; CLOUDFLARE_TOKEN_MANAGER si otro token crea los de CI. gh autenticado.

  solea import-forms --from <ID de D1> [--from-account ID] [--form antiguo=nuevo]… [--all] [--apply]
      Copia lo recibido por los formularios de la web anterior (SanSoul o Soleá) para verlo en el panel.
      No reenvía nada. Al repetir solo entra lo que no se copió antes; --all lo repasa entero.
  solea export-forms --to <ID de D1> [--to-account ID] [--form nuevo=antiguo]… [--apply]
      Lo contrario, para volver a SanSoul: le lleva lo recibido aquí desde el cambio.
  solea access [list]
  solea access add <correo>… [--role editor|forms] [--name "Nombre"]
  solea access remove <correo>…
      Quién entra en /admin/ con Google o con un código por correo, sin GitHub: «editor», todo el panel;
      «forms», solo ver y atender los formularios. Necesita \`access: true\` en src/forms.ts.
  solea migrate [--local]           Migraciones D1 del paquete, de db/migrations y de la tienda, si la hay.
  solea migrate --shop --desde-sansoul [--check]
  solea migrate --shop --a-sansoul [--check]
      La base de la tienda pasa de SanSoul a Soleá, o vuelve. Comprueba que es la que conoce (si no, para sin
      escribir), aplica solo lo que falta y deja en su sitio lo que estaba a medias. Con los dos cobros cerrados:
      docs/tienda.md, «Traspaso desde SanSoul». --check solo comprueba.
  solea shop-status [--json] [--compare antes.json]
      Pedidos, importes, facturas, numeración, pagos abiertos y avisos sin entregar; --compare dice qué ha cambiado.
  solea deploy [--message texto]    check, build, migraciones y despliegue (lo usa el CI). Deja el
      resultado en la D1 para el aviso de /admin/.
  solea check-forms                 Comprueba en el dominio la ruta de formularios, sin guardar envíos.
  solea report workflow|mirror|forms|copy  Último paso del CI si otro ha fallado: lo anota y avisa.
  solea mirror [--catch-up]         Espejo de Netlify de lo ya compilado (lo usa el CI); --catch-up
      decide primero y solo compila si publica. Sin provision.json netlify o sin token, nada.
  solea mirror --rollback [--previous-site] [--apply]
      Netlify vuelve a servir la publicación anterior o, con --previous-site, la web que había antes
      de Soleá. Sin --apply solo dice cuál.
  solea lighthouse [URL…] [--min 95] [--runs 3] [--desktop]
      Nota de PageSpeed Insights en móvil, mediana de 3, del sitio desplegado (URLs del sitemap si no
      se indican). Entorno: PAGESPEED_API_KEY; sin ella mide en esta máquina y la nota no es la de Google.
  solea update [--check]            Actualiza solo el workflow. --check informa sin escribir.
  solea upgrade [--to versión] [--json]
      Sube el motor de esta web, la compila y dice qué cambia en lo que se publica y qué hay que hacer
      a mano. No confirma ni publica; si no compila, la deja como estaba. Una web sin esta orden:
      pnpm --package=sansolea@latest dlx solea upgrade
  solea photo <original> <destino.webp>
      Prepara una foto para la web: WebP, 2048 px de lado mayor, calidad 85 y sin datos de la cámara.
  solea doctor [--json]
      Lista de entrega: motor, logo y ayuda del panel, acceso, correo, medios, guía, copia en GitLab y
      web publicada. Solo lee. CLOUDFLARE_API_TOKEN y gh autenticado amplían lo que se comprueba.
  solea eject                       Copia el paquete a vendor/sansolea y deja de depender de npm.
`

async function main (argv: string[]): Promise<number> {
  const [command, ...rest] = argv
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      email: { type: 'string' },
      title: { type: 'string' },
      repo: { type: 'string' },
      account: { type: 'string' },
      site: { type: 'string' },
      name: { type: 'string' },
      to: { type: 'string' },
      json: { type: 'boolean' },
      'no-install': { type: 'boolean' },
      'no-git': { type: 'boolean' },
      apply: { type: 'boolean' },
      local: { type: 'boolean' },
      shop: { type: 'boolean' },
      'desde-sansoul': { type: 'boolean' },
      'a-sansoul': { type: 'boolean' },
      compare: { type: 'string' },
      'to-account': { type: 'string' },
      message: { type: 'string' },
      'defer-forms-check': { type: 'boolean' },
      'skip-check': { type: 'boolean' },
      min: { type: 'string' },
      runs: { type: 'string' },
      desktop: { type: 'boolean' },
      check: { type: 'boolean' },
      production: { type: 'boolean' },
      agency: { type: 'boolean' },
      rotate: { type: 'boolean' },
      'verify-mails': { type: 'boolean' },
      only: { type: 'string' },
      domain: { type: 'string' },
      alias: { type: 'string', multiple: true },
      project: { type: 'string' },
      mails: { type: 'string' },
      members: { type: 'string' },
      analytics: { type: 'string' },
      netlify: { type: 'string' },
      from: { type: 'string' },
      'from-account': { type: 'string' },
      form: { type: 'string', multiple: true },
      role: { type: 'string' },
      all: { type: 'boolean' },
      'catch-up': { type: 'boolean' },
      rollback: { type: 'boolean' },
      'previous-site': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  if (!command || ['help', '--help', '-h'].includes(command) || values.help) {
    console.log(HELP)
    return 0
  }
  if (command === '--version' || command === 'version') {
    console.log(PACKAGE_VERSION)
    return 0
  }
  switch (command) {
    case 'create': {
      if (!positionals[0]) throw new CliError('falta la carpeta: solea create <carpeta>')
      const project = create({
        dir: positionals[0],
        email: values.email,
        title: values.title,
        repo: values.repo,
        account: values.account,
        site: values.site,
        name: values.name,
        install: !values['no-install'],
        git: !values['no-git']
      })
      console.log(`Proyecto «${project.name}» creado en ${project.root}.`)
      console.log('Siguiente: pnpm db:migrate:local && pnpm dev; revisa y confirma los archivos antes de provision --apply. Publicación separada: node_modules/sansolea/docs/despliegue.md.')
      return 0
    }
    case 'provision': {
      const list = (value: string | undefined) => value === undefined ? undefined : value.split(',').map(item => item.trim()).filter(Boolean)
      const result = await provision(process.cwd(), {
        apply: values.apply,
        account: values.account,
        tokenManager: process.env.CLOUDFLARE_TOKEN_MANAGER,
        production: values.production,
        agency: values.agency,
        rotate: values.rotate,
        verifyMails: values['verify-mails'],
        only: list(values.only),
        domain: values.domain,
        aliases: values.alias,
        project: values.project,
        mails: list(values.mails),
        members: list(values.members),
        analytics: values.analytics,
        netlify: values.netlify
      })
      return values.apply && result.todos ? 1 : 0
    }
    case 'import-forms':
      await importForms(readProject(), { from: values.from ?? '', fromAccount: values['from-account'], forms: values.form, all: values.all, apply: values.apply })
      return 0
    case 'export-forms':
      await exportForms(readProject(), { to: values.to ?? '', toAccount: values['to-account'], forms: values.form, apply: values.apply })
      return 0
    case 'access':
      await access(readProject(), positionals[0], positionals.slice(1), { role: values.role, name: values.name })
      return 0
    case 'migrate': {
      const from = values['desde-sansoul']
      const back = values['a-sansoul']
      // Alone, each of them would be an ordinary migration by surprise.
      if (Boolean(values.shop) !== Boolean(from || back) || (from && back) || (values.shop && values.local)) throw new CliError('usa `solea migrate [--local]`, `solea migrate --shop --desde-sansoul` o `solea migrate --shop --a-sansoul`, estas dos sin --local')
      if (!values.shop && values.check) throw new CliError('--check solo vale con --shop')
      if (values.shop) await moveShop(readProject(), from ? 'solea' : 'sansoul', { check: values.check })
      else await migrate(readProject(), { local: values.local })
      return 0
    }
    case 'shop-status':
      return await reportStatus(readProject(), { json: values.json, compare: values.compare }) ? 0 : 1
    case 'deploy':
      await deploy(readProject(), { message: values.message, skipCheck: values['skip-check'], deferFormsCheck: values['defer-forms-check'] })
      return 0
    case 'check-forms':
      await checkPublishedForms(readProject().site)
      console.log('Formularios: el dominio público llega al Worker.')
      return 0
    case 'report':
      await reportFailure(readProject(), positionals[0] ?? '')
      return 0
    case 'mirror':
      if (values.rollback) await rollback(readProject(), { apply: values.apply, previous: values['previous-site'] })
      else await mirror(readProject(), { catchUp: values['catch-up'] })
      return 0
    case 'lighthouse':
      return await lighthouse(readProject(), { urls: positionals, minimum: Number(values.min ?? 95), runs: Number(values.runs ?? 3), desktop: values.desktop }) ? 0 : 1
    case 'update': {
      const files = update(process.cwd(), { check: values.check })
      if (!files.length) console.log('Archivos gestionados al día.')
      else console.log(`${values.check ? 'Desactualizados' : 'Actualizados'}: ${files.join(', ')}`)
      return values.check && files.length ? 1 : 0
    }
    case 'upgrade': {
      const result = upgrade(process.cwd(), { to: values.to })
      console.log(values.json ? JSON.stringify(result) : explainUpgrade(result))
      return result.state === 'failed' ? 1 : 0
    }
    case 'photo':
      console.log(await photo(process.cwd(), positionals[0], positionals[1]))
      return 0
    case 'doctor': {
      const checks = await doctor(readProject())
      console.log(values.json ? JSON.stringify(checks) : explainDoctor(checks))
      return checks.some(check => check.state === 'missing') ? 1 : 0
    }
    case 'eject': {
      const target = eject(process.cwd())
      console.log(`Paquete copiado a ${target}. Ejecuta pnpm install, y otra vez tras cada cambio en vendor/sansolea (pnpm lo copia a node_modules). Lo que se ejecuta es dist/.`)
      return 0
    }
    default:
      throw new CliError(`orden desconocida: ${command}\n\n${HELP}`)
  }
}

main(process.argv.slice(2)).then(code => { process.exitCode = code }, (error: unknown) => {
  console.error(`solea: ${error instanceof CliError ? error.message : (error as Error).stack ?? String(error)}`)
  process.exitCode = 1
})
