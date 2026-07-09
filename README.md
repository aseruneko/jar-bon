# Jar Bon

Deno Fresh client for a casual relay-novel service backed by Supabase.

## Setup

1. Enable Anonymous Sign-Ins in Supabase Auth.
2. Run SQL files in `supabase/changes/` in numeric order in the Supabase SQL
   editor. `supabase/schema.sql` is kept as a historical full reference.
3. Copy `.env.example` to `.env` and set:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
4. Start the Fresh app:

```sh
deno task dev
```

The login page is available at `/` and `/login`. The `dev`, `start`, and
`manifest` tasks load `.env` automatically.

Authenticated users can create a waiting room from `/`. Share the generated
`/rooms/:id` URL to invite friends. The room lobby shows current members via
Supabase Realtime, and only the owner can start the game.

Owners can set the page count while waiting. After start, the room progresses
through title submission, page writing, and completion using Supabase RPCs and
Realtime updates.

## Auth model

Visitors register only a display name. The app creates a Supabase anonymous user
with `signInAnonymously()` and stores the display name in `public.profiles`. The
browser session is persistent, but it is not recoverable after clearing browser
data or moving to another device.
