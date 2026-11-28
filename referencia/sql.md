# Referencia SQL — patrones para el esquema del proyecto

Sustituye `<slug>` por el valor literal de `VITE_SUPABASE_SCHEMA` (ej. `tareas`). Todo va en archivos de
`supabase/migrations/`, sin `begin`/`commit`.

Todos los patrones cumplen las **Reglas de seguridad obligatorias** de `SKILL.md` §4 (a–e). Ejemplo completo y
comentado de una migración real: `referencia/ejemplo-migracion.md`.

## Qué pasa automáticamente al crear objetos en `<slug>`

- **Tablas**: RLS se activa solo (trigger del servidor). `authenticated` y `service_role` reciben
  `select, insert, update, delete` por defecto; `anon` **no**. Sin políticas → nadie ve ni escribe nada.
  Aun así, cada migración declara `enable` + `force row level security` (§4a) y limita el `update` por columnas
  (§4c): el `grant update` automático es sobre **todas** las columnas.
- **Secuencias**: `usage, select` para `authenticated`.
- **Funciones**: `execute` para `authenticated` (se pueden llamar por RPC), no para `anon`.
- La API (PostgREST) recarga su caché sola tras cada cambio.

## Patrón 1 — tabla compartida por todo el proyecto (por rol)

```sql
create table <slug>.tareas (
  id          uuid primary key default gen_random_uuid(),
  titulo      text not null check (length(trim(titulo)) between 1 and 200),
  descripcion text,
  estado      text not null default 'pendiente' check (estado in ('pendiente', 'en_curso', 'hecha')),
  vence_el    date,
  asignado_a  uuid references <slug>.perfiles (id) on delete set null,
  creado_por  uuid not null default auth.uid(),
  creado_en   timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
alter table <slug>.tareas enable row level security;      -- §4a
alter table <slug>.tareas force row level security;
create index on <slug>.tareas (estado);
create index on <slug>.tareas (asignado_a);

-- leer: cualquier miembro · crear/editar: admin y editor · borrar: admin
create policy tareas_leer on <slug>.tareas for select to authenticated
  using ((select control.es_miembro('<slug>')));
create policy tareas_crear on <slug>.tareas for insert to authenticated
  with check ((select control.tiene_rol('<slug>', 'admin', 'editor')) and creado_por = (select auth.uid()));
create policy tareas_editar on <slug>.tareas for update to authenticated
  using ((select control.tiene_rol('<slug>', 'admin', 'editor')))
  with check ((select control.tiene_rol('<slug>', 'admin', 'editor')));
create policy tareas_borrar on <slug>.tareas for delete to authenticated
  using ((select control.tiene_rol('<slug>', 'admin')));

-- §4c: nadie cambia id, creado_por ni creado_en (actualizado_en lo pone el trigger del Patrón 4)
revoke update on <slug>.tareas from authenticated;
grant update (titulo, descripcion, estado, vence_el, asignado_a) on <slug>.tareas to authenticated;
```

## Patrón 2 — filas propias (cada uno ve lo suyo; el admin ve todo)

```sql
create table <slug>.notas (
  id         uuid primary key default gen_random_uuid(),
  texto      text not null,
  creado_por uuid not null default auth.uid(),
  creado_en  timestamptz not null default now()
);
alter table <slug>.notas enable row level security;
alter table <slug>.notas force row level security;
create index on <slug>.notas (creado_por);

create policy notas_leer on <slug>.notas for select to authenticated
  using ( (select control.es_miembro('<slug>'))
          and (creado_por = (select auth.uid()) or (select control.tiene_rol('<slug>', 'admin'))) );
create policy notas_crear on <slug>.notas for insert to authenticated
  with check ((select control.es_miembro('<slug>')) and creado_por = (select auth.uid()));
create policy notas_editar on <slug>.notas for update to authenticated
  using (creado_por = (select auth.uid()) and (select control.es_miembro('<slug>')))
  with check (creado_por = (select auth.uid()));
create policy notas_borrar on <slug>.notas for delete to authenticated
  using (creado_por = (select auth.uid()) or (select control.tiene_rol('<slug>', 'admin')));

-- §4c: el autor puede cambiar el texto, nunca "regalar" la nota a otro (creado_por)
revoke update on <slug>.notas from authenticated;
grant update (texto) on <slug>.notas to authenticated;
```

Siempre combina "es dueño" con `es_miembro`: así, al quitar a alguien del proyecto pierde también sus filas propias.

## Patrón 3 — perfiles (nombres visibles para los demás miembros)

`auth.users` no es accesible. Cada usuario escribe su propio perfil al entrar (la app hace `upsert`).

```sql
create table <slug>.perfiles (
  id      uuid primary key default auth.uid(),
  email   text not null,
  nombre  text,
  actualizado_en timestamptz not null default now()
);
alter table <slug>.perfiles enable row level security;
alter table <slug>.perfiles force row level security;

-- §4b: el id y el correo deben ser los de la sesión
create policy perfiles_leer on <slug>.perfiles for select to authenticated
  using ((select control.es_miembro('<slug>')));
create policy perfiles_crear on <slug>.perfiles for insert to authenticated
  with check (id = (select auth.uid())
              and email = (select auth.jwt() ->> 'email')
              and (select control.es_miembro('<slug>')));
create policy perfiles_editar on <slug>.perfiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()) and email = (select auth.jwt() ->> 'email'));

-- §4c
revoke update on <slug>.perfiles from authenticated;
grant update (email, nombre) on <slug>.perfiles to authenticated;
```

Desde el frontend, el `upsert` envía **solo** `{ email }` (sin `id`): la BD pone `id = auth.uid()` por `default` y,
como `id` no tiene `grant update`, mandarlo haría fallar el `on conflict do update`. Ver `referencia/frontend.md`.
Crea `perfiles` **antes** que las tablas que la referencian.

## Patrón 4 — `actualizado_en` automático

```sql
create function <slug>.tocar_actualizado_en() returns trigger
language plpgsql set search_path = '' as $$
begin new.actualizado_en := now(); return new; end $$;
revoke execute on function <slug>.tocar_actualizado_en() from authenticated;

create trigger tareas_actualizado_en before update on <slug>.tareas
  for each row execute function <slug>.tocar_actualizado_en();
```

El trigger cambia `actualizado_en` aunque esa columna no tenga `grant update`: los permisos por columna se
comprueban sobre las columnas del `set` de la sentencia, no sobre lo que modifica un trigger.

## Patrón 5 — vista (siempre `security_invoker`)

```sql
create view <slug>.tareas_resumen with (security_invoker = true) as
  select estado, count(*) as total from <slug>.tareas group by estado;
```

Sin `security_invoker = true` la vista se ejecuta como `dev_<slug>` (dueño) y **expone todo**. Con `force row level
security` (§4a) el dueño tampoco vería nada, pero la regla sigue siendo `security_invoker`: no dependas de una sola
barrera.

## Patrón 6 — función RPC con lógica

```sql
create function <slug>.completar_tarea(p_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  update <slug>.tareas set estado = 'hecha' where id = p_id;   -- RLS y grants por columna se aplican
  if not found then raise exception 'Tarea no encontrada o sin permiso' using errcode = '42501'; end if;
end $$;
```

Prefiere `security invoker` (respeta RLS). Si necesitas `security definer`, valida dentro con
`control.tiene_rol(...)` y fija `set search_path = ''`. Funciones internas (helpers, triggers que no deben
llamarse por API): `revoke execute on function <slug>.x(...) from authenticated;`.

Desde Vue: `supabase.rpc('completar_tarea', { p_id: id })`.

## Patrón 7 — archivos de Storage referenciados en una tabla

```sql
create table <slug>.adjuntos (
  id         uuid primary key default gen_random_uuid(),
  tarea_id   uuid not null references <slug>.tareas (id) on delete cascade,
  ruta       text not null unique,          -- ruta dentro del bucket <slug>: tareas/<tarea_id>/<uuid>-<nombre>
  nombre     text not null,
  tamano     bigint,
  tipo_mime  text,
  creado_por uuid not null default auth.uid(),
  creado_en  timestamptz not null default now(),
  -- §4d: la fila solo puede apuntar a archivos de la carpeta de su tarea
  constraint adjuntos_ruta_de_su_tarea check (ruta like 'tareas/' || tarea_id::text || '/%')
);
alter table <slug>.adjuntos enable row level security;
alter table <slug>.adjuntos force row level security;
create index on <slug>.adjuntos (tarea_id);

-- Mismas reglas que el bucket: leer miembros, escribir admin y editor.
-- Sin política de update: un adjunto no se edita (se borra y se sube otro), así que no hace falta grant por columnas.
create policy adjuntos_leer on <slug>.adjuntos for select to authenticated
  using ((select control.es_miembro('<slug>')));
create policy adjuntos_crear on <slug>.adjuntos for insert to authenticated
  with check ((select control.tiene_rol('<slug>', 'admin', 'editor')) and creado_por = (select auth.uid()));
create policy adjuntos_borrar on <slug>.adjuntos for delete to authenticated
  using ((select control.tiene_rol('<slug>', 'admin', 'editor')));
```

- En el `check`, `||` tiene más prioridad que `like`: se lee `ruta like ('tareas/' || tarea_id::text || '/%')`.
  Un uuid solo tiene hex y guiones, así que no mete comodines (`%`, `_`) en el patrón.
- Borrar la fila **no** borra el archivo. La app borra **primero la fila y después el archivo**
  (`remove([ruta])`), §4e. Si falla Storage queda un archivo huérfano, nunca una fila sin su archivo.
- Los permisos del bucket son fijos por rol (leer: miembros; escribir: admin/editor). Si el proyecto necesita otra
  regla para archivos, pídela al administrador.

## Cambios en tablas existentes

```sql
alter table <slug>.tareas add column prioridad smallint not null default 2 check (prioridad between 1 and 3);
grant update (prioridad) on <slug>.tareas to authenticated;   -- §4c: solo si debe ser editable
drop policy tareas_editar on <slug>.tareas;              -- para cambiar una política: drop + create
create policy tareas_editar on <slug>.tareas for update to authenticated using (...) with check (...);
```

### Datos en una tabla con `force row level security`

Como `dev_<slug>` no pasa ninguna política, una semilla o corrección de datos se hace así, en un único archivo (va
en una transacción, la tabla nunca queda sin `force` para nadie más):

```sql
alter table <slug>.estados no force row level security;
insert into <slug>.estados (codigo, nombre) values ('pendiente', 'Pendiente'), ('hecha', 'Hecha');
alter table <slug>.estados force row level security;
```

Si la tabla se crea en el mismo archivo, basta con insertar **antes** de la línea `force`.

## Si una tabla quedó sin permisos (creada por otro rol)

```sql
grant select, insert, delete on <slug>.tabla to authenticated;
grant update (col_editable_1, col_editable_2) on <slug>.tabla to authenticated;   -- §4c
```

## Acceso sin login (`anon`) — solo si el proyecto lo pide explícitamente

```sql
grant select on <slug>.catalogo_publico to anon;
create policy catalogo_publico_leer on <slug>.catalogo_publico for select to anon using (publicado);
```

## Comprobar el estado desde el túnel (como `dev_<slug>`)

```sql
-- RLS activado y forzado en cada tabla (las dos columnas deben ser true; _migraciones es del script)
select c.relname, c.relrowsecurity, c.relforcerowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = '<slug>' and c.relkind in ('r', 'p') order by 1;

-- Políticas
select tablename, policyname, cmd, roles from pg_policies where schemaname = '<slug>' order by 1, 2;

-- Qué columnas puede actualizar authenticated (§4c) y si le queda update sobre la tabla entera (debe ser false)
select table_name, column_name from information_schema.column_privileges
where table_schema = '<slug>' and grantee = 'authenticated' and privilege_type = 'UPDATE' order by 1, 2;
select c.relname, has_table_privilege('authenticated', c.oid, 'UPDATE') as update_tabla_entera
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = '<slug>' and c.relkind = 'r' order by 1;

-- Migraciones aplicadas
select * from <slug>._migraciones order by nombre;
```

Con `force row level security`, un `select` de **datos** desde el túnel devuelve 0 filas (esperado, §4a).
