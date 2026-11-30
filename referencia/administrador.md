# Referencia del administrador

> ⛔ **SOLO PARA EL ADMINISTRADOR.** El dev **no** tiene acceso a la base de datos: no hay túnel SSH, ni puerto 54322,
> ni `.env.db` en su PC. Si Claude está trabajando con un dev, **no sigas ni ofrezcas nada de este archivo**: si el dev
> pide conectarse a la BD o aplicar una migración, explícale que lo hace el administrador (SKILL.md §7).

## Flujo

1. El dev escribe las migraciones con Claude en su PC (`supabase/migrations/NNNN_descripcion.sql`), las valida con
   `npm run db:validar`, hace commit y push a GitHub y avisa al administrador.
2. El administrador trae los cambios al VPS (`git pull` del repo del proyecto), **lee el SQL** y lo aplica.
3. Avisa al dev de que ya está aplicada (el frontend que dependía de las tablas nuevas ya puede probarse).

## Aplicar migraciones (desde el VPS)

Requisitos en el VPS: Node 20.19+ / 22.12+, el repo del proyecto clonado, `npm install pg` y un `.env.db` en la raíz
del repo (no se sube a git; plantilla en `administrador/env.db.example`, rol `dev_<slug>` dueño del esquema).

```bash
# desde la raíz del repo del proyecto (o por túnel SSH al 127.0.0.1:54322 si se trabaja desde otra máquina)
node --env-file=.env.db <ruta-a-la-skill>/administrador/migrar.mjs --estado   # aplicadas / pendientes / rechazadas
node --env-file=.env.db <ruta-a-la-skill>/administrador/migrar.mjs            # aplica las pendientes
```

- Cada archivo se ejecuta en **una transacción** y se registra en `<slug>._migraciones`. Si falla, no se aplica nada de
  ese archivo ni de los siguientes. La API ve los cambios sola, sin reiniciar.
- Antes de aplicar valida las pendientes con **la copia de la skill** de `plantillas/validar-migraciones.mjs` (no la del
  repo del dev, que podría estar modificada) y no aplica ninguna si alguna falla. Es una red de seguridad: no sustituye
  la lectura del SQL.
- Una migración ya aplicada no se vuelve a aplicar ni se edita. Si hay un error, el dev crea una migración nueva.
- Si el dev tuvo que cambiar algo ya subido, pídele que lo haga en un archivo nuevo, no que edite el anterior.

## Consultas de comprobación

Se ejecutan como `dev_<slug>`. Con `force row level security`, un `select` de **datos** devuelve 0 filas (esperado,
SKILL.md §4a); las consultas de catálogo funcionan igual.

### Estado general del esquema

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

### Comprobar una migración recién aplicada (ejemplo: perfiles, tareas, adjuntos)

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

## Proyecto pendiente (`.env.local` con `PENDIENTE`)

`proyecto-nuevo` crea el proyecto en el PC del dev aunque el esquema, el bucket y el `.env.local` definitivo aún no
existan en el servidor. Cuando el administrador crea el proyecto, entrega el `.env.local` con la clave real
(`sb_publishable_…`); el dev lo reemplaza y reinicia `npm run dev`. Las migraciones escritas mientras tanto se
aplican después, en orden.

## Otras tareas del administrador

Crear/eliminar el proyecto, asignar el **primer admin**, cambiar los roles del proyecto (p. ej. `supervisor`), cambiar
`url_app`, políticas de Storage especiales, habilitar Realtime, publicar la app en `https://<slug>.grupodelnorte.cloud`.
