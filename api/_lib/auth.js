import { getServerSupabase } from './supabase.js';

/**
 * Verify the auth token from the request.
 * Returns the user if valid, or sends an error response and returns null.
 *
 * - 401: no/invalid token (client-side problem, e.g. session expired).
 * - 500 "Server auth not configured": the deployment is missing
 *   SUPABASE_SERVICE_ROLE_KEY / SUPABASE_URL, so no token can be
 *   verified at all. This is a server setup problem, not a login
 *   problem — do not send the user back to log in again.
 */
export async function verifyAuth(req, res) {
  if (req.user) {
    return req.user;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid authorization header' });
    return null;
  }

  const token = authHeader.slice(7);

  let supabase;
  try {
    supabase = getServerSupabase();
  } catch (error) {
    console.error('[auth] Server Supabase not configured:', error?.message || error);
    res.status(500).json({ error: 'Server auth not configured' });
    return null;
  }

  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return null;
  }

  req.user = user;
  return user;
}
