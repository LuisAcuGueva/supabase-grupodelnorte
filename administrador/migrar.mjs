// SOLO PARA EL ADMINISTRADOR. El dev no tiene acceso a la BD y no usa este script (ver referencia/administrador.md).
//
// Aplica supabase/migrations/NNNN_*.sql en orden, una sola vez cada una, en el esquema del proyecto.
// Se ejecuta desde la raíz del repo del proyecto (clonado en el VPS), con .env.db con DB_USER, DB_PASSWORD, DB_SCHEMA:
//   node --env-file=.env.db <ruta-a-la-skill>/administrador/migrar.mjs            aplica las pendientes
//   node --env-file=.env.db <ruta-a-la-skill>/administrador/migrar.mjs --estado   solo lista aplicadas / pendientes
//   node --env-file=.env.db <ruta-a-la-skill>/administrador/migrar.mjs --validar   revisa TODOS los archivos, sin BD
// Dependencia: npm install pg (donde se ejecute)
//
// Antes de aplicar nada valida cada migración pendiente con plantillas/validar-migraciones.mjs (la copia de la skill,
// no la del repo del dev) y, si alguna no pasa, no se aplica ninguna. Revisa igualmente el SQL a ojo: el validador
// es una red de seguridad, no sustituye la lectura del administrador.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validarMigracion } from '../plantillas/validar-migraciones.mjs'

const DIR = 'supabase/migrations'
const { DB_HOST = '127.0.0.1', DB_PORT = '54322', DB_NAME = 'postgres', DB_USER, DB_PASSWORD, DB_SCHEMA } = process.env

function informar(archivo, problemas) {
  console.error(`✖ ${archivo}`)
  for (const p of problemas) console.error(`   - ${p}`)
}

const archivos = readdirSync(DIR).filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f)).sort()
const leer = (f) => readFileSync(join(DIR, f), 'utf8')

if (process.argv.includes('--validar')) {
  if (!DB_SCHEMA) { console.error('Falta DB_SCHEMA (ejecuta con --env-file=.env.db).'); process.exit(1) }
  let malos = 0
  for (const f of archivos) {
    const problemas = validarMigracion(leer(f), DB_SCHEMA)
    if (problemas.length) { informar(f, problemas); malos++ } else console.log(`✔ ${f}`)
  }
  if (malos) console.error(`\n${malos} archivo(s) no cumplen las reglas. Ver SKILL.md → "Reglas de seguridad obligatorias".`)
  process.exit(malos ? 1 : 0)
}

// ─── Aplicación ─────────────────────────────────────────────────────────────────────────

if (!DB_USER || !DB_PASSWORD || !DB_SCHEMA) {
  console.error('Faltan DB_USER, DB_PASSWORD o DB_SCHEMA. Ejecuta con: node --env-file=.env.db <ruta-a-la-skill>/administrador/migrar.mjs')
  process.exit(1)
}

const { default: pg } = await import('pg')
const client = new pg.Client({
  host: DB_HOST, port: Number(DB_PORT), database: DB_NAME, user: DB_USER, password: DB_PASSWORD,
  application_name: 'migrar.mjs', connectionTimeoutMillis: 8000,
})
try {
  await client.connect()
} catch (e) {
  console.error(`No se pudo conectar a ${DB_HOST}:${DB_PORT} (${e.message}). ¿Está abierto el túnel SSH?`)
  process.exit(1)
}

const S = client.escapeIdentifier(DB_SCHEMA)
const T = `${S}._migraciones`
try {
  await client.query(`create table if not exists ${T} (
      nombre text primary key, aplicada_en timestamptz not null default now())`)
  await client.query(`revoke all on ${T} from authenticated, service_role, anon`)

  const hechas = new Set((await client.query(`select nombre from ${T}`)).rows.map((r) => r.nombre))
  const pendientes = archivos.filter((f) => !hechas.has(f))
  // Solo se validan las pendientes: las ya aplicadas no se tocan (nunca se edita una migración aplicada)
  const problemas = new Map(pendientes.map((f) => [f, validarMigracion(leer(f), DB_SCHEMA)]))

  if (process.argv.includes('--estado')) {
    for (const f of archivos) {
      const marca = hechas.has(f) ? '✔ aplicada ' : problemas.get(f).length ? '✖ rechazada' : '· pendiente'
      console.log(`${marca}  ${f}`)
      for (const p of problemas.get(f) ?? []) console.log(`      - ${p}`)
    }
    process.exit(0)
  }
  if (!pendientes.length) { console.log('Sin migraciones pendientes.'); process.exit(0) }

  const rechazadas = pendientes.filter((f) => problemas.get(f).length)
  if (rechazadas.length) {
    for (const f of rechazadas) informar(f, problemas.get(f))
    console.error('\nNo se aplicó ninguna migración. Corrige los archivos y vuelve a ejecutar.')
    console.error('Reglas: SKILL.md → "Reglas de seguridad obligatorias".')
    process.exitCode = 1
  } else {
    for (const f of pendientes) {
      process.stdout.write(`→ ${f} … `)
      try {
        await client.query('begin')
        await client.query(`set local search_path = ${S}`)
        await client.query(leer(f))
        await client.query(`insert into ${T} (nombre) values ($1)`, [f])
        await client.query('commit')
        console.log('OK')
      } catch (e) {
        await client.query('rollback')
        console.log('ERROR')
        console.error(`   ${e.message}${e.hint ? `\n   Pista: ${e.hint}` : ''}${e.position ? `\n   Posición: ${e.position}` : ''}`)
        console.error('   No se aplicó nada de este archivo. Las siguientes migraciones no se ejecutaron.')
        process.exitCode = 1
        break
      }
    }
  }
} finally {
  await client.end()
}
