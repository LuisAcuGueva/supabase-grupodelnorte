# Skill `supabase-grupodelnorte` — instalación en un proyecto

Skill para Claude Code (VS Code / terminal) con las reglas del Supabase compartido.

**Versión actual: 2.0.0 (2026-11-30)**. Ver [CHANGELOG.md](CHANGELOG.md).

## Flujo de trabajo

1. El dev crea el proyecto con el comando `proyecto-nuevo` (Vue 3 + TypeScript + Router + Pinia + ESLint + Prettier,
   cliente en `src/lib/supabase.ts`, carpeta en kebab-case, esquema/bucket con el mismo nombre en snake_case).
2. El dev **no tiene acceso a la BD**: solo `.env.local` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`,
   `VITE_SUPABASE_SCHEMA`, `VITE_SUPABASE_BUCKET`). Si la clave contiene `PENDIENTE`, el proyecto aún no existe en el
   servidor.
3. Claude escribe las migraciones en el PC del dev (`supabase/migrations/NNNN_descripcion.sql`) y ejecuta
   `npm run db:validar`; el dev hace commit y push a GitHub; el **administrador** las aplica desde el VPS
   (`referencia/administrador.md`).

## Contenido
```
supabase-grupodelnorte/
├── SKILL.md                         reglas (Claude la carga sola al trabajar con Supabase)
├── LEEME.md                         este archivo: instalación y registro de cambios
├── referencia/sql.md                patrones SQL: tablas, políticas, perfiles, vistas, funciones, adjuntos
├── referencia/frontend.md           Vue 3 + TypeScript: cliente, sesión/rol, router, login/invitación, miembros, Storage
├── referencia/ejemplo-migracion.md  migración completa y comentada (perfiles + tareas + adjuntos)
├── referencia/administrador.md      SOLO ADMINISTRADOR: aplicar migraciones, consultas de comprobación
├── administrador/                   SOLO ADMINISTRADOR: migrar.mjs y env.db.example (el dev no los usa)
└── plantillas/
    ├── supabase.ts                  cliente oficial (src/lib/supabase.ts; el mismo que crea proyecto-nuevo)
    ├── env.d.ts                     tipos de las 4 variables VITE_SUPABASE_* (raíz del proyecto)
    ├── supabase.js                  versión JavaScript (solo proyectos antiguos)
    ├── validar-migraciones.mjs      validador offline de migraciones (copiar a scripts/)
    ├── 0001_inicial.sql             primera migración de ejemplo (perfiles + trigger)
    ├── env.local.example            variables VITE_*
    └── CLAUDE.md.fragmento          pegar en el CLAUDE.md del proyecto
```

## Pasos en el proyecto (en tu PC)
1. Crear el proyecto con `proyecto-nuevo` (ya trae `.env.local`, `@supabase/supabase-js` y `src/lib/supabase.ts`).
2. Copiar la carpeta de la skill a `<proyecto>/.claude/skills/supabase-grupodelnorte/` (o instalarla en
   `%USERPROFILE%\.claude\skills\`).
3. Pegar `plantillas/CLAUDE.md.fragmento` en `<proyecto>/CLAUDE.md` (crear el archivo si no existe).
4. Copiar `plantillas/validar-migraciones.mjs` → `<proyecto>/scripts/validar-migraciones.mjs` y añadir a `package.json`:
   ```json
   "scripts": {
     "db:validar": "node scripts/validar-migraciones.mjs"
   }
   ```
5. Copiar `plantillas/env.d.ts` → `<proyecto>/env.d.ts` si el proyecto no lo tiene (o añadir ahí la interfaz).
6. `.env.local` debe estar en `.gitignore`.

Requisitos: Node 20.19+ / 22.12+. No hay que instalar nada más para validar.

### Actualizar un proyecto que ya usa la skill
1. Reemplazar la carpeta `.claude/skills/supabase-grupodelnorte/` por la nueva versión.
2. Copiar `plantillas/validar-migraciones.mjs` → `scripts/validar-migraciones.mjs` y poner en `package.json`
   `"db:validar": "node scripts/validar-migraciones.mjs"`. Borrar `scripts/migrar.mjs`, `.env.db` y los scripts
   `db:migrar` / `db:estado`: el dev ya no los usa.
3. Las migraciones **ya subidas no se tocan**. Para tablas existentes que no cumplan las reglas, crear una migración
   nueva (ver `CHANGELOG.md` → 1.1.0 → "Cómo adaptar tablas existentes").

## Registro de cambios

Ver [CHANGELOG.md](CHANGELOG.md).
