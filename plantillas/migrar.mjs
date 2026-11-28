// Aplica supabase/migrations/NNNN_*.sql en orden, una sola vez cada una, en el esquema del proyecto.
// Requiere el túnel SSH abierto (127.0.0.1:54322) y .env.db con DB_USER, DB_PASSWORD, DB_SCHEMA.
//   node --env-file=.env.db scripts/migrar.mjs            aplica las pendientes
//   node --env-file=.env.db scripts/migrar.mjs --estado   solo lista aplicadas / pendientes
//   node scripts/migrar.mjs --validar                     revisa TODOS los archivos sin conectar a la BD
// Dependencia: npm install -D pg
//
// Antes de aplicar nada, valida cada migración pendiente y la rechaza si:
//   - contiene begin / commit / rollback (el script ya usa una transacción por archivo), o
//   - crea una tabla sin su `enable row level security` y `force row level security` en el MISMO archivo.
// Si alguna pendiente no pasa, no se aplica ninguna.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DIR = 'supabase/migrations'
const { DB_HOST = '127.0.0.1', DB_PORT = '54322', DB_NAME = 'postgres', DB_USER, DB_PASSWORD, DB_SCHEMA } = process.env

// ─── Validación estática ────────────────────────────────────────────────────────────────

// Quita comentarios, cadenas '…' y cuerpos $tag$…$tag$ para no confundir texto o código de
// funciones con sentencias. Los identificadores entre comillas dobles se conservan.
function limpiarSql(sql) {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const c = sql[i]
    const dos = sql.slice(i, i + 2)
    if (dos === '--') {
      const fin = sql.indexOf('\n', i)
      i = fin < 0 ? sql.length : fin
    } else if (dos === '/*') {
      const fin = sql.indexOf('*/', i + 2)
      i = fin < 0 ? sql.length : fin + 2
      out += ' '
    } else if (c === "'") {
      let j = i + 1
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1
      i = j + 1
      out += "''"
    } else if (c === '"') {
      let j = i + 1
      while (j < sql.length && !(sql[j] === '"' && sql[j + 1] !== '"')) j += sql[j] === '"' ? 2 : 1
      out += sql.slice(i, j + 1)
      i = j + 1
    } else if (c === '$' && /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.test(sql.slice(i))) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))[0]
      const fin = sql.indexOf(tag, i + tag.length)
      i = fin < 0 ? sql.length : fin + tag.length
      out += ' '
    } else {
      out += c
      i++
    }
  }
  return out
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`
const NOMBRE = String.raw`(${IDENT}(?:\s*\.\s*${IDENT})?)`
const RE_CREATE = new RegExp(
  String.raw`^create\s+(?:(?:global|local)\s+)?(temp|temporary|unlogged)?\s*table\s+(?:if\s+not\s+exists\s+)?${NOMBRE}`,
  'i',
)
const RE_ALTER = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NOMBRE}\s+([\s\S]*)$`, 'i')

// "Esquema.Tabla" → clave normalizada esquema.tabla (sin comillas: minúsculas; con comillas: literal)
function normalizar(nombre, esquemaPorDefecto) {
  const partes = nombre.match(new RegExp(IDENT, 'g')).map((p) =>
    p.startsWith('"') ? p.slice(1, -1).replace(/""/g, '"') : p.toLowerCase(),
  )
  return partes.length === 2 ? `${partes[0]}.${partes[1]}` : `${esquemaPorDefecto}.${partes[0]}`
}

// Devuelve la lista de problemas de un archivo (vacía si está bien).
function validarMigracion(sql, esquema = DB_SCHEMA ?? '<esquema>') {
  const problemas = []
  const tablas = new Map() // clave → { nombre, enable, force }
  const sentencias = limpiarSql(sql)
    .split(';')
    .map((s) => s.trim().replace(/\s+/g, ' '))
  if (sentencias.some((s) => /^(begin|commit|rollback|end|start transaction)( work| transaction)?$/i.test(s))) {
    problemas.push('contiene begin/commit/rollback: quítalos, el script ya usa una transacción por archivo')
  }
  for (const s of sentencias) {
    const mc = RE_CREATE.exec(s)
    if (mc) {
      if (/^temp/i.test(mc[1] ?? '')) continue // las temporales no viven en el esquema
      tablas.set(normalizar(mc[2], esquema), { nombre: mc[2], enable: false, force: false })
      continue
    }
    const ma = RE_ALTER.exec(s)
    if (!ma) continue
    const t = tablas.get(normalizar(ma[1], esquema))
    if (!t) continue
    for (const accion of ma[2].split(',').map((a) => a.trim().toLowerCase())) {
      if (accion === 'enable row level security') t.enable = true
      else if (accion === 'disable row level security') t.enable = false
      else if (accion === 'force row level security') t.force = true
      else if (accion === 'no force row level security') t.force = false
    }
  }
  for (const { nombre, enable, force } of tablas.values()) {
    const faltan = [
      !enable && `alter table ${nombre} enable row level security;`,
      !force && `alter table ${nombre} force row level security;`,
    ].filter(Boolean)
    if (faltan.length) {
      problemas.push(`crea la tabla ${nombre} sin RLS explícito. Añade después del create table:\n` +
        faltan.map((l) => `        ${l}`).join('\n'))
    }
  }
  return problemas
}

function informar(archivo, problemas) {
  console.error(`✖ ${archivo}`)
  for (const p of problemas) console.error(`   - ${p}`)
}

const archivos = readdirSync(DIR).filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f)).sort()
const leer = (f) => readFileSync(join(DIR, f), 'utf8')

if (process.argv.includes('--validar')) {
  let malos = 0
  for (const f of archivos) {
    const problemas = validarMigracion(leer(f))
    if (problemas.length) { informar(f, problemas); malos++ } else console.log(`✔ ${f}`)
  }
  if (malos) console.error(`\n${malos} archivo(s) no cumplen las reglas. Ver SKILL.md → "Reglas de seguridad obligatorias".`)
  process.exit(malos ? 1 : 0)
}

// ─── Aplicación ─────────────────────────────────────────────────────────────────────────

if (!DB_USER || !DB_PASSWORD || !DB_SCHEMA) {
  console.error('Faltan DB_USER, DB_PASSWORD o DB_SCHEMA. Ejecuta con: node --env-file=.env.db scripts/migrar.mjs')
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
  const problemas = new Map(pendientes.map((f) => [f, validarMigracion(leer(f))]))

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
