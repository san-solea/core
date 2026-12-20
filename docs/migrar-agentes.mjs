// Migración voluntaria desde la raíz de la web. update nunca invoca este archivo.
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'AGENTS.md'
const text = readFileSync(file, 'utf8')
const lines = text.split(/(?<=\n)/)
const markers = lines.filter(line => /^<!-- sansolea:(?:inicio(?: (?:(?!-->).)*)?|fin) -->$/.test(line.trim()))
if (markers.length) {
  if (markers.length !== 2 || !markers[0].includes(':inicio') || !markers[1].includes(':fin')) {
    throw new Error('Marcadores ambiguos. Revisa AGENTS.md a mano.')
  }
  writeFileSync(file, lines.filter(line => !markers.includes(line)).join(''))
}
