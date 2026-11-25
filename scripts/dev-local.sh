#!/bin/sh
# Runs `vercel dev` with the Supabase vars from .env.local exported into the
# shell — vercel dev doesn't pass .env.local through to the api/ function.
cd "$(dirname "$0")/.." || exit 1
set -a
. ./.env.local
set +a
exec npx vercel dev "$@"
