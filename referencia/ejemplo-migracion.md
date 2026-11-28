# Ejemplo completo — migración de perfiles, tareas y adjuntos

Migración real de la app de tareas de prueba (`pry_pruebas`, archivo `supabase/migrations/0001_tareas.sql`),
escrita con `<slug>` para copiarla en cualquier proyecto. Cumple las **Reglas de seguridad obligatorias** de
`SKILL.md` §4; cada bloque indica qué regla aplica:

| Regla | Qué exige | Dónde se ve aquí |
|---|---|---|
| **a** | `enable` + `force row level security` en toda tabla | las tres tablas |
| **b** | identidad validada contra `auth.uid()` / `auth.jwt()` | `perfiles` (id, email), `tareas` y `adjuntos` (`creado_por`) |
| **c** | `revoke update` + `grant update` solo de columnas editables | `perfiles`, `tareas` |
| **d** | `check` que liga la ruta de Storage a su registro padre | `adjuntos.ruta` |
| **e** | frontend: borrar la fila y después los archivos | sección "Frontend" al final |

Permisos resultantes (roles por defecto del proyecto):

| Rol | Perfiles | Tareas | Adjuntos |
|---|---|---|---|
| `lector` | ver; editar el suyo | ver | ver / descargar |
| `editor` | ver; editar el suyo | + crear y editar `titulo`, `completada`, `asignada_a` | + subir y quitar |
| `admin` | ver; editar el suyo | + borrar | + subir y quitar |

## La migración

```sql
-- App de tareas: perfiles, tareas y adjuntos.
-- Sin begin/commit: migrar.mjs la ejecuta en una transacción (si algo falla no se aplica nada).

-- ═══ Perfiles ═══════════════════════════════════════════════════════════════════════════
-- auth.users no es accesible: cada usuario guarda aquí su correo/nombre para que los demás
-- miembros lo vean (p. ej. en "asignada a"). Se crea ANTES que las tablas que la referencian.
create table <slug>.perfiles (
  id      uuid primary key default auth.uid(),   -- = id del usuario; lo pone la BD
  email   text not null,
  nombre  text,
  actualizado_en timestamptz not null default now()
);

-- Regla a: RLS explícito. `force` hace que ni el dueño (dev_<slug>) se salte las políticas.
alter table <slug>.perfiles enable row level security;
alter table <slug>.perfiles force row level security;

-- Leer: cualquier miembro. (select …) hace que la función se evalúe una vez por consulta.
create policy perfiles_leer on <slug>.perfiles for select to authenticated
  using ((select control.es_miembro('<slug>')));

-- Regla b: solo puedes crear TU perfil (id = tu uid) y con TU correo (el del token, no uno escrito a mano).
create policy perfiles_crear on <slug>.perfiles for insert to authenticated
  with check (id = (select auth.uid())
              and email = (select auth.jwt() ->> 'email')
              and (select control.es_miembro('<slug>')));

-- Regla b: solo editas tu fila, y el correo tiene que seguir siendo el tuyo.
create policy perfiles_editar on <slug>.perfiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()) and email = (select auth.jwt() ->> 'email'));

-- Regla c: editables solo email y nombre. `id` nunca cambia; `actualizado_en` lo pone el trigger
-- (los triggers no necesitan grant de columna).
revoke update on <slug>.perfiles from authenticated;
grant update (email, nombre) on <slug>.perfiles to authenticated;

-- Trigger genérico de actualizado_en. Es interno: se quita el permiso de llamarlo por RPC.
create function <slug>.tocar_actualizado_en() returns trigger
language plpgsql set search_path = '' as $$
begin new.actualizado_en := now(); return new; end $$;
revoke execute on function <slug>.tocar_actualizado_en() from authenticated;

create trigger perfiles_actualizado_en before update on <slug>.perfiles
  for each row execute function <slug>.tocar_actualizado_en();

-- ═══ Tareas ═════════════════════════════════════════════════════════════════════════════
create table <slug>.tareas (
  id          uuid primary key default gen_random_uuid(),
  titulo      text not null check (length(trim(titulo)) between 1 and 200),
  completada  boolean not null default false,
  -- FK a perfiles, NUNCA a auth.users (no hay permiso). Si se borra el perfil, la tarea queda sin asignar.
  asignada_a  uuid references <slug>.perfiles (id) on delete set null,
  creado_por  uuid not null default auth.uid(),    -- auditoría: lo pone la BD
  creado_en   timestamptz not null default now()
);

-- Regla a
alter table <slug>.tareas enable row level security;
alter table <slug>.tareas force row level security;

-- Índices en la FK y en el orden del listado
create index on <slug>.tareas (asignada_a);
create index on <slug>.tareas (creado_en desc);

create policy tareas_leer on <slug>.tareas for select to authenticated
  using ((select control.es_miembro('<slug>')));

-- Crear: admin y editor. Regla b: creado_por tiene que ser quien inserta.
create policy tareas_crear on <slug>.tareas for insert to authenticated
  with check ((select control.tiene_rol('<slug>', 'admin', 'editor'))
              and creado_por = (select auth.uid()));

-- Editar: admin y editor, con using (qué filas) Y with check (cómo pueden quedar).
create policy tareas_editar on <slug>.tareas for update to authenticated
  using ((select control.tiene_rol('<slug>', 'admin', 'editor')))
  with check ((select control.tiene_rol('<slug>', 'admin', 'editor')));

-- Borrar: solo admin.
create policy tareas_borrar on <slug>.tareas for delete to authenticated
  using ((select control.tiene_rol('<slug>', 'admin')));

-- Regla c: la política deja editar la FILA; esto limita las COLUMNAS.
-- Sin estas dos líneas, un editor podría cambiar creado_por o creado_en de cualquier tarea.
revoke update on <slug>.tareas from authenticated;
grant update (titulo, completada, asignada_a) on <slug>.tareas to authenticated;

-- ═══ Adjuntos ═══════════════════════════════════════════════════════════════════════════
-- Archivos en el bucket privado <slug>, ruta: tareas/<tarea_id>/<uuid>-<nombre>
create table <slug>.adjuntos (
  id         uuid primary key default gen_random_uuid(),
  tarea_id   uuid not null references <slug>.tareas (id) on delete cascade,
  ruta       text not null unique,
  nombre     text not null,                       -- nombre original, para mostrar
  tamano     bigint,
  tipo_mime  text,
  creado_por uuid not null default auth.uid(),
  creado_en  timestamptz not null default now(),
  -- Regla d: la fila solo puede apuntar a archivos de la carpeta de SU tarea.
  -- (|| tiene más prioridad que like; un uuid no contiene los comodines % ni _)
  constraint adjuntos_ruta_de_su_tarea check (ruta like 'tareas/' || tarea_id::text || '/%')
);

-- Regla a
alter table <slug>.adjuntos enable row level security;
alter table <slug>.adjuntos force row level security;
create index on <slug>.adjuntos (tarea_id);

-- Mismas reglas que el bucket (fijas por rol): leer miembros; escribir admin y editor.
create policy adjuntos_leer on <slug>.adjuntos for select to authenticated
  using ((select control.es_miembro('<slug>')));
create policy adjuntos_crear on <slug>.adjuntos for insert to authenticated
  with check ((select control.tiene_rol('<slug>', 'admin', 'editor'))
              and creado_por = (select auth.uid()));    -- regla b
create policy adjuntos_borrar on <slug>.adjuntos for delete to authenticated
  using ((select control.tiene_rol('<slug>', 'admin', 'editor')));
-- Sin política de update: un adjunto no se edita (se quita y se sube otro). Sin política no hay
-- update posible, así que la regla c no hace falta aquí.
```

## Frontend (regla e y columnas protegidas)

```js
// Perfil al iniciar sesión: solo `email`. `id` lo pone la BD y no tiene grant update (regla c).
await supabase.from('perfiles').upsert({ email: sesion.user.email }, { onConflict: 'id' })

// Marcar completada: solo columnas con grant (regla c). .select() para detectar "0 filas" (RLS no da error).
const { data, error } = await supabase
  .from('tareas').update({ completada: true }).eq('id', id).select('id, completada')

// Borrar tarea (regla e): 1) guardar rutas  2) borrar la fila  3) borrar los archivos.
async function borrarTarea(tarea) {
  const rutas = tarea.adjuntos.map((a) => a.ruta)          // antes: la cascada borra las filas de adjuntos
  const { data, error } = await supabase.from('tareas').delete().eq('id', tarea.id).select('id')
  if (error || !data.length) throw error ?? new Error('No tienes permiso para borrar esta tarea.')
  if (rutas.length) {
    const { error: eArch } = await supabase.storage.from(BUCKET).remove(rutas)
    if (eArch) avisar('Tarea borrada, pero no se pudieron borrar sus archivos')   // queda un huérfano, no se revierte
  }
}

// Subir adjunto: al revés. 1) archivo  2) fila; si la fila falla, borrar el archivo.
const ruta = `tareas/${tarea.id}/${crypto.randomUUID()}-${nombreSeguro(archivo.name)}`   // regla d
```

Código completo: `src/views/TareasView.vue` y `src/composables/useSesion.js` del proyecto `pry_pruebas`, y
`referencia/frontend.md`.

## Comprobar después de aplicar

```sql
-- Regla a: las tres tablas con true / true
select c.relname, c.relrowsecurity, c.relforcerowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = '<slug>' and c.relname in ('perfiles', 'tareas', 'adjuntos') order by 1;

-- Regla c: authenticated sin update sobre la tabla entera, y solo las columnas editables
select c.relname, has_table_privilege('authenticated', c.oid, 'UPDATE') as update_tabla_entera,
       array(select a.attname from pg_attribute a
             where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
               and has_column_privilege('authenticated', c.oid, a.attnum, 'UPDATE')
             order by a.attnum) as columnas_editables
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = '<slug>' and c.relname in ('perfiles', 'tareas', 'adjuntos') order by 1;
-- Esperado: perfiles {email,nombre} · tareas {titulo,completada,asignada_a} · adjuntos: todas
-- (adjuntos conserva el grant por defecto, pero sin política de update RLS no deja actualizar nada)
```

## Lista de verificación (SKILL.md §5) aplicada a este ejemplo

1. ✔ Todo en `<slug>`, nombres calificados.
2. ✔ `enable` + `force` en perfiles, tareas y adjuntos.
3. ✔ Políticas en el mismo archivo, todas `to authenticated`; nada para `anon`.
4. ✔ Roles con `(select control.es_miembro(...))` / `(select control.tiene_rol(...))`.
5. ✔ `update` con `using` + `with check`; `delete` de tareas solo admin.
6. ✔ `id`/`email` de perfiles contra `auth.uid()`/`auth.jwt()`; `creado_por = auth.uid()` en los insert.
7. ✔ `revoke update` + `grant update (…)` en perfiles y tareas (adjuntos no tiene política de update).
8. ✔ `check` de ruta en adjuntos.
9. ✔ FK a `perfiles`, no a `auth.users`; `control` solo por funciones.
10. ✔ Sin vistas; el trigger tiene `search_path = ''` y `revoke execute`.
11. ✔ Defaults de auditoría e índices en FK y orden.
12. ✔ Sin `begin`/`commit`.
13. ✔ Sin secretos ni objetos del administrador.
14. ✔ Frontend: fila antes que archivos; `upsert` sin `id`.
15. ✔ `node scripts/migrar.mjs --validar` pasa.
