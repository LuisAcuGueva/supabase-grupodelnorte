# Registro de cambios — skill supabase-grupodelnorte

## 2.0.0 — 2026-11-30

Flujo definitivo con los devs: el dev **no tiene acceso a la base de datos**; el administrador aplica las migraciones.

- **SKILL.md**
  - Migraciones sin BD (§7): Claude escribe `NNNN_descripcion.sql`, nunca edita una ya subida, **nunca** se conecta a
    la BD, abre túneles, pide `.env.db` ni ejecuta migraciones. Antes de darla por terminada recorre §5 y ejecuta
    `npm run db:validar`; al terminar indica al dev: qué migración creó, commit + push y avisar al administrador, y que
    el frontend que dependa de tablas nuevas no funcionará hasta entonces.
  - Nueva §10 **Proyecto pendiente** (`.env.local` con `PENDIENTE`): se puede trabajar la interfaz y las migraciones,
    pero no probar datos reales hasta recibir el `.env.local` definitivo.
  - Eliminadas las instrucciones al dev sobre túnel SSH, puerto 54322, `.env.db`, `db:migrar` y `db:estado`.
  - Vue 3 + TypeScript como stack (cliente `src/lib/supabase.ts`).
- **plantillas/validar-migraciones.mjs** (nuevo, `npm run db:validar`): validador offline. Rechaza tablas sin `enable` +
  `force row level security`, `disable row level security`, permisos a `anon`/`public`, `service_role`, objetos en los
  esquemas `auth`/`storage`/`control`/`public`, objetos fuera del esquema del proyecto (lo lee de `.env.local` o
  `.env.example`), `begin`/`commit` y nombres de archivo incorrectos. Revisa también los cuerpos de funciones.
- **plantillas/supabase.ts** y **plantillas/env.d.ts** (nuevos): cliente y tipos de las 4 variables. `supabase.js`
  queda solo para proyectos antiguos.
- **referencia/frontend.md**: TypeScript como principal (`useSesion.ts`, `router/index.ts`, tipos de `meta`); la versión
  JS queda como nota.
- **referencia/administrador.md** (nuevo) y **administrador/**: `migrar.mjs` y `env.db.example` pasan aquí, junto con
  las consultas de comprobación de BD. `migrar.mjs` usa el validador de la skill (`validar-migraciones.mjs`) en lugar de
  su propia copia.
- **plantillas/CLAUDE.md.fragmento**, **env.local.example**, **referencia/sql.md**, **referencia/ejemplo-migracion.md**:
  sin referencias al túnel ni a `dev_<slug>` para el dev.

**Cambios de comportamiento a tener en cuenta**
- `scripts/migrar.mjs` ya no se copia al proyecto del dev; el administrador usa `administrador/migrar.mjs`.
- `npm run db:validar` ahora además rechaza `anon`, `service_role`, esquemas ajenos y objetos fuera del esquema del
  proyecto, y necesita `VITE_SUPABASE_SCHEMA` en `.env.local` o `.env.example`.

## 1.1.0 — 2026-11-28

Endurecimiento de seguridad. Nuevas reglas obligatorias en `SKILL.md` §4 y lista de verificación en §5.

- **SKILL.md**
  - Nueva sección **§4 Reglas de seguridad obligatorias**:
    a) `enable` + `force row level security` explícitos en toda tabla nueva.
    b) Datos de identidad (`email`, `creado_por`, `id` de perfil…) validados contra `auth.uid()` / `auth.jwt()`.
    c) Columnas protegidas: `revoke update` + `grant update` solo de las columnas editables.
    d) Tablas con rutas de Storage: `check` que liga la ruta a su registro padre.
    e) Frontend: al borrar, primero la fila y después los archivos.
  - Nueva sección **§5 Lista de verificación antes de proponer una migración** (15 puntos). Claude la recorre y
    confirma en su respuesta que se cumple.
  - Secciones renumeradas: Frontend §6, Migraciones §7, Diagnóstico §8, Administrador §9.
  - Migraciones: documentada la validación previa de `migrar.mjs` y `db:validar`.
  - Diagnóstico: nuevos errores (`permission denied` por columna, `select` vacío por `force`, `check` de ruta,
    rechazo de `migrar.mjs`).
- **plantillas/migrar.mjs**: antes de aplicar valida todas las pendientes y **rechaza** las que crean una tabla sin
  `enable` + `force row level security` en el mismo archivo, o que contienen `begin`/`commit`. Si una falla, no aplica
  ninguna. `--estado` marca las rechazadas; nuevo `--validar` (sin conexión a la BD). `pg` se carga solo al conectar.
- **plantillas/supabase.js** (nuevo): cliente oficial, idéntico al de `referencia/frontend.md`.
- **plantillas/0001_inicial.sql**: perfiles con `enable` + `force`, correo validado contra el JWT y `grant update`
  solo de `email` y `nombre`.
- **referencia/ejemplo-migracion.md** (nuevo): migración completa y comentada de perfiles, tareas y adjuntos (app de
  pruebas `pry_pruebas`), con consultas de verificación.
- **referencia/sql.md**: todos los patrones actualizados a las reglas a–d; el orden de borrado de archivos pasa a
  "primero la fila" (antes decía lo contrario); cómo cargar datos en tablas con `force`; consultas de verificación
  de `relforcerowsecurity` y de privilegios por columna.
- **referencia/frontend.md**: el `upsert` de perfiles ya no envía `id` (es columna protegida); Storage con el orden
  de subida/borrado de la regla e; referencia a `plantillas/supabase.js`.

**Cambios de comportamiento a tener en cuenta**
- Con `force row level security`, por el túnel como `dev_<slug>` un `select` de datos devuelve 0 filas. Es lo
  esperado: los datos se revisan desde la app. Las semillas de datos van entre `no force` / `force` en la misma
  migración (`referencia/sql.md`).
- Un `update` o `upsert` que envíe una columna protegida falla con `42501 permission denied`.

**Cómo adaptar tablas existentes** (en una migración nueva, nunca editando una aplicada):
```sql
alter table <slug>.x enable row level security;
alter table <slug>.x force row level security;
revoke update on <slug>.x from authenticated;
grant update (col_editable_1, col_editable_2) on <slug>.x to authenticated;
-- y, si guarda rutas de Storage (comprobar antes que las filas existentes cumplen el check):
alter table <slug>.x add constraint x_ruta_de_su_registro check (ruta like 'x/' || padre_id::text || '/%');
```

## 1.0.0

Versión inicial: modelo del Supabase compartido, prohibiciones, reglas de SQL y frontend, migraciones con
`migrar.mjs`, diagnóstico de errores.
