// Connect private file storage to the signed-in Firebase user's identity.
import { createClient } from '@supabase/supabase-js'
import { auth } from './firebase'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey)
export const supabaseAttachmentBucket = 'attachments'

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      accessToken: async () => {
        const currentUser = auth?.currentUser
        return currentUser ? currentUser.getIdToken() : null
      },
    })
  : null
