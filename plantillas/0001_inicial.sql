-- Ejemplo de primera migración. Sustituir <slug> por el slug literal del proyecto.
-- Sin begin/commit: el administrador la aplica dentro de una transacción.
-- Sigue las "Reglas de seguridad obligatorias" de SKILL.md (ejemplo completo: referencia/ejemplo-migracion.md).

-- Perfiles: nombre/correo visibles para los miembros (auth.users no es accesible)
create table <slug>.perfiles (
  id      uuid primary key default auth.uid(),
  email   text not null,
  nombre  text,
  actualizado_en timestamptz not null default now()
);
-- Regla 1: RLS explícito (enable + force), aunque el servidor lo active solo
alter table <slug>.perfiles enable row level security;
alter table <slug>.perfiles force row level security;

-- Regla 2: el correo se valida contra el JWT de la sesión, no se confía en el cliente
create policy perfiles_leer on <slug>.perfiles for select to authenticated
  using ((select control.es_miembro('<slug>')));
create policy perfiles_crear on <slug>.perfiles for insert to authenticated
  with check (id = (select auth.uid())
              and email = (select auth.jwt() ->> 'email')
              and (select control.es_miembro('<slug>')));
create policy perfiles_editar on <slug>.perfiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()) and email = (select auth.jwt() ->> 'email'));

-- Regla 3: solo email y nombre son editables (id fijo; actualizado_en lo pone el trigger)
revoke update on <slug>.perfiles from authenticated;
grant update (email, nombre) on <slug>.perfiles to authenticated;

-- Trigger genérico de actualizado_en (interno, no llamable por RPC)
create function <slug>.tocar_actualizado_en() returns trigger
language plpgsql set search_path = '' as $$
begin new.actualizado_en := now(); return new; end $$;
revoke execute on function <slug>.tocar_actualizado_en() from authenticated;

create trigger perfiles_actualizado_en before update on <slug>.perfiles
  for each row execute function <slug>.tocar_actualizado_en();
