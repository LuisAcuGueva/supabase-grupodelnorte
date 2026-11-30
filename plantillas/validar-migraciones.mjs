// Valida supabase/migrations/*.sql SIN conectarse a ninguna base de datos.
//   node scripts/validar-migraciones.mjs        (o: npm run db:validar)
// Sin dependencias: solo Node 20.19+ / 22.12+.
//
// El esquema del proyecto se lee de VITE_SUPABASE_SCHEMA en .env.local (o, si no existe, en .env.example).
//
// Rechaza (con mensaje claro) una migración que:
//   - crea una tabla sin `enable row level security` + `force row level security` en el MISMO archivo,
//   - contiene `disable row level security`,
//   - da permisos a `anon` (o a `public`, que incluye a anon),
//   - usa `service_role`,
//   - toca los esquemas auth, storage, control o public (solo se permiten las funciones auth.uid(), auth.jwt(),
//     control.es_miembro(), control.tiene_rol() y control.rol_en()),
//   - crea, cambia o borra objetos fuera del esquema del proyecto (o sin calificar con el esquema),
//   - contiene begin / commit / rollback (el administrador aplica cada archivo dentro de una transacción),
//   - no se llama NNNN_descripcion.sql o repite un número.
//
// También lo usa el administrador (administrador/migrar.mjs) antes de aplicar: exporta `validarMigracion`.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// ─── Lectura del esquema del proyecto ───────────────────────────────────────────────────

// Devuelve { esquema, origen } o lanza Error con un mensaje para el dev.
export function leerEsquema(dir = process.cwd()) {
  for (const nombre of ['.env.local', '.env.example']) {
    const ruta = join(dir, nombre)
    if (!existsSync(ruta)) continue
    for (const linea of readFileSync(ruta, 'utf8').split(/\r?\n/)) {
      const m = /^\s*VITE_SUPABASE_SCHEMA\s*=\s*(.*?)\s*$/.exec(linea)
      if (!m) continue
      const valor = m[1].replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2').trim()
      if (/^[a-z_][a-z0-9_]*$/.test(valor)) return { esquema: valor, origen: nombre }
      throw new Error(`VITE_SUPABASE_SCHEMA en ${nombre} no es un esquema válido ("${valor}"). Debe ser el nombre del proyecto en snake_case.`)
    }
  }
  throw new Error('No encuentro VITE_SUPABASE_SCHEMA en .env.local ni en .env.example. Ejecuta el comando desde la raíz del proyecto.')
}

// ─── Limpieza del SQL ───────────────────────────────────────────────────────────────────

// Quita comentarios y, según las opciones, cadenas '…' y cuerpos $tag$…$tag$ para no confundir texto con sentencias.
//   cadenas: true  → conserva el contenido de las cadenas
//   cuerpos: true  → conserva (limpio) el contenido de los cuerpos $$…$$ de funciones
// Los identificadores entre comillas dobles se conservan siempre.
function limpiarSql(sql, { cadenas = false, cuerpos = false } = {}) {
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
      out += cadenas ? sql.slice(i, j + 1) : "''"
      i = j + 1
    } else if (c === '"') {
      let j = i + 1
      while (j < sql.length && !(sql[j] === '"' && sql[j + 1] !== '"')) j += sql[j] === '"' ? 2 : 1
      out += sql.slice(i, j + 1)
      i = j + 1
    } else if (c === '$' && /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.test(sql.slice(i))) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))[0]
      const fin = sql.indexOf(tag, i + tag.length)
      const cuerpo = sql.slice(i + tag.length, fin < 0 ? sql.length : fin)
      out += cuerpos ? ` ${limpiarSql(cuerpo, { cadenas, cuerpos })} ` : ' '
      i = fin < 0 ? sql.length : fin + tag.length
    } else {
      out += c
      i++
    }
  }
  return out
}

// ─── Nombres de objetos ─────────────────────────────────────────────────────────────────

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`
const NOMBRE = String.raw`(${IDENT}(?:\s*\.\s*${IDENT})?)`

// "Esquema"."Tabla" → { esquema, nombre } normalizados (sin comillas: minúsculas; con comillas: literal)
function partir(nombre) {
  const partes = nombre.match(new RegExp(IDENT, 'g')).map((p) =>
    p.startsWith('"') ? p.slice(1, -1).replace(/""/g, '"') : p.toLowerCase(),
  )
  return partes.length === 2 ? { esquema: partes[0], nombre: partes[1] } : { esquema: null, nombre: partes[0] }
}
const clave = (n, esquema) => { const p = partir(n); return `${p.esquema ?? esquema}.${p.nombre}` }

const RE_CREATE_TABLA = new RegExp(
  String.raw`^create\s+(?:(?:global|local)\s+)?(temp|temporary|unlogged)?\s*table\s+(?:if\s+not\s+exists\s+)?${NOMBRE}`,
  'i',
)
const RE_ALTER_TABLA = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NOMBRE}\s+([\s\S]*)$`, 'i')

// create / alter / drop de objetos con nombre propio (el nombre va dentro de un esquema)
const TIPOS = 'table|view|materialized\\s+view|function|procedure|type|domain|sequence|foreign\\s+table'
const RE_OBJETO = new RegExp(
  String.raw`^(create|alter|drop)\s+(?:or\s+replace\s+)?(?:(?:global|local)\s+)?(?:(?:temp|temporary|unlogged|recursive)\s+)?` +
  String.raw`(${TIPOS})\s+(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?${NOMBRE}`,
  'i',
)
// objetos que cuelgan de una tabla: el esquema lo da la tabla (`on esquema.tabla`)
const RE_SOBRE_TABLA = new RegExp(
  String.raw`^(?:create\s+(?:or\s+replace\s+)?(?:unique\s+)?(?:constraint\s+)?(?:index|trigger|policy|rule)|` +
  String.raw`alter\s+(?:policy|trigger|index)|drop\s+(?:policy|trigger))\b[\s\S]*?\bon\s+(?:only\s+)?${NOMBRE}`,
  'i',
)
// grant / revoke … on [tipo] objeto, …   |   … on all tables in schema X
const RE_PERMISO_ON = new RegExp(
  String.raw`^(?:grant|revoke)\b[\s\S]*?\bon\s+(?:(?:(?:all\s+)?(?:tables?|sequences?|functions?|procedures?|routines?)\s+in\s+)?schema\s+${NOMBRE}|` +
  String.raw`(?:table|sequence|function|procedure|routine|type|domain)?\s*${NOMBRE})`,
  'i',
)
const RE_ESQUEMA_DDL = new RegExp(String.raw`^(create|alter|drop)\s+schema\s+(?:if\s+(?:not\s+)?exists\s+)?${NOMBRE}`, 'i')
const RE_COMENTARIO = new RegExp(
  String.raw`^comment\s+on\s+(?:${TIPOS}|column)\s+${NOMBRE}`,
  'i',
)

const ESQUEMAS_PROHIBIDOS = ['auth', 'storage', 'control', 'public']
// Las únicas referencias permitidas a esos esquemas: funciones que las reglas piden usar.
const FUNCIONES_PERMITIDAS = new Set(['auth.uid', 'auth.jwt', 'control.es_miembro', 'control.tiene_rol', 'control.rol_en'])

// ─── Validación de un archivo ───────────────────────────────────────────────────────────

// Devuelve la lista de problemas de un archivo (vacía si está bien). `esquema`: el esquema del proyecto.
export function validarMigracion(sql, esquema) {
  const problemas = []
  const agregar = (p) => { if (!problemas.includes(p)) problemas.push(p) }

  // 1. Búsquedas en todo el texto, incluidos los cuerpos de funciones ($$…$$)
  const completo = limpiarSql(sql, { cadenas: true, cuerpos: true })
  if (/\bservice_role\b/i.test(completo)) {
    agregar('usa service_role. Esa clave/rol no existe para el dev y jamás va en una migración ni en el frontend')
  }
  const sinCadenas = limpiarSql(sql, { cuerpos: true })
  const reEsquema = new RegExp(String.raw`(?<![\w$."])"?(${ESQUEMAS_PROHIBIDOS.join('|')})"?\s*\.\s*("?[A-Za-z_][\w$]*"?)(\s*\()?`, 'gi')
  for (const m of sinCadenas.matchAll(reEsquema)) {
    const esq = m[1].toLowerCase()
    const nombre = m[2].replace(/"/g, '').toLowerCase()
    if (m[3] && FUNCIONES_PERMITIDAS.has(`${esq}.${nombre}`)) continue
    const pista =
      esq === 'auth' && nombre === 'users' ? 'guarda el uuid con default auth.uid() en vez de una clave foránea o un select a auth.users'
      : esq === 'auth' ? 'del esquema auth solo se permiten auth.uid() y auth.jwt()'
      : esq === 'control' ? 'a control solo se llega por control.es_miembro(), control.tiene_rol() y control.rol_en()'
      : esq === 'storage' ? 'las políticas de storage.objects y los buckets los crea el administrador'
      : 'tus objetos van en el esquema del proyecto'
    agregar(`toca el esquema ${esq} ("${esq}.${nombre}"): ${pista}`)
  }

  // 2. Sentencias (sin cadenas ni cuerpos de funciones)
  const sentencias = limpiarSql(sql).split(';').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)

  if (sentencias.some((s) => /^(begin|commit|rollback|end|start transaction)( work| transaction)?$/i.test(s))) {
    agregar('contiene begin/commit/rollback: quítalos, el administrador aplica cada archivo dentro de una transacción')
  }

  const tablas = new Map() // clave esquema.tabla → { nombre, enable, force }
  for (const s of sentencias) {
    // disable row level security
    if (/\bdisable\s+row\s+level\s+security\b/i.test(s)) {
      agregar(`"${s.slice(0, 80)}": no se puede desactivar RLS. Si algo no se ve, falta una política`)
    }
    // grants a anon / public
    const g = /^(?:grant|alter\s+default\s+privileges\b[\s\S]*?\bgrant)\b[\s\S]*?\bto\b([\s\S]*)$/i.exec(s)
    if (g && /(^|[\s,"])(anon|public)(["\s,;]|$)/i.test(g[1])) {
      agregar(`da permisos a anon/public ("${s.slice(0, 80)}"). El acceso sin login solo lo concede el administrador`)
    }

    // Objetos fuera del esquema del proyecto
    const fuera = (nombre, accion) => {
      const p = partir(nombre)
      if (p.esquema === null) {
        agregar(`${accion} sin calificar con el esquema ("${nombre}"). Escribe ${esquema}.${p.nombre}`)
      } else if (p.esquema !== esquema && !ESQUEMAS_PROHIBIDOS.includes(p.esquema)) {
        agregar(`${accion} fuera del esquema del proyecto ("${p.esquema}.${p.nombre}"). Todo va en ${esquema}`)
      }
      // los esquemas auth/storage/control/public ya los reporta la búsqueda del paso 1
      if (ESQUEMAS_PROHIBIDOS.includes(p.esquema ?? '')) {
        const hay = problemas.some((x) => x.includes(`"${p.esquema}.${p.nombre}"`))
        if (!hay) agregar(`${accion} en el esquema ${p.esquema} ("${p.esquema}.${p.nombre}"): los esquemas auth, storage, control y public no se tocan`)
      }
    }
    let m
    if (RE_CREATE_TABLA.test(s) && /^temp/i.test(RE_CREATE_TABLA.exec(s)[1] ?? '')) {
      continue // las temporales no viven en el esquema
    } else if ((m = RE_ESQUEMA_DDL.exec(s))) {
      agregar(`${m[1].toLowerCase()} schema ${m[2]}: los esquemas los crea el administrador`)
    } else if ((m = RE_OBJETO.exec(s))) {
      fuera(m[3], `${m[1].toLowerCase()} ${m[2].toLowerCase().replace(/\s+/g, ' ')}`)
    } else if ((m = RE_SOBRE_TABLA.exec(s))) {
      fuera(m[1], 'objeto sobre una tabla')
    } else if ((m = RE_PERMISO_ON.exec(s))) {
      const nombre = m[1] ?? m[2]
      if (nombre) {
        const p = partir(nombre)
        if (m[1]) { if (p.nombre !== esquema) fuera(`${nombre}.x`, 'permiso sobre el esquema') }
        else if (p.esquema !== null) fuera(nombre, 'permiso')
        else agregar(`permiso sobre un objeto sin calificar con el esquema ("${nombre}"). Escribe ${esquema}.${p.nombre}`)
      }
    } else if ((m = RE_COMENTARIO.exec(s))) {
      fuera(m[1], 'comentario')
    }

    // Seguimiento de RLS por tabla
    const mc = RE_CREATE_TABLA.exec(s)
    if (mc) {
      tablas.set(clave(mc[2], esquema), { nombre: mc[2], enable: false, force: false })
      continue
    }
    const ma = RE_ALTER_TABLA.exec(s)
    if (!ma) continue
    const t = tablas.get(clave(ma[1], esquema))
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
      agregar(`crea la tabla ${nombre} sin RLS explícito. Añade después del create table:\n` +
        faltan.map((l) => `        ${l}`).join('\n'))
    }
  }
  return problemas
}

// ─── Programa ───────────────────────────────────────────────────────────────────────────

function informar(archivo, problemas) {
  console.error(`✖ ${archivo}`)
  for (const p of problemas) console.error(`   - ${p}`)
}

function main() {
  const DIR = 'supabase/migrations'
  let esquema
  try {
    esquema = leerEsquema()
  } catch (e) {
    console.error(`✖ ${e.message}`)
    return 2
  }
  if (!existsSync(DIR)) {
    console.error(`✖ No existe la carpeta ${DIR}. Ejecuta el comando desde la raíz del proyecto.`)
    return 2
  }
  console.log(`Esquema del proyecto: ${esquema.esquema} (de ${esquema.origen})\n`)

  const todos = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
  if (!todos.length) { console.log('No hay migraciones en supabase/migrations/.'); return 0 }

  let malos = 0
  const numeros = new Map()
  for (const f of todos) {
    const problemas = []
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(f)) {
      problemas.push('el nombre debe ser NNNN_descripcion.sql (4 dígitos, guion bajo, minúsculas/números/_). Ej.: 0002_agregar_prioridad.sql')
    } else {
      const n = f.slice(0, 4)
      if (numeros.has(n)) problemas.push(`el número ${n} ya lo usa ${numeros.get(n)}: cada migración lleva el siguiente número libre`)
      else numeros.set(n, f)
    }
    problemas.push(...validarMigracion(readFileSync(join(DIR, f), 'utf8'), esquema.esquema))
    if (problemas.length) { informar(f, problemas); malos++ } else console.log(`✔ ${f}`)
  }
  if (malos) {
    console.error(`\n${malos} archivo(s) no cumplen las reglas. Ver SKILL.md → "Reglas de seguridad obligatorias".`)
    console.error('Si una migración ya se subió a GitHub no la edites: corrige el problema en una migración nueva.')
    return 1
  }
  console.log(`\nTodas las migraciones (${todos.length}) cumplen las reglas.`)
  return 0
}

// Solo ejecuta el programa cuando se llama directamente (no cuando lo importa migrar.mjs).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main()
