# Sorted

Group gifts, sorted in five minutes: wish lists, real products that arrive on time, a vote and a shared pot.

Other plan types (trip, night out, food order, poll) exist in the code and database but are hidden in the UI for now.

## How it fits together
- **Web app** (this folder): plain HTML/CSS/JS, no build tools. Hosted on Vercel.
- **Database + auth**: Supabase. Friends join from a link with just their name (anonymous sign-in).
- **Live search**: Supabase Edge Function `generate` calls the Claude API with web search, then checks every product link.

## Two environments
| | Supabase project | Web address |
|---|---|---|
| **Sandbox** | `sorted-sandbox` (qgtykoqjumpvxulnjevm) | any Vercel *preview* link (e.g. the `sandbox` branch) |
| **Production** | `sorted` (zkljnjagiwxzszjerpgw) | the Vercel *production* link (`main` branch) |

`build.sh` runs on every Vercel deploy and writes `config.js`, pointing the app at the right database.
Banner "SANDBOX · test data only" = you're on the sandbox.

## Workflow
1. Change things on the `sandbox` branch → Vercel gives a preview link → test with fake data.
2. Happy? Merge `sandbox` into `main` → production updates for everyone.
3. Database changes: add a file in `supabase/migrations/`, apply it to the sandbox first, then to production.

## Privacy rules (enforced in the database, not just the UI)
- Budgets and answers: only the author can read them. The server reads them only to ask Claude.
- Gift plans: the person receiving the gift can't see or join them, even with the link.
- Taste profiles: visible only to people you share a plan with.

## Secrets
The Claude API key lives only in Supabase → Edge Functions → Secrets (`SORTED_API_KEY`), in both projects. Never in this repo.
