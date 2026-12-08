import { createClient } from '@supabase/supabase-js';

// Server-side Supabase client (service role, bypasses RLS).
// Used only to verify the user's Bearer token in verifyAuth().
//
// Required in production (Vercel dashboard -> Settings -> Environment
// Variables, Production):
//   SUPABASE_SERVICE_ROLE_KEY — service_role key from Supabase Dashboard
//     -> Settings -> API Keys. Never expose it to the browser.
//   SUPABASE_URL (or VITE_SUPABASE_URL as fallback) — project URL.
//
// If SUPABASE_SERVICE_ROLE_KEY is missing, verifyAuth() cannot validate
// any token and every /api/* call fails with 401 "Invalid or expired
// token" even though the user is logged in. That is the failure seen on
// 2026-12-08: login worked (client key is fine) but 今日穿搭 returned
// HTTP 401 three times. getServerSupabase() now throws a clear error
// instead of building a broken client, and verifyAuth() turns that
// into a 500 "Server auth not configured" so the cause is visible.

function getServerSupabaseConfig() {
  return {
    url: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
}

export function isServerSupabaseConfigured() {
  const { url, serviceRoleKey } = getServerSupabaseConfig();
  return Boolean(url && serviceRoleKey);
}

let serverClient = null;

export function getServerSupabase() {
  if (serverClient) return serverClient;

  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) {
    throw new Error(
      'Server Supabase is not configured: set SUPABASE_SERVICE_ROLE_KEY ' +
        'and SUPABASE_URL (or VITE_SUPABASE_URL) in the deployment environment.'
    );
  }

  serverClient = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return serverClient;
}
