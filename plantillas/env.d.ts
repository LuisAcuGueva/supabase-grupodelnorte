/// <reference types="vite/client" />

// Variables de .env.local (se leen con import.meta.env). Copiar a la raíz del proyecto, junto a vite.config.ts
// (si create-vue ya creó un env.d.ts, añade ahí la interfaz ImportMetaEnv).
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_PUBLISHABLE_KEY: string   // `sb_publishable_…`; si contiene PENDIENTE, el proyecto aún no existe
  readonly VITE_SUPABASE_SCHEMA: string            // slug del proyecto en snake_case (= esquema)
  readonly VITE_SUPABASE_BUCKET: string            // mismo slug (= bucket de Storage)
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
