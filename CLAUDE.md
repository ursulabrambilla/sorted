# Sorted: notes for Claude

Group gifts for friend groups (other plan types exist in code but are hidden in the UI: focus is gifts). Owner: Ursula. UI in English; talk to Ursula in Italian.

## Environments
- `sandbox` branch -> Vercel preview -> Supabase `sorted-sandbox` (qgtykoqjumpvxulnjevm). Test here first.
- `main` branch -> Vercel production -> Supabase `sorted` (zkljnjagiwxzszjerpgw). Real friends use this.
- `build.sh` writes `config.js` per environment on Vercel. Never hand-edit production keys elsewhere.

## Rules
- Every change goes to `sandbox` first; merge to `main` only after Ursula has tried it.
- Database changes: new file in `supabase/migrations/`, apply to sandbox, then production. Keep both schemas identical.
- Edge Function `generate`: deploy the same code to sandbox first, then production.
- API key lives only in Supabase secrets (sandbox: `ursula_api_key`, production: `SORTED_API_KEY`). Never commit it.
- Privacy is enforced by RLS: budgets/answers readable only by their author; gift recipient can't see or join her gift plan. Re-test these after any policy change.
- No build tools: plain HTML/CSS/JS ES modules, supabase-js from jsDelivr pinned.
