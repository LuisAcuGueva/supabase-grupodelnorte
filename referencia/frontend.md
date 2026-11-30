# Referencia frontend — Vue 3 + TypeScript + Vite

El proyecto nace con `proyecto-nuevo` (Vue 3 + TypeScript + Router + Pinia + ESLint + Prettier) y ya trae
`@supabase/supabase-js` y el cliente en `src/lib/supabase.ts`. Si falta algo:

```bash
npm install @supabase/supabase-js
```

## `src/lib/supabase.ts` — cliente único

Es el cliente oficial: es el mismo que genera `proyecto-nuevo`; si falta, cópialo tal cual desde
`plantillas/supabase.ts` (mismo contenido que este bloque). Si cambias uno, cambia el otro.

```ts
import { createClient } from '@supabase/supabase-js'

// Leer el tipo de enlace ANTES de crear el cliente (el cliente limpia el #hash de la URL al iniciar).
// Invitación: #access_token=…&type=invite · Recuperación: type=recovery · Error: #error=…&error_code=otp_expired
const hash = new URLSearchParams(window.location.hash.slice(1))
export const enlaceAuth: { tipo: string | null; error: string | null } = {
  tipo: hash.get('type'),                       // 'invite' | 'recovery' | null
  error: hash.get('error_description'),
}

export const SLUG: string = import.meta.env.VITE_SUPABASE_SCHEMA
export const BUCKET: string = import.meta.env.VITE_SUPABASE_BUCKET

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  { db: { schema: SLUG } },                    // no cambiar auth.flowType: las invitaciones usan el flujo implícito
)

export const control = () => supabase.schema('control')
```

Tipos de las variables: `plantillas/env.d.ts` (cópialo a la raíz del proyecto, junto a `vite.config.ts`; si
`create-vue` ya creó un `env.d.ts`, añade ahí la interfaz `ImportMetaEnv`).

## `src/composables/useSesion.ts` — sesión + rol en el proyecto

```ts
import { ref, computed } from 'vue'
import type { Session } from '@supabase/supabase-js'
import { supabase, control, SLUG } from '@/lib/supabase'

// Roles por defecto: 'admin' | 'editor' | 'lector'. El administrador puede añadir otros (p. ej. 'supervisor'),
// por eso el tipo es string. null = no es miembro del proyecto.
export type Rol = string

interface MiProyecto {
  proyecto: string
  nombre: string
  rol: string
  url_app: string | null
}

const sesion = ref<Session | null>(null)
const rol = ref<Rol | null>(null)
const cargando = ref(true)
let iniciado: Promise<void> | undefined

async function cargarRol(): Promise<void> {
  if (!sesion.value) { rol.value = null; return }
  const { data, error } = await control().rpc('mis_proyectos')
  if (error) throw error
  rol.value = (data as MiProyecto[]).find((p) => p.proyecto === SLUG)?.rol ?? null
  if (rol.value) {
    // Perfil visible para los demás miembros (si el proyecto tiene la tabla perfiles).
    // Solo se envía `email`: `id` lo pone la BD (default auth.uid()) y no tiene grant update (SKILL.md §4c);
    // enviarlo haría fallar el `on conflict do update`. RLS compara el correo con el JWT (§4b).
    await supabase.from('perfiles').upsert(
      { email: sesion.value.user.email },
      { onConflict: 'id', ignoreDuplicates: false },
    )
  }
}

export function iniciarSesion(): Promise<void> {
  iniciado ??= (async () => {
    const { data } = await supabase.auth.getSession()
    sesion.value = data.session
    await cargarRol()
    cargando.value = false
    supabase.auth.onAuthStateChange((evento, s) => {
      sesion.value = s
      // no hacer await de llamadas a Supabase dentro del callback: diferirlas
      if (evento === 'SIGNED_IN' || evento === 'SIGNED_OUT' || evento === 'USER_UPDATED') {
        setTimeout(() => cargarRol().catch(console.error), 0)
      }
    })
  })()
  return iniciado
}

export function useSesion() {
  return {
    sesion, rol, cargando,
    usuario: computed(() => sesion.value?.user ?? null),
    esMiembro: computed(() => !!rol.value),
    puede: (...roles: Rol[]) => rol.value !== null && roles.includes(rol.value),   // puede('admin','editor')
    recargarRol: cargarRol,
  }
}
```

Si el proyecto no tiene `perfiles`, quita el `upsert`. Si el proyecto aún está **pendiente** (`.env.local` con
`PENDIENTE`), `iniciarSesion()` fallará al llamar a la API: la interfaz puede mostrar el login pero no entrar de verdad.

## Router — guardia de acceso (`src/router/index.ts`)

```ts
import { createRouter, createWebHistory } from 'vue-router'
import { enlaceAuth } from '@/lib/supabase'
import { iniciarSesion, useSesion } from '@/composables/useSesion'

// Tipar `meta` de las rutas (poner en src/router/index.ts o en un .d.ts)
declare module 'vue-router' {
  interface RouteMeta {
    publica?: boolean
    roles?: string[]
  }
}

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('@/views/Login.vue'), meta: { publica: true } },
    { path: '/recuperar', component: () => import('@/views/Recuperar.vue'), meta: { publica: true } },
    { path: '/definir-clave', component: () => import('@/views/DefinirClave.vue'), meta: { publica: true } },
    { path: '/sin-acceso', component: () => import('@/views/SinAcceso.vue') },
    { path: '/', component: () => import('@/views/Inicio.vue') },
    { path: '/miembros', component: () => import('@/views/Miembros.vue'), meta: { roles: ['admin'] } },
  ],
})

let primera = true
router.beforeEach(async (to) => {
  await iniciarSesion()
  if (primera) {
    primera = false
    if (enlaceAuth.tipo === 'invite' || enlaceAuth.tipo === 'recovery' || enlaceAuth.error) {
      return { path: '/definir-clave' }
    }
  }
  const { sesion, rol } = useSesion()
  if (to.meta.publica) return true
  if (!sesion.value) return { path: '/login', query: { volver: to.fullPath } }
  if (!rol.value && to.path !== '/sin-acceso') return { path: '/sin-acceso' }
  if (to.meta.roles && (!rol.value || !to.meta.roles.includes(rol.value))) return { path: '/' }
  return true
})

export default router
```

La guardia es comodidad de UI. Lo que protege los datos es RLS.

## Login, recuperación y definir contraseña

```ts
// Login
const { error } = await supabase.auth.signInWithPassword({ email, password })
// error.message 'Invalid login credentials' → "Correo o contraseña incorrectos"

// Recuperar (envía correo; el enlace vuelve a /definir-clave de ESTA app, también en localhost)
await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/definir-clave` })

// /definir-clave: llega con sesión ya iniciada (por invitación o recuperación)
//  - si enlaceAuth.error → "El enlace venció o ya se usó. Pide uno nuevo" + botón a /recuperar
//  - si no hay sesión → redirigir a /login
const { error } = await supabase.auth.updateUser({ password: nueva })   // mínimo 6 caracteres; pide confirmarla
// luego: router.replace('/')

// Salir
await supabase.auth.signOut()
```

- **No** hay `signUp`. Una persona entra solo si un admin del proyecto la invita.
- Las invitaciones vuelven a la `url_app` del proyecto (configurada por el administrador). Para probar invitaciones
  en local, pide al administrador que ponga temporalmente `http://localhost:5173` como `url_app`.
- Límite: un correo cada 30 s por usuario.

## Datos

```ts
import { supabase } from '@/lib/supabase'

const { data, error } = await supabase
  .from('tareas')
  .select('id, titulo, estado, vence_el, asignado:perfiles!asignado_a(id, nombre, email)')
  .order('creado_en', { ascending: false })

await supabase.from('tareas').insert({ titulo, descripcion })            // creado_por lo pone la BD
await supabase.from('tareas').update({ estado: 'hecha' }).eq('id', id)
await supabase.from('tareas').delete().eq('id', id)
```

- Siempre revisa `error`. Un `update`/`delete` que RLS no permite **no da error**: afecta 0 filas. Si necesitas
  saberlo, añade `.select()` y comprueba que `data.length > 0`.
- Nunca envíes `creado_por` ni ids de otros usuarios "para saltar" permisos: las políticas lo validan.
- En `update`/`upsert` envía solo columnas editables. Una columna protegida (`id`, `creado_por`, `creado_en`…) da
  `42501 permission denied` (SKILL.md §4c).

## Panel de miembros (solo admin)

```ts
import { control, SLUG } from '@/lib/supabase'

const { data: miembros }     = await control().rpc('miembros_de', { p_proyecto: SLUG })
const { data: pendientes }   = await control().rpc('invitaciones_de', { p_proyecto: SLUG })
const { data: r, error }     = await control().rpc('invitar', { p_proyecto: SLUG, p_email: email, p_rol: 'lector' })
// r.estado: 'miembro_agregado' (ya tenía cuenta: acceso inmediato) | 'invitacion_enviada' (le llega un correo)
await control().rpc('cambiar_rol',         { p_proyecto: SLUG, p_user_id: id, p_rol: 'editor' })
await control().rpc('quitar_miembro',      { p_proyecto: SLUG, p_user_id: id })
await control().rpc('cancelar_invitacion', { p_proyecto: SLUG, p_email: email })
```

Errores a mostrar tal cual (vienen en español): "No autorizado…", "Correo inválido…", rol inexistente,
"el proyecto quedaría sin admin". Tras cambiar el propio rol, llama `recargarRol()`.

## Storage (bucket privado `<slug>`)

```ts
import { supabase, BUCKET } from '@/lib/supabase'

// SUBIR: primero el archivo, después la fila. Si la fila falla, borrar el archivo.
// La ruta debe estar en la carpeta de su registro: el check de la tabla lo exige (SKILL.md §4d).
const ruta = `tareas/${tareaId}/${crypto.randomUUID()}-${nombreSeguro(archivo.name)}`
const { error: eSubir } = await supabase.storage.from(BUCKET).upload(ruta, archivo, { contentType: archivo.type })
if (!eSubir) {
  const { error: eFila } = await supabase.from('adjuntos').insert({ tarea_id: tareaId, ruta, nombre: archivo.name })
  if (eFila) await supabase.storage.from(BUCKET).remove([ruta])   // no dejar el archivo huérfano
}
// Máximo 50 MB por archivo.

// VER: enlace temporal (bucket privado)
const { data } = await supabase.storage.from(BUCKET).createSignedUrl(ruta, 3600)   // ver/descargar (1 h)

// BORRAR: primero la fila, después los archivos (SKILL.md §4e). Mejor un archivo huérfano que una fila sin archivo.
const rutas = tarea.adjuntos.map((a) => a.ruta)             // guardarlas ANTES: on delete cascade borra los adjuntos
const { data: borradas, error: eBorrar } = await supabase.from('tareas').delete().eq('id', tarea.id).select('id')
if (eBorrar || !borradas.length) throw eBorrar ?? new Error('Sin permiso para borrar')   // RLS: 0 filas, sin error
if (rutas.length) {
  const { error: eArch } = await supabase.storage.from(BUCKET).remove(rutas)
  if (eArch) avisar('Se borró la tarea, pero quedaron archivos sin borrar')            // no revertir la fila
}

// Las claves de Storage no admiten todos los caracteres: dejar letras, números, punto, guion y _
function nombreSeguro(nombre: string): string {
  return nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').slice(-100)
}
```

No uses `getPublicUrl` (el bucket es privado). Solo `admin` y `editor` pueden subir/borrar; oculta esos botones
a `lector`, pero recuerda que el servidor lo impone igual.

## Variables de entorno

`.env.local` (no se sube a git; lo crea `proyecto-nuevo` y el administrador entrega los valores definitivos):
```
VITE_SUPABASE_URL=https://supabase.grupodelnorte.cloud
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
VITE_SUPABASE_SCHEMA=<slug>
VITE_SUPABASE_BUCKET=<slug>
```
Son las **únicas** variables del dev: no hay `.env.db` ni credenciales de base de datos en su PC. Si
`VITE_SUPABASE_PUBLISHABLE_KEY` contiene `PENDIENTE`, el proyecto aún no existe en el servidor (ver SKILL.md §10).
Vite lee `.env.local` al arrancar: tras cambiarlo, reinicia `npm run dev`.

## Publicación

`npm run build` genera `dist/`. El administrador la publica en `https://<slug>.grupodelnorte.cloud`
(nginx con fallback a `index.html` para `createWebHistory`).

## Nota: versión JavaScript (proyectos antiguos)

Los proyectos nuevos son TypeScript. Si un proyecto existente sigue en JavaScript, usa los mismos bloques con
extensión `.js` y sin tipos (quita `: string`, `: Promise<void>`, `import type …`, `<Session | null>`, el `declare module`
de `RouteMeta` y la interfaz `MiProyecto`); el cliente está en `plantillas/supabase.js`. Vue 2 con Vue CLI usa
`process.env.VUE_APP_SUPABASE_*` en lugar de `import.meta.env.VITE_SUPABASE_*`.
