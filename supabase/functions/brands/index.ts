// Sorted — "brands" Edge Function
// Input: the account names a user follows (parsed on her phone from her own Instagram/TikTok data download).
// Output: only the ones that are brands, shops or designers, so she can confirm them in her taste profile.
// Nothing is stored here: the app saves only the brands she keeps.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const MODEL = Deno.env.get("SORTED_MODEL") ?? "claude-sonnet-5-5";
const MAX_HANDLES = 2000;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const apiKey = ["ANTHROPIC_API_KEY", "SORTED_API_KEY", "sorted_api_key", "URSULA_API_KEY", "ursula_api_key"].map((k) => Deno.env.get(k)).find(Boolean);
  if (!apiKey) return json({ error: "missing_api_key" }, 500);

  const asUser = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await asUser.auth.getUser();
  if (!user) return json({ error: "not_signed_in" }, 401);

  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const handles = [...new Set((Array.isArray(body?.handles) ? body.handles : [])
    .map((h: unknown) => String(h ?? "").trim().replace(/^@/, "").toLowerCase())
    .filter((h: string) => /^[a-z0-9._]{1,40}$/.test(h)))].slice(0, MAX_HANDLES);
  if (!handles.length) return json({ error: "no_handles" }, 400);
  const source = body?.source === "tiktok" ? "TikTok" : "Instagram";

  const prompt = `Below are ${handles.length} ${source} accounts a person follows.
Pick out ONLY the accounts that are brands a gift could come from: fashion, jewellery, beauty and skincare, home and design, food and drink products, books and stationery, sport and outdoor gear, tech, shops and department stores, independent makers and designer labels, restaurants/bars/hotels with products or vouchers.
Exclude: private people, friends, influencers and creators, celebrities, media and news, memes, sports teams, politicians, non-profits.
Only include an account if you are reasonably confident it is a brand or shop; skip anything ambiguous.
For each, give the brand's usual display name.
Reply ONLY with JSON: {"brands":[{"handle":"aesopskincare","name":"Aesop","category":"Beauty"}]}
Categories: Fashion, Jewellery, Beauty, Home & design, Food & drink, Books, Sport & outdoor, Tech, Shops, Experiences, Other.
Accounts:
${handles.join("\n")}`;

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 6000, messages: [{ role: "user", content: prompt }] }),
  });
  if (!r.ok) return json({ error: "claude_failed", message: `Anthropic API ${r.status}` }, 502);
  const data = await r.json();
  const text = (data.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("\n");
  // deno-lint-ignore no-explicit-any
  let parsed: any = null;
  for (const c of [...[...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]).reverse(), text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)]) {
    try { parsed = JSON.parse(c.trim()); break; } catch { /* next */ }
  }
  if (!parsed) return json({ error: "claude_failed", message: "Bad reply" }, 502);

  const known = new Set(handles);
  const seen = new Set<string>();
  const brands = (parsed.brands ?? [])
    // deno-lint-ignore no-explicit-any
    .map((b: any) => ({ handle: String(b.handle ?? "").toLowerCase().replace(/^@/, ""), name: String(b.name ?? "").trim().slice(0, 40), category: String(b.category ?? "Other").slice(0, 20) }))
    // only accounts that were really in her list (no invented brands)
    .filter((b: { handle: string; name: string }) => b.name && known.has(b.handle) && !seen.has(b.name.toLowerCase()) && seen.add(b.name.toLowerCase()))
    .slice(0, 120);

  return json({ source, checked: handles.length, brands });
});
