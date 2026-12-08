-- Add weight to user profiles
--
-- NOTE: no DDL column is added here, by design. The profiles table stores
-- all profile fields inside the JSONB `data` column (see supabase/schema.sql);
-- height, for example, lives at data -> 'body' -> 'height', not in its own
-- column. Weight follows the same shape so the frontend, save/load logic
-- (src/lib/db.js) and the AI prompt builder (buildProfileSection) all treat
-- it exactly like height:
--
--   data -> 'body' -> 'weight' = { "value": <number>, "unit": "kg" }
--
-- The field is optional: `value` is null until the user fills it in on the
-- My Profile page, and buildProfileSection omits the line when unset.
-- Existing rows need no backfill. A dedicated weight_kg column would be
-- dead schema — nothing reads or writes it — so it is intentionally not
-- created.
--
-- This statement only records the field path on the table for discoverability.

COMMENT ON TABLE public.profiles IS
  'Per-user profile; fields live in the JSONB data column. Body measurements: data->''body''->''height'' {value, unit cm}, data->''body''->''weight'' {value, unit kg, optional}, data->''body''->''sizePreference''.';
