#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { create, deploy, eject, lighthouse, migrate, update } from './commands.ts'
import { CliError, PACKAGE_VERSION, readProject } from './project.ts'
import { provision } from './provision.ts'

const HELP = `solea ${PACKAGE_VERSION}: sitios Astro en Cloudflare Workers con sansolea

  solea create <carpeta> --email <destinatario> [--title "Nombre"] [--repo org/repo]
               [--account <ID de Cloudflare>] [--site https://…] [--name <worker>]
               [--no-install] [--no-git]
      Proyecto nuevo desde la plantilla (no toca ninguna cuenta).

  solea provision [--apply] [--account ID]
      Cuenta y workers.dev, D1, migraciones, repositorio de GitHub, token de CI y primer push.
      Sin --apply solo muestra el plan. Repetir es seguro.
      Entorno: CLOUDFLARE_API_TOKEN; CLOUDFLARE_TOKEN_MANAGER si otro token crea los de CI. gh autenticado.

  solea migrate [--local]           Migraciones D1 del paquete y de db/migrations.
  solea deploy [--message texto]    check, build, migraciones y despliegue (lo usa el CI).
  solea lighthouse [URL…] [--min 95] [--runs 3]
      Lighthouse sobre el sitio desplegado (URLs del sitemap si no se indican).
  solea update [--check]            Archivos gestionados (workflow y bloque de AGENTS.md).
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
      'no-install': { type: 'boolean' },
      'no-git': { type: 'boolean' },
      apply: { type: 'boolean' },
      local: { type: 'boolean' },
      message: { type: 'string' },
      'skip-check': { type: 'boolean' },
      min: { type: 'string' },
      runs: { type: 'string' },
      check: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  if (!command || command === 'help' || values.help) {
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
      console.log('Siguiente: pnpm db:migrate:local && pnpm dev; para publicarlo, solea provision (plan) y solea provision --apply.')
      return 0
    }
    case 'provision': {
      const result = await provision(process.cwd(), { apply: values.apply, account: values.account, tokenManager: process.env.CLOUDFLARE_TOKEN_MANAGER })
      return values.apply && result.todos ? 1 : 0
    }
    case 'migrate':
      migrate(readProject(), { local: values.local })
      return 0
    case 'deploy':
      await deploy(readProject(), { message: values.message, skipCheck: values['skip-check'] })
      return 0
    case 'lighthouse':
      return await lighthouse(readProject(), { urls: positionals, minimum: Number(values.min ?? 95), runs: Number(values.runs ?? 3) }) ? 0 : 1
    case 'update': {
      const files = update(process.cwd(), { check: values.check })
      if (!files.length) console.log('Archivos gestionados al día.')
      else console.log(`${values.check ? 'Desactualizados' : 'Actualizados'}: ${files.join(', ')}`)
      return values.check && files.length ? 1 : 0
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
