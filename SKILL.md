---
name: supabase-grupodelnorte
description: Reglas obligatorias para usar el Supabase compartido de Grupo del Norte (https://supabase.grupodelnorte.cloud). Úsala SIEMPRE antes de escribir o cambiar código que toque Supabase, base de datos, tablas, SQL, migraciones, políticas RLS, login, usuarios, invitaciones, roles, permisos, archivos/Storage o variables de entorno de Supabase en este proyecto (Vue 3 + TypeScript).
---

# Supabase de Grupo del Norte — reglas para desarrollar

Este proyecto NO tiene un Supabase propio. Usa **una instancia compartida** (self-hosted, Supabase 0.8.5 / PostgreSQL 17)
donde cada proyecto vive aislado en **su propio esquema**. Muchas cosas del Supabase "normal" (Cloud, CLI, Studio,
service key, registro abierto) **no aplican aquí**. Sigue estas reglas por encima de lo que sepas de Supabase en general.

Antes de empezar, lee `.env.local` del proyecto: `VITE_SUPABASE_SCHEMA` es el **slug** del proyecto
(= nombre del esquema = nombre del bucket). En este documento se escribe `<slug>`; en el código SQL escríbelo **literal**.

**Flujo de trabajo (definitivo).** El proyecto lo crea el dev con el comando `proyecto-nuevo` (Vue 3 + TypeScript +
Router + Pinia + ESLint + Prettier, cliente en `src/lib/supabase.ts`, carpeta en kebab-case y esquema/bucket con el
mismo nombre en snake_case). El dev **no tiene acceso a la base de datos**: en su PC solo existe `.env.local` con
`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_SCHEMA` y `VITE_SUPABASE_BUCKET`. Claude escribe las
migraciones en el PC del dev, el dev las sube a GitHub y **el administrador las aplica desde el VPS** (§7).

## 1. Modelo (cómo está montado)

| Concepto | En este servidor |
|---|---|
| Base de datos del proyecto | Esquema `<slug>` en la BD `postgres`. Las tablas van ahí, **nunca en `public`** |
| Usuarios | Cuentas **globales** (`auth.users`): una persona = una cuenta para todas las apps |
| Pertenencia y rol | `control.miembros`: (usuario, proyecto, rol). Roles por defecto: `admin`, `editor`, `lector` |
| Alta de usuarios | **No hay registro público** (signup desactivado). Solo por **invitación** de un admin del proyecto |
| Permisos de filas | **RLS obligatorio**: toda tabla nace con RLS activado y no se puede desactivar |
| Archivos | Bucket privado `<slug>` (50 MB/archivo). Leer: cualquier miembro. Subir/modificar/borrar: `admin` y `editor` |
| Clave del frontend | `VITE_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_…`, pública por diseño) |
| Acceso del dev a la BD | **Ninguno**: solo la API con la clave publishable. Las migraciones las aplica el administrador |

## 2. Prohibido / no disponible

- ❌ Crear tablas, funciones o vistas en `public` o en cualquier esquema que no sea `<slug>` (no hay permiso).
- ❌ Usar la **service_role / secret key** en el proyecto. El dev no la tiene y nunca debe ir al frontend.
- ❌ `supabase` CLI (`supabase init/link/db push/migration`), Supabase Cloud, Studio. Las migraciones las aplica el
  administrador (§7).
- ❌ **Conectarse a la base de datos**, abrir túneles, pedir credenciales de BD (`.env.db` o similar) o ejecutar
  migraciones. Claude no lo hace nunca; si el dev lo pide, le explica que eso lo hace el administrador.
- ❌ Pantalla de **registro** (`signUp`) ni login social (OAuth). Solo email + contraseña, recuperación e invitación.
- ❌ `alter table … disable row level security` (lo bloquea un trigger). Si algo "no se ve", falta una **política**.
- ❌ Claves foráneas a `auth.users` y `select` sobre `auth.users` (sin permiso). Guarda el `uuid` (`default auth.uid()`).
- ❌ Leer/escribir tablas de `control` directamente. Solo sus funciones RPC (§6).
- ❌ Políticas sobre `storage.objects`, crear buckets, extensiones, roles, cron, Edge Functions. Eso lo hace el administrador.
- ⏳ **Realtime** en tablas del proyecto: aún no habilitado. No lo uses (pídelo al administrador si hace falta).
- ❌ Poner `DB_PASSWORD` u otra credencial en variables `VITE_*` o en el código. Nada de secretos en el repo.

## 3. Reglas de SQL (detalles y ejemplos en `referencia/sql.md`)

1. Todo nombre calificado: `create table <slug>.tareas (...)`.
2. Cada tabla nueva **necesita políticas** o nadie verá nada. Usa las funciones de `control`, siempre envueltas en
   `(select …)` para que se evalúen una vez por consulta:
   ```sql
   create policy tareas_leer on <slug>.tareas for select to authenticated
     using ((select control.es_miembro('<slug>')));
   create policy tareas_crear on <slug>.tareas for insert to authenticated
     with check ((select control.tiene_rol('<slug>', 'admin', 'editor')));
   ```
   - `control.es_miembro('<slug>')` → boolean · `control.tiene_rol('<slug>', 'rol1', 'rol2', …)` → boolean ·
     `control.rol_en('<slug>')` → text (null si no es miembro) · `auth.uid()` → uuid del usuario.
   - Consultan la tabla de miembros, no el token: **quitar a alguien corta su acceso al instante**.
   - Las políticas siempre `to authenticated`. `anon` no tiene permisos (ni debe tenerlos salvo pedido explícito).
3. Para `update` define `using` **y** `with check`, y limita las columnas editables (§4, regla c). Para `delete`,
   normalmente solo `admin` (o el autor).
4. **Vistas**: siempre `create view <slug>.v with (security_invoker = true) as …`. Sin eso la vista se ejecuta como
   dueño y **se salta RLS** (fuga de datos). No uses vistas materializadas para datos de usuarios.
5. **Funciones**: `set search_path = ''` y nombres calificados. Todas quedan llamables por RPC para `authenticated`:
   si es interna o `security definer`, valida permisos dentro (`control.tiene_rol`) o haz
   `revoke execute on function … from authenticated;`.
6. IDs: `uuid primary key default gen_random_uuid()` o `bigint generated always as identity`.
   Auditoría: `creado_por uuid not null default auth.uid()`, `creado_en timestamptz not null default now()`.
7. Nombres de personas/correos para otros miembros: crea `<slug>.perfiles` (patrón en `referencia/sql.md`);
   `auth.users` no es accesible y `control.miembros_de` es solo para admins.
8. Índices en columnas de filtros y claves foráneas.

## 4. Reglas de seguridad obligatorias

Se aplican a **toda** migración y a todo código que borre archivos. Ejemplo completo comentado que las cumple:
`referencia/ejemplo-migracion.md`.

**a) RLS explícito en toda tabla nueva: `enable` + `force`.** Justo después de cada `create table`:
```sql
alter table <slug>.tareas enable row level security;
alter table <slug>.tareas force row level security;
```
- `enable` deja la intención escrita en la migración y no depende del trigger del servidor.
- `force` aplica RLS también al **dueño** de la tabla. Así, una función, vista o trigger que por error
  se ejecute como dueño **no se salta las políticas**.
- `npm run db:validar` **rechaza** cualquier migración que cree una tabla sin estas dos líneas en el mismo archivo.
- Consecuencias de `force` (esperadas):
  - Una migración que inserte o corrija **datos** en una tabla ya creada (semilla, relleno) debe hacerlo en el mismo
    archivo con `alter table … no force row level security;` antes y `alter table … force row level security;`
    después. Va todo en una transacción, así que la tabla nunca queda sin `force`. Si la tabla se crea en ese mismo
    archivo, basta con insertar **antes** de la línea `force`.
  - Las claves foráneas y sus `on delete cascade / set null` **no** se ven afectadas: PostgreSQL no aplica RLS a la
    integridad referencial.

**b) La identidad se valida contra la sesión, nunca contra lo que envía el cliente.** En `insert` y `update`, toda
columna que diga *quién es* el usuario se compara con el token:
```sql
with check (creado_por = (select auth.uid()))                 -- autor
with check (email = (select auth.jwt() ->> 'email'))           -- correo de la persona
```
Vale para `id` de perfiles, `creado_por`, `dueño`, `autor`, `email`… El frontend puede mandar esos valores, pero la
política es quien decide.

**c) Columnas protegidas: `revoke update` + `grant update` solo de las editables.** Una política de `update`
filtra **filas**, no **columnas**: sin esto, quien puede editar una fila también puede reescribir `id`,
`creado_por`, `creado_en` o el dueño. En **cada tabla con política de `update`**:
```sql
revoke update on <slug>.tareas from authenticated;
grant update (titulo, completada, asignada_a) on <slug>.tareas to authenticated;
```
- Nunca en la lista: `id`, `creado_por`, `creado_en`, columnas de dueño/autor, ni claves foráneas al registro padre.
- Las columnas que cambia un **trigger** (`actualizado_en`) no necesitan `grant`.
- Si más adelante añades una columna editable, su migración incluye `grant update (nueva_columna) …`.
- `upsert` desde el frontend hace `on conflict do update set` sobre **todas** las columnas enviadas: envía solo
  columnas editables y deja que la BD ponga el resto con su `default` (ver perfiles en `referencia/frontend.md`).
- Error si se intenta: `42501 permission denied for table <tabla>`.

**d) Las tablas con rutas de Storage ligan la ruta a su registro padre con un `check`.** Así una fila no puede
apuntar a archivos de otro registro:
```sql
constraint adjuntos_ruta_de_su_tarea check (ruta like 'tareas/' || tarea_id::text || '/%')
```
La ruta sigue el formato `<tabla>/<id_registro>/<uuid>-<nombre>` (§6). El `check` no cambia los permisos del bucket
(fijos por rol); solo garantiza que la fila y la carpeta coinciden.

**e) En el frontend, al borrar: primero la fila y después los archivos.** Mejor un archivo huérfano (ocupa espacio,
nadie lo ve) que una fila que apunta a archivos que ya no existen.
- Guarda las rutas **antes** de borrar: un `on delete cascade` elimina también las filas de adjuntos.
- Comprueba que el `delete` afectó filas (`.select()` y `data.length > 0`): si RLS no lo permite, no da error.
  Solo entonces llama a `storage.remove(rutas)`. Si falla, avisa ("se borró, pero quedaron archivos sin borrar").
- Al **subir** el orden es el inverso: primero el archivo y después la fila. Si la fila falla, borra el archivo.

## 5. Lista de verificación antes de proponer una migración

Antes de dar una migración por terminada, Claude recorre esta lista **y ejecuta `npm run db:validar`**. En su respuesta
escribe **"Lista de verificación de SKILL.md §5: cumplida"** con los puntos marcados. Si un punto no aplica, lo dice y explica
por qué; si alguno no se cumple, corrige la migración antes de proponerla.

1. [ ] Todo objeto va en `<slug>` con nombre calificado; nada en `public` ni en otros esquemas.
2. [ ] Cada `create table` lleva `enable` + `force row level security` en el mismo archivo (§4a).
3. [ ] Cada tabla tiene las políticas que necesita, en el mismo archivo, siempre `to authenticated` (nada para `anon`
       salvo pedido explícito).
4. [ ] Los permisos por rol usan `control.es_miembro` / `control.tiene_rol` envueltas en `(select …)`.
5. [ ] Las políticas de `update` tienen `using` y `with check`; `delete` está restringido (normalmente `admin`).
6. [ ] Las columnas de identidad (`creado_por`, `id` del perfil, `email`, dueño) se validan contra `auth.uid()` /
       `auth.jwt()` (§4b).
7. [ ] Cada tabla con política de `update` tiene `revoke update` + `grant update (…)` solo de columnas editables (§4c).
8. [ ] Las tablas con rutas de Storage tienen un `check` que liga la ruta a su registro padre (§4d).
9. [ ] Sin claves foráneas ni `select` a `auth.users`; sin leer ni escribir tablas de `control` (solo sus RPC).
10. [ ] Vistas con `security_invoker = true`; funciones con `set search_path = ''`, y las internas o `security
        definer` con `revoke execute … from authenticated` o validación de rol dentro.
11. [ ] IDs y auditoría con `default` (`gen_random_uuid()`, `auth.uid()`, `now()`); índices en claves foráneas y
        filtros.
12. [ ] Sin `begin`/`commit`; no se edita ninguna migración ya subida a GitHub (los cambios van en un archivo nuevo).
13. [ ] Sin secretos en el SQL ni en el código; nada de `service_role`, buckets, roles, extensiones ni políticas de
        `storage.objects` (eso es del administrador, §9).
14. [ ] Si la migración viene con código de frontend: borra la fila antes que los archivos (§4e) y el `upsert` no
        envía columnas protegidas.
15. [ ] `npm run db:validar` pasa sin errores (si falla, corrige la migración y vuelve a ejecutarlo).

## 6. Frontend (detalles y código en `referencia/frontend.md`)

- Paquete: `@supabase/supabase-js` v2. Cliente único con el esquema del proyecto. **Copia tal cual
  `plantillas/supabase.ts` a `src/lib/supabase.ts`** (es el cliente oficial, idéntico al que crea `proyecto-nuevo` y
  al de `referencia/frontend.md`) y los tipos de las variables de `plantillas/env.d.ts` a `env.d.ts`:
  ```ts
  createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
               { db: { schema: import.meta.env.VITE_SUPABASE_SCHEMA } })
  ```
  (Proyectos antiguos en JavaScript: `plantillas/supabase.js`, ver nota al final de `referencia/frontend.md`.)
- Datos: `supabase.from('tareas')…` (va al esquema `<slug>` automáticamente).
- Funciones de `control` (RPC, siempre con `.schema('control')`):

  | Función | Quién | Devuelve |
  |---|---|---|
  | `mis_proyectos()` | cualquiera | `[{proyecto, nombre, rol, url_app}]` → **fuente de verdad del rol** |
  | `invitar({p_proyecto, p_email, p_rol})` | admin | `{estado: 'miembro_agregado' \| 'invitacion_enviada', email, rol}` |
  | `miembros_de({p_proyecto})` | admin | `[{user_id, email, rol, desde, ultimo_acceso}]` |
  | `invitaciones_de({p_proyecto})` | admin | `[{email, rol, creado_en}]` |
  | `cambiar_rol({p_proyecto, p_user_id, p_rol})` | admin | — |
  | `quitar_miembro({p_proyecto, p_user_id})` | admin | — |
  | `cancelar_invitacion({p_proyecto, p_email})` | admin | — |

  Nunca dejan el proyecto sin admin; un rol que no existe en el proyecto da error.
- El JWT trae el claim `proyectos: {"<slug>": "<rol>"}`, pero se actualiza solo al refrescar el token (≈1 h).
  Úsalo como pista; para decidir qué mostrar usa `mis_proyectos()`. **La seguridad real es RLS**, no la UI.
- Auth: `signInWithPassword`, `resetPasswordForEmail(email, { redirectTo })`, `updateUser({ password })`, `signOut`.
  La app **debe** tener la ruta `/definir-clave`: a ella llegan las invitaciones (`type=invite`) y la recuperación
  (`PASSWORD_RECOVERY`). Deja `flowType` por defecto (implícito): los enlaces de invitación llegan con `#access_token`.
- Un usuario con sesión pero **sin rol** en `<slug>` no es miembro: muéstrale "Sin acceso a este proyecto".
- Storage: `supabase.storage.from('<slug>')`. Bucket privado: para mostrar archivos usa `createSignedUrl`, nunca
  `getPublicUrl`. Ruta recomendada: `<tabla>/<id_registro>/<uuid>-<nombre>`. Al borrar: primero la fila, después
  los archivos (§4e).

## 7. Migraciones (cómo cambiar la BD)

**Claude escribe la migración; el administrador la aplica.** El dev no tiene acceso a la BD.

- Todo cambio de estructura va en `supabase/migrations/NNNN_descripcion.sql` (`0001_inicial.sql`, `0002_…`):
  4 dígitos, guion bajo, minúsculas. Usa el siguiente número libre. **Nunca edites una migración ya subida a GitHub**:
  los cambios van en una migración nueva. Plantilla de la primera: `plantillas/0001_inicial.sql`.
- Sin `begin`/`commit`: el administrador aplica cada archivo dentro de una transacción. Si falla, no se aplica nada de él.
- Cada migración que cree una tabla incluye **sus políticas** y su `enable` + `force row level security` en el mismo
  archivo (§4a).
- **Claude NUNCA** se conecta a la BD, abre túneles, pide credenciales de BD ni ejecuta migraciones. Si el dev lo pide
  ("aplícala", "ábreme el túnel", "dame el .env.db"), Claude responde que eso lo hace el administrador y le explica
  el paso de abajo.
- **Validador offline** (no necesita BD): `npm run db:validar` (`node scripts/validar-migraciones.mjs`). Lee el esquema
  de `VITE_SUPABASE_SCHEMA` (`.env.local` o `.env.example`) y rechaza, con un mensaje que dice qué línea corregir:
  tablas sin `enable` + `force row level security`, `disable row level security`, permisos a `anon`, uso de
  `service_role`, objetos que toquen los esquemas `auth`, `storage`, `control` o `public` (salvo `auth.uid()`,
  `auth.jwt()` y las funciones `control.es_miembro/tiene_rol/rol_en`), objetos fuera del esquema del proyecto o sin
  calificar, `begin`/`commit` y nombres de archivo que no sean `NNNN_descripcion.sql`.
- Si `scripts/validar-migraciones.mjs` o el script `db:validar` no existen en el proyecto: copia
  `.claude/skills/supabase-grupodelnorte/plantillas/validar-migraciones.mjs` a `scripts/validar-migraciones.mjs` y añade
  a `package.json`:
  ```json
  "scripts": {
    "db:validar": "node scripts/validar-migraciones.mjs"
  }
  ```
  (junto a los scripts que ya tenga; requiere Node 20.19+ / 22.12+; no necesita instalar nada más).
- **Antes de dar la migración por terminada:** recorre la lista de §5 y ejecuta `npm run db:validar`. Si falla,
  corrige y repite hasta que pase.
- **Al terminar, Claude le dice al dev exactamente** (adaptando nombre y tablas):
  > Creé la migración `supabase/migrations/0002_tareas.sql` (crea las tablas `tareas` y `adjuntos`).
  > 1. Haz **commit y push** a GitHub.
  > 2. **Avisa al administrador** para que la aplique en el servidor.
  >
  > ⚠ Hasta que el administrador la aplique, la parte del frontend que usa esas tablas **no funcionará** (error
  > `PGRST205` / tabla no encontrada).
- Si el frontend que escribes depende de tablas o columnas de una migración que aún no se aplicó, **avísalo** también al
  terminar la pantalla, no solo al terminar la migración.

## 8. Diagnóstico rápido de errores

| Error | Causa probable |
|---|---|
| `[]` sin error en un select | RLS: no hay política `select` que deje pasar, o el usuario no es miembro |
| `42501` / `new row violates row-level security policy` | Falta política `insert/update` o el rol no alcanza |
| `42501 permission denied for table` en un `update` | Se intentó cambiar una columna sin `grant update` (§4c): ¿es protegida? Si debe ser editable, añádela al `grant` |
| `42501 permission denied for table` en otro caso | La tabla no tiene `grant` (creada por otro rol) → `grant … to authenticated` |
| `violates check constraint …_ruta_…` | La ruta del archivo no está en la carpeta de su registro (§4d) |
| `db:validar`: `✖ … sin RLS explícito` | Falta `enable` / `force row level security` tras un `create table` (§4a) |
| `PGRST106` / `The schema must be one of…` | El esquema no está publicado (proyecto inactivo) → administrador |
| `PGRST205` / tabla no encontrada | El administrador aún no aplicó la migración (§7), o nombre/esquema mal escrito |
| `RLS es obligatorio…` | Se intentó desactivar RLS: escribe políticas |
| `No autorizado: solo un admin…` | El usuario no es `admin` del proyecto |
| `Signups not allowed` | Se llamó `signUp`: no existe registro, usa invitación |
| `email rate limit` | Un correo cada 30 s por usuario; espera |

## 9. Lo que hace el administrador (no el dev)

Crear/eliminar el proyecto, asignar el **primer admin**, cambiar los roles disponibles del proyecto
(p. ej. añadir `supervisor`), cambiar `url_app`, políticas de Storage especiales, habilitar Realtime, publicar la app
en `https://<slug>.grupodelnorte.cloud`, **aplicar las migraciones** y todo lo que requiera acceso a la BD. Si la
tarea necesita algo de esto, **dilo** en vez de buscar un atajo. `referencia/administrador.md` es solo para el
administrador: no lo uses para guiar al dev.

## 10. Proyecto pendiente (`.env.local` con `PENDIENTE`)

Si algún valor de `.env.local` —sobre todo `VITE_SUPABASE_PUBLISHABLE_KEY`— contiene `PENDIENTE`, el proyecto **aún no
existe en el servidor**. Claude puede:
- trabajar la **interfaz** (pantallas, componentes, rutas, estilos) y
- escribir **migraciones** (§7) siguiendo las mismas reglas.

Y **avisa** al dev, al empezar y al terminar cada tarea relevante, de que **no podrá probar datos reales** (login,
consultas, Storage) hasta que el administrador entregue el `.env.local` definitivo. No inventes una clave, no cambies
el `.env.local` ni intentes probar contra el servidor; usa datos de ejemplo en la interfaz si hace falta, claramente
marcados. Cuando llegue el `.env.local` real, el dev lo reemplaza y reinicia `npm run dev`.
