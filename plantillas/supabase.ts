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
