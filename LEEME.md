# Skill `supabase-grupodelnorte` — instalación en un proyecto

Skill para Claude Code (VS Code / terminal) con las reglas del Supabase compartido.

**Versión actual: 1.1.0 (2026-11-28)**. Ver [Registro de cambios](#registro-de-cambios).

## Contenido
```
supabase-grupodelnorte/
├── SKILL.md                         reglas (Claude la carga sola al trabajar con Supabase)
├── LEEME.md                         este archivo: instalación y registro de cambios
├── referencia/sql.md                patrones SQL: tablas, políticas, perfiles, vistas, funciones, adjuntos
├── referencia/frontend.md           Vue: cliente, sesión/rol, router, login/invitación, miembros, Storage
├── referencia/ejemplo-migracion.md  migración completa y comentada (perfiles + tareas + adjuntos)
└── plantillas/
    ├── supabase.js                  cliente oficial (copiar a src/lib/supabase.js)
    ├── migrar.mjs                   valida y aplica supabase/migrations/*.sql (copiar a scripts/)
    ├── 0001_inicial.sql             primera migración de ejemplo (perfiles + trigger)
    ├── env.local.example            variables VITE_*
    ├── env.db.example               credenciales del dev para migraciones
    └── CLAUDE.md.fragmento          pegar en el CLAUDE.md del proyecto
```

## Pasos en el proyecto (en tu PC)
1. Copiar la carpeta a `<proyecto>/.claude/skills/supabase-grupodelnorte/`.
2. Pegar `plantillas/CLAUDE.md.fragmento` en `<proyecto>/CLAUDE.md` (crear el archivo si no existe).
3. Con el archivo `proyectos/<slug>.env` que entrega el administrador:
   - las líneas `VITE_*` → `<proyecto>/.env.local`
   - las líneas `DB_*`   → `<proyecto>/.env.db`
4. En `.gitignore`: `.env.local`, `.env.db`.
5. `npm install @supabase/supabase-js` y `npm install -D pg`
6. Copiar `plantillas/supabase.js` → `<proyecto>/src/lib/supabase.js` (tal cual, sin cambios).
7. Copiar `plantillas/migrar.mjs` → `<proyecto>/scripts/migrar.mjs` y añadir a `package.json`:
   ```json
   "db:migrar": "node --env-file=.env.db scripts/migrar.mjs",
   "db:estado": "node --env-file=.env.db scripts/migrar.mjs --estado",
   "db:validar": "node scripts/migrar.mjs --validar"
   ```
8. Para migrar, abrir el túnel en otra terminal y dejarlo abierto:
   `ssh -N -L 54322:127.0.0.1:54322 <usuario>@179.236.84.237`

Requisitos: Node 20.19+ / 22.12+ (`--env-file`), cliente OpenSSH (incluido en Windows 10/11, macOS y Linux).

### Actualizar un proyecto que ya usa la skill
1. Reemplazar la carpeta `.claude/skills/supabase-grupodelnorte/` por la nueva versión.
2. Volver a copiar `plantillas/migrar.mjs` → `scripts/migrar.mjs` y añadir el script `db:validar` (paso 7).
3. Las migraciones **ya aplicadas no se tocan**. Para tablas existentes que no cumplan las reglas nuevas, crear una
   migración nueva con lo que falte (ver "Registro de cambios" → 1.1.0 → "Cómo adaptar tablas existentes").

## Registro de cambios

### 1.1.0 — 2026-11-28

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

### 1.0.0

Versión inicial: modelo del Supabase compartido, prohibiciones, reglas de SQL y frontend, migraciones con
`migrar.mjs`, diagnóstico de errores.
