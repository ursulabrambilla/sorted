// Sorted — "generate" Edge Function
// Reads a plan's PRIVATE answers + taste profiles (service role), asks Claude with live web search,
// verifies every product link server-side, and stores the proposals as a new generation.
// Only the plan's organizer can call it. Budgets never leave the server except inside the Claude request.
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
const SEARCH_TOOLS = ["web_search_20260209", "web_search_20250305"];
const LABEL: Record<string, string> = { trip: "Trip", gift: "Gift", night: "Night out", order: "Food order", other: "Group decision" };
const HANDLE: Record<string, string> = { trip: "handle the bookings", gift: "buy it", night: "book the table", order: "call and place the order", other: "take care of it" };
const PREF_LABEL: Record<string, string> = {
  style: "Style and colours", brands: "Brands and shops she loves", sizes: "Sizes", wish: "Wishlist",
  has: "Already has, don't buy", food: "Food she loves", noeat: "Can't or won't eat", travel: "How she likes to travel",
};

// deno-lint-ignore no-explicit-any
type Any = any;

function todayZurich(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date());
}
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
}
function firstName(p: Any, fallback: string): string {
  return String(p?.display_name || fallback).trim().split(/\s+/)[0];
}
function profileText(p: Any): string {
  if (!p) return "no profile";
  const parts: string[] = [];
  if (p.interests?.length) parts.push("into: " + p.interests.join(", "));
  for (const [k, l] of Object.entries(PREF_LABEL)) if (p.prefs?.[k]) parts.push(`${l}: ${p.prefs[k]}`);
  if (p.shops?.length) parts.push("shops at: " + p.shops.join(", "));
  if (Array.isArray(p.prefs?.followed) && p.prefs.followed.length) parts.push("brands she follows on Instagram/TikTok (strong signal of taste): " + p.prefs.followed.slice(0, 60).join(", "));
  const xm = p.prefs?.xmas;
  if (xm && Array.isArray(xm.items) && xm.items.length) parts.push(`her Christmas ${xm.year} wish list (her own words, top priority for Christmas gifts): ${xm.items.slice(0, 3).join("; ")}`);
  return parts.join("; ") || "empty profile";
}
function extractJSON(text: string): Any {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const candidates = [...fenced.reverse(), text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)];
  for (const c of candidates) { try { return JSON.parse(c.trim()); } catch { /* next */ } }
  throw new Error("Claude did not return valid JSON");
}

async function askClaude(apiKey: string, prompt: string, withSearch: boolean): Promise<string> {
  const versions = withSearch ? SEARCH_TOOLS : [null];
  let lastErr = "";
  for (const version of versions) {
    const tools = version
      ? [{ type: version, name: "web_search", max_uses: 8,
           user_location: { type: "approximate", city: "Lugano", country: "CH", timezone: "Europe/Zurich" } }]
      : undefined;
    let messages: Any[] = [{ role: "user", content: prompt }];
    let failedOnTool = false;
    for (let round = 0; round < 4; round++) {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL, max_tokens: 8000, messages, ...(tools ? { tools } : {}) }),
      });
      if (!r.ok) {
        lastErr = `Anthropic API ${r.status}: ${(await r.text()).slice(0, 300)}`;
        if (r.status === 400 && version && /tool|web_search/i.test(lastErr)) { failedOnTool = true; break; }
        throw new Error(lastErr);
      }
      const data = await r.json();
      if (data.stop_reason === "pause_turn") { messages = [...messages, { role: "assistant", content: data.content }]; continue; }
      return (data.content ?? []).filter((b: Any) => b.type === "text").map((b: Any) => b.text).join("\n");
    }
    if (!failedOnTool) throw new Error("The search took too long, try again.");
  }
  throw new Error(lastErr || "Claude request failed");
}

// Look for schema.org Product data (price, availability) in the page.
function findProduct(node: Any, out: Any) {
  if (!node || typeof node !== "object" || out.found) return;
  if (Array.isArray(node)) { node.forEach((n) => findProduct(n, out)); return; }
  const t = node["@type"];
  const isProduct = t === "Product" || (Array.isArray(t) && t.includes("Product"));
  if (isProduct) {
    const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
    out.found = true;
    out.name = node.name ?? null;
    out.price = offers?.price ?? offers?.lowPrice ?? null;
    out.currency = offers?.priceCurrency ?? null;
    out.availability = offers?.availability ?? null;
    const img = Array.isArray(node.image) ? node.image[0] : node.image;
    out.image = typeof img === "string" ? img : img?.url ?? img?.contentUrl ?? null;
    return;
  }
  for (const v of Object.values(node)) findProduct(v, out);
}

async function verifyLink(u: string): Promise<Any> {
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== "https:") return { status: "dead", reason: "not https" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    const r = await fetch(u, {
      redirect: "follow", signal: ctrl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; SortedLinkCheck/0.1)", "Accept-Language": "en,it;q=0.8,de;q=0.6" },
    });
    clearTimeout(timer);
    if (r.status === 404 || r.status === 410) return { status: "dead", http: r.status };
    if (!r.ok) return { status: "unverified", http: r.status }; // many shops block bots (403/503): keep, flag it
    const html = (await r.text()).slice(0, 2_000_000);
    const out: Any = { found: false };
    for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try { findProduct(JSON.parse(m[1].trim()), out); } catch { /* ignore bad blocks */ }
      if (out.found) break;
    }
    // Photo: product image from the shop's data, else the page's share image.
    let image = out.image ?? null;
    if (!image) {
      const m = html.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i)
        || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
      image = m ? m[1].replace(/&amp;/g, "&") : null;
    }
    try { image = image ? new URL(image, r.url).href : null; } catch { image = null; }
    if (image && !image.startsWith("https://")) image = null;
    if (out.found && out.availability && /OutOfStock|SoldOut|Discontinued/i.test(String(out.availability))) {
      return { status: "dead", reason: "out of stock" };
    }
    return {
      status: "ok", final_url: r.url, image,
      price: out.price != null ? Number(out.price) : null, currency: out.currency ?? null,
      availability: out.availability ? String(out.availability).split("/").pop() : null,
    };
  } catch {
    return { status: "unverified", http: 0 };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const apiKey = ["ANTHROPIC_API_KEY", "SORTED_API_KEY", "sorted_api_key", "URSULA_API_KEY", "ursula_api_key"].map((k) => Deno.env.get(k)).find(Boolean);
  if (!apiKey) return json({ error: "missing_api_key", message: "Add ANTHROPIC_API_KEY in Edge Functions > Secrets." }, 500);
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const asUser = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await asUser.auth.getUser();
  if (!user) return json({ error: "not_signed_in" }, 401);

  let body: Any;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const planId = String(body?.plan_id ?? "");
  const db = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const { data: plan } = await db.from("plans").select("*").eq("id", planId).maybeSingle();
  if (!plan) return json({ error: "plan_not_found" }, 404);
  if (plan.organizer_id !== user.id) return json({ error: "organizer_only" }, 403);
  if (plan.kind === "poll") return json({ error: "polls_have_no_proposals" }, 400);

  const { data: answers } = await db.from("answers").select("*").eq("plan_id", planId);
  const minAnswers = plan.kind === "gift" ? 0 : 2;
  if ((answers?.length ?? 0) < minAnswers) return json({ error: "not_enough_answers", needed: minAnswers }, 400);

  const ids = [...new Set([...answers!.map((a: Any) => a.user_id), ...(plan.recipient_id ? [plan.recipient_id] : [])])];
  const { data: profs } = await db.from("profiles").select("*").in("id", ids);
  const P = new Map((profs ?? []).map((p: Any) => [p.id, p]));

  const today = todayZurich();
  const isGift = plan.kind === "gift", isOrder = plan.kind === "order";
  const rows = answers!.map((a: Any, i: number) => {
    const p = P.get(a.user_id);
    return `- ${firstName(p, "Person " + (i + 1))}: max ${a.budget != null ? "€" + a.budget : "not given"}; timing: ${a.timing || "-"}; wants: ${a.wants || "-"}; doesn't want / can't eat: ${a.avoid || "-"}; volunteers to ${HANDLE[plan.kind]}: ${a.can_handle ? "yes" : "no"}${a.transcript ? `; said out loud: "${a.transcript.slice(0, 600)}"` : ""}${isGift ? "" : "; taste profile: " + profileText(p)}`;
  }).join("\n");

  const giftShops = [...new Set(answers!.flatMap((a: Any) => P.get(a.user_id)?.shops ?? []))].slice(0, 8);
  const recipient = plan.recipient_id ? P.get(plan.recipient_id) : null;
  const days = plan.event_date ? daysBetween(today, plan.event_date) : null;

  let prompt = `You help a group of friends decide together. They live around Lugano (Switzerland) / northern Italy unless the details say otherwise.
Type: ${LABEL[plan.kind]}. Plan: "${plan.title}". Details: ${plan.details || "-"}. Today is ${today}.
Private answers (budgets in euros):
${rows || "- Nobody has answered yet: work from her taste profile and the plan details."}

Rules:
- NEVER reveal an individual's budget and never say who has the lowest one.
- Respect everyone's "doesn't want / can't eat".
- "who": pick ONE person who volunteered (first name), keeping it fair. If nobody volunteered: "Nobody volunteered, ask the group".
- English, friendly and practical. Amounts in euros (convert CHF roughly if needed).
`;

  if (isOrder) {
    prompt += `
Build ONE group food order. Size it realistically (about one pizza per person unless someone wants half; share where it cuts waste and cost). Cover every request, nobody gets something they can't eat, each share within that person's max.
Reply ONLY with JSON:
{"summary":"1 sentence","items":[{"qty":"2","item":"Margherita","for":"Anna, Sara (half each)"}],"total":42,"each":10.5,"who":"name","notes":["allergies or requests to mention when ordering, max 3"]}`;
  } else if (isGift) {
    prompt += `
The gift is for: ${recipient ? firstName(recipient, plan.recipient_name ?? "her") : plan.recipient_name ?? "not specified"}.
Her taste profile: ${recipient ? profileText(recipient) : "none, rely on the givers' ideas"}.
It must be in her hands by ${plan.event_date ?? "the occasion"}${days != null ? ` (${days} days from today)` : ""}.
Shops the givers use most: ${giftShops.join(", ") || "no preference"}.
${answers!.length ? "The total budget is the lowest individual max × number of givers (everyone chips in equally)." : "Nobody has said their budget yet: give a spread of prices (roughly €30 to €150 in total) so the group can pick, best fit first."}

Use web_search to find REAL products that are on sale right now:
- Start from her wishlist, the brands she follows and her interests; never what she already has; match her style and sizes.
- Prefer the givers' shops, then shops that deliver to Switzerland/Italy.
- Every product must arrive with at least 2 days of margin before the date. ${days != null && days < 5 ? "Fewer than 5 days left: only fast delivery (1-2 days), click & collect in Lugano/Milan area, or instant gifts (experience, voucher, booking)." : ""}
- "url" MUST be a product page you actually saw in the search results. Never build or guess a URL.
Give 5 candidates, best first (the server checks each link and keeps the best 3).
Reply ONLY with JSON:
{"summary":"1-2 sentences on why these fit her","limit":"e.g. €40 each, €160 total, or 'No budgets yet' if none were given","who":"name","options":[{"title":"","description":"2 sentences","price":120,"cost":"€120 total, €30 each","why":"1 sentence","tradeoff":"","url":"https://…","shop":"Galaxus","order_by":"${today}","delivery":"e.g. 1-2 working days to Switzerland"}],"open":["anything to double-check, max 3"]}`;
  } else {
    prompt += `
The shared limit is the lowest budget given; every option must fit under it. Find timing that works for everyone; if none exists, say so and give the best compromise. In the trade-off you can name who gives up a wish, never money.
Use web_search to ground the options in real places (venue, accommodation, route) and give a real https link for each when you found one ("url" only if you actually saw it).
Reply ONLY with JSON:
{"summary":"1-2 sentences on what the group has in common","limit":"e.g. €350 each","when":"shared window or compromise","who":"name","options":[{"title":"","description":"2-3 sentences","price":300,"cost":"~€300 each","why":"1 sentence","tradeoff":"1 sentence or empty","url":"https://… or empty","shop":"site name or empty"}],"open":["still to decide, max 3"]}
Exactly 3 options.`;
  }

  let result: Any;
  try {
    result = extractJSON(await askClaude(apiKey, prompt, !isOrder));
  } catch (e) {
    return json({ error: "claude_failed", message: String((e as Error).message) }, 502);
  }

  const S = (x: Any) => (x == null ? "" : String(x));
  const N = (x: Any) => { const n = parseFloat(x); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null; };
  let payload: Any;

  if (isOrder) {
    payload = {
      kind: "order", summary: S(result.summary), who: S(result.who), total: N(result.total), each: N(result.each),
      items: (result.items ?? []).slice(0, 30).map((it: Any) => ({ qty: S(it.qty), item: S(it.item), for: S(it.for) })),
      notes: (result.notes ?? []).slice(0, 3).map(S),
    };
  } else {
    let options = (result.options ?? []).slice(0, isGift ? 5 : 3).map((o: Any) => ({
      title: S(o.title), description: S(o.description), price: N(o.price), cost: S(o.cost), why: S(o.why),
      tradeoff: S(o.tradeoff), url: /^https:\/\//.test(S(o.url)) ? S(o.url) : "", shop: S(o.shop),
      order_by: S(o.order_by), delivery: S(o.delivery),
    }));
    const checks = await Promise.all(options.map((o: Any) => (o.url ? verifyLink(o.url) : Promise.resolve({ status: "none" }))));
    const givers = Math.max(1, answers!.length);
    const each = (n: number, cur: string) => (answers!.length ? `, ${cur} ${(n / givers).toFixed(2)} each` : "");
    options = options.map((o: Any, i: number) => {
      const c: Any = checks[i];
      const out: Any = { ...o, check: c, url: c.final_url || o.url, price_source: "estimate", currency: "EUR" };
      // Prefer the real price read from the shop page over Claude's estimate.
      if (c.status === "ok" && Number.isFinite(c.price) && c.price > 0) {
        const cur = String(c.currency || "EUR").toUpperCase();
        out.price = Math.round(c.price * 100) / 100;
        out.currency = cur;
        out.price_source = "shop page";
        out.cost = isGift
          ? `${cur} ${out.price.toFixed(2)} total${each(out.price, cur)} (price checked on the shop page)`
          : `${cur} ${out.price.toFixed(2)} (price checked on the page)`;
      }
      return out;
    });
    if (isGift) {
      const rank: Record<string, number> = { ok: 0, unverified: 1 };
      options = options
        .filter((o: Any) => o.check.status === "ok" || o.check.status === "unverified")
        .sort((a: Any, b: Any) => rank[a.check.status] - rank[b.check.status] || (b.check.image ? 1 : 0) - (a.check.image ? 1 : 0))
        .slice(0, 3);
      if (!options.length) return json({ error: "no_live_products", message: "None of the products found are still available. Try again." }, 502);
    } else {
      options = options.map((o: Any) => (o.check.status === "dead" ? { ...o, url: "" } : o));
    }
    payload = {
      kind: isGift ? "gift" : "options", summary: S(result.summary), limit: S(result.limit), when: S(result.when),
      who: S(result.who), options, open: (result.open ?? []).slice(0, 3).map(S), searched_at: new Date().toISOString(),
    };
  }

  const nextGen = (plan.generation ?? 0) + 1;
  const { error: insErr } = await db.from("proposals").insert({ plan_id: planId, generation: nextGen, payload });
  if (insErr) return json({ error: "conflict", message: "Proposals were just regenerated by someone else. Reload." }, 409);
  await db.from("plans").update({ generation: nextGen }).eq("id", planId).eq("generation", plan.generation);

  return json({ generation: nextGen, payload });
});
