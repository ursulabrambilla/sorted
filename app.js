// Sorted web app. Plain ES module, no build step. Talks to Supabase (auth, database, "generate" function).
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm";

const C = window.SORTED_CONFIG;
const sb = createClient(C.url, C.anonKey, { auth: { persistSession: true, autoRefreshToken: true } });

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https:\/\//i.test(String(u || "")) ? String(u) : "");
const app = $("#app"), top = $("#top");
let uid = null, me = null, timer = null, busy = false;

const TEST = C.env !== "production";
let started = false, lastShare = null, autoGen = null;
if (TEST) { const b = $("#envbar"); b.textContent = "SANDBOX · test data only"; b.classList.remove("hide"); }

/* ---------- sandbox only: play several people in one browser ---------- */
// Each person is a separate anonymous account; their sessions are kept in this browser so you can switch back.
const TU_KEY = "sorted-test-users";
const tuLoad = () => { try { return JSON.parse(localStorage.getItem(TU_KEY) || "{}"); } catch { return {}; } };
const tuSave = (m) => { try { localStorage.setItem(TU_KEY, JSON.stringify(m)); } catch { /* private mode */ } };
async function tuRemember() {
  if (!TEST) return;
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return;
  const m = tuLoad();
  m[session.user.id] = { name: (me && me.display_name) || (m[session.user.id] || {}).name || "Someone", at: session.access_token, rt: session.refresh_token };
  tuSave(m); renderSwitcher();
}
if (TEST) sb.auth.onAuthStateChange((ev, session) => {
  if (!session || !["TOKEN_REFRESHED", "SIGNED_IN"].includes(ev)) return;
  const m = tuLoad();
  if (m[session.user.id]) { m[session.user.id].at = session.access_token; m[session.user.id].rt = session.refresh_token; tuSave(m); }
});
function renderSwitcher() {
  if (!TEST) return;
  const m = tuLoad(), b = $("#envbar");
  const opts = Object.entries(m).map(([id, u]) => `<option value="${esc(id)}" ${id === uid ? "selected" : ""}>${esc(u.name)}</option>`).join("");
  b.innerHTML = `SANDBOX · test data · <label>Acting as <select id="tu">${uid && m[uid] ? "" : `<option value="" selected>…</option>`}${opts}<option value="__new">+ New person${lastShare ? " (joins this gift)" : ""}</option></select></label>`;
  $("#tu").onchange = (e) => switchTo(e.target.value);
}
async function switchTo(id) {
  if (!id) return;
  await tuRemember();
  clearInterval(timer);
  if (id === "__new") {
    const join = lastShare;
    const { data: circle } = await sb.rpc("my_circle"); // the new person joins the circle of whoever is acting now
    // a fresh anonymous account; the previous one stays valid so you can switch back
    const { data, error } = await sb.auth.signInAnonymously();
    if (error) return fail(error);
    uid = data.user.id; me = null;
    history.replaceState(null, "", "/");
    renderSwitcher();
    return welcome(join, circle);
  }
  const u = tuLoad()[id]; if (!u) return;
  const { data, error } = await sb.auth.setSession({ access_token: u.at, refresh_token: u.rt });
  if (error || !data.session) { const m = tuLoad(); delete m[id]; tuSave(m); renderSwitcher(); return toast("That test person expired. Create a new one."); }
  uid = data.session.user.id;
  me = (await sb.from("profiles").select("*").eq("id", uid).maybeSingle()).data;
  await tuRemember();
  toast("You are now " + ((me && me.display_name) || "someone"));
  if (!me) return welcome(null);
  start();
}

const KIND = {
  gift:  { t: "Gift", b: "The most you'll chip in (€)", d: "Anything about timing?", dp: "e.g. I can only pay after the 25th", v: "Gift ideas", vp: "e.g. something for her coffee ritual, an experience", n: "What to avoid", np: "e.g. clothes, anything big", h: "I can buy it", hw: "Buys it" },
  trip:  { t: "Trip", b: "Max budget per person (€)", d: "When you can go", dp: "e.g. 10–20 Aug, not the long weekend", v: "What you want to do", vp: "e.g. hiking, lake, somewhere quiet", n: "What you don't want", np: "e.g. layovers, hostels", h: "I can handle bookings", hw: "Books" },
  night: { t: "Night out", b: "Max spend per person (€)", d: "When you can make it", dp: "e.g. Friday or Saturday", v: "What you fancy", vp: "e.g. Japanese dinner, karaoke", n: "What you'd rather skip", np: "e.g. loud places", h: "I can book the table", hw: "Books" },
  order: { t: "Food order", b: "Max you want to spend (€)", d: "Timing", dp: "e.g. need to eat by 8pm", v: "What you'd like", vp: "e.g. half a margherita, anything spicy", n: "Can't or won't eat", np: "e.g. lactose-free, no pork", h: "I can call and order", hw: "Orders" },
  poll:  { t: "Quick poll" },
  other: { t: "Something else", b: "Max budget (€)", d: "Timing", dp: "", v: "What you prefer", vp: "", n: "What you don't want", np: "", h: "I can take care of it", hw: "Handles it" },
};
const INTERESTS = ["Travel","Hiking","Cooking","Books","Ceramics","Beauty","Fashion","Jewellery","Tech","Music","Art","Design","Wellness","Plants","Sport","Wine","Coffee","Photography","Cinema","Gaming","Pets"];
const PREFS = [["wish","Wishlist","e.g. a pour-over coffee set, a pottery class"],["has","Already have, please don't buy","e.g. candles, mugs"],["style","Style and colours","e.g. minimal, earthy tones, gold not silver"],["brands","Brands you love","e.g. Aesop, COS"],["sizes","Sizes","e.g. S, shoes 38, ring 52"],["food","Food you love","e.g. diavola, sushi"],["noeat","Can't or won't eat","e.g. lactose-free"]];
const SHOPS = [["Galaxus","galaxus.ch"],["Digitec","digitec.ch"],["Amazon","amazon.it"],["Manor","manor.ch"],["Zalando","zalando.ch"],["Etsy","etsy.com"],["Sephora","sephora.it"],["Douglas","douglas.ch"],["IKEA","ikea.com"],["Decathlon","decathlon.ch"],["Interdiscount","interdiscount.ch"],["Ex Libris","exlibris.ch"],["Feltrinelli","lafeltrinelli.it"],["Zara","zara.com"],["COS","cos.com"],["Apple","apple.com"]];

function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.remove("hide"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.add("hide"), 2600); }
function head(html) { top.innerHTML = `<div class="in">${html}</div>`; }
function fail(e, fallback = "Something went wrong. Try again.") { console.error(e); toast((e && e.message) || fallback); }
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const daysTo = (s) => { const [y, m, d] = s.split("-").map(Number); const t = new Date(); return Math.round((new Date(y, m - 1, d) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5); };
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const longDate = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long" }); };
const money = (n, cur = "€") => `${cur === "EUR" ? "€" : cur === "€" ? "€" : cur + " "}${(Math.round(n * 100) / 100).toFixed(Number.isInteger(n) ? 0 : 2)}`;

/* ---------- boot ---------- */
async function boot() {
  const q = new URLSearchParams(location.search), join = q.get("join"), circle = q.get("circle");
  const { data: { session } } = await sb.auth.getSession();
  if (session) {
    uid = session.user.id;
    me = (await sb.from("profiles").select("*").eq("id", uid).maybeSingle()).data;
  }
  if (!uid || !me) { renderSwitcher(); return welcome(join, circle); }
  await tuRemember();
  if (circle) await doCircle(circle);
  if (join) return doJoin(join);
  start();
}
function start() { if (!started) { started = true; addEventListener("hashchange", route); } route(); }
async function route() {
  clearInterval(timer);
  lastShare = null;
  scrollTo(0, 0);
  const h = location.hash;
  try {
    if (h.startsWith("#/plan/")) return await planView(h.slice(7));
    if (h === "#/profile") return profileView();
    if (h === "#/new" || h.startsWith("#/new/")) return await newPlanView(h.split("/")[2] || null);
    return await homeView();
  } catch (e) { fail(e); }
}

/* ---------- welcome ---------- */
function welcome(join, circle = null) {
  head(`<h1>Sorted</h1><p>${join ? "Your friends invited you to choose a gift together. It takes two minutes." : circle ? "Your friends invited you to their circle: you'll see each other's birthdays and gift together." : "Group gifts, sorted in five minutes: from \u201cwhat do we get her?\u201d to the gift in her hands. No group chat chaos."}</p>`);
  app.innerHTML = `<form class="box" id="wf"><h2>What's your name?</h2><p class="mut" style="margin:0">Your friends will see it. No account, no password.</p>
    <label for="wn">First name</label><input id="wn" maxlength="40" autocomplete="given-name" required autofocus>
    <div class="row"><button class="pri" type="submit">Continue</button></div><p class="err hide" id="we"></p>
    <p class="small mut" style="margin-top:14px">This phone becomes your login. If you clear your browser data, you'll start over.</p></form>`;
  $("#wf").onsubmit = async (e) => {
    e.preventDefault();
    const name = $("#wn").value.trim(); if (!name) return;
    const btn = $("#wf button"); btn.disabled = true;
    try {
      if (!uid) {
        const { data, error } = await sb.auth.signInAnonymously();
        if (error) throw error;
        uid = data.user.id;
      }
      const { data: p, error } = await sb.from("profiles").upsert({ id: uid, display_name: name }).select().single();
      if (error) throw error;
      me = p;
      await tuRemember();
      if (circle) await doCircle(circle);
      if (join) return doJoin(join);
      start();
    } catch (err) { btn.disabled = false; const el = $("#we"); el.textContent = err.message || "Couldn't continue."; el.classList.remove("hide"); }
  };
}
async function doCircle(code) {
  const { data: owner, error } = await sb.rpc("join_circle", { p_code: code });
  history.replaceState(null, "", "/" + location.hash);
  if (error || !owner) return toast("That circle link doesn't work.");
  if (owner !== me?.display_name) toast(`You're in ${owner.split(" ")[0]}'s circle`);
}
async function doJoin(code) {
  const { data: pid, error } = await sb.rpc("join_plan", { p_code: code });
  history.replaceState(null, "", "/" + (pid ? "#/plan/" + pid : ""));
  if (error) toast("This plan doesn't exist, or it's a surprise for you.");
  start();
}

/* ---------- home ---------- */
async function homeView() {
  renderSwitcher();
  head(`<h1>Sorted</h1><p>Hi ${esc(me.display_name)}. Group gifts, sorted in five minutes.</p>`);
  const { data: plans, error } = await sb.from("plans").select("id,kind,title,event_date,recipient_name,organizer_id,generation,created_at").order("created_at", { ascending: false });
  if (error) throw error;
  const hasProfile = (me.interests || []).length || Object.values(me.prefs || {}).some(Boolean);
  const [coming, { data: circle }, { data: people }] = await Promise.all([upcomingBirthdays(), sb.rpc("my_circle"), sb.rpc("circle_people")]);
  const clink = `${location.origin}/?circle=${circle}`;
  const cmsg = `Join my circle on Sorted: we'll see each other's birthdays and choose gifts together in five minutes. ${clink}`;
  const circleBox = `<div class="box" id="cbox" style="margin-top:18px"><h2>Your circle</h2><p style="margin:0">${(people || []).length ? esc((people || []).map((p) => p.display_name.split(" ")[0]).join(", ")) + "." : "Nobody yet."} Send this link to your friends' group once: everyone sees each other's birthdays, never budgets.</p>
    <div class="invite"><input id="clnk" value="${esc(clink)}" readonly aria-label="Circle link"><button type="button" class="ghost" id="ccp">Copy</button><a class="btnlink" href="https://wa.me/?text=${encodeURIComponent(cmsg)}" target="_blank" rel="noopener">WhatsApp</a></div></div>`;
  const nb = brandNudge(me), nudge = nb && !snoozed(nb.key) ? nb : null;
  // Christmas box: from 25 Nov to 25 Dec, until "Later"
  const xmasDate = nextOccurrence("12-25"), xmasKey = "xmas-" + xmasDate.getFullYear();
  const xmas = daysUntil(xmasDate) <= 30 && !snoozed(xmasKey);

  app.innerHTML = `
    <div class="row" style="margin-top:0"><a class="btnlink" href="#/new">New gift</a>${hasProfile ? `<a href="#/profile" class="mut" style="margin-left:6px">Your taste profile</a>` : ""}</div>
    ${me.birthday_md ? "" : `<form class="box" id="bdf" style="margin-top:18px"><h2>When's your birthday?</h2>${bdaySelects("hb", null)}<div class="row"><button class="pri" type="submit">Save</button></div></form>`}
    ${xmas ? `<div class="box" id="xmb" style="margin-top:18px"><h2>Christmas is coming 🎄</h2><p style="margin:0">Getting a gift together? Start now so it arrives before the 24th.</p><div class="row"><a class="btnlink" href="#/new/xmas">Start a Christmas gift</a><button type="button" class="ghost" id="xlater">Later</button></div></div>` : ""}
    ${nudge && nudge.kind === "birthday" ? `<div class="box" id="nudge" style="margin-top:18px"><h2>Your birthday is coming 🎂</h2><p style="margin:0">${nudge.last ? `Your brands were last imported on ${esc(fmtDay(nudge.last))}.` : "You haven't imported the brands you follow yet."} Update them so gift ideas for you are spot on.</p><div class="row"><a class="btnlink" href="#/profile">Update my brands</a><button type="button" class="ghost" id="later">Later</button></div></div>` : ""}
    ${hasProfile ? "" : `<div class="box" style="margin-top:18px"><h2>Two minutes, once</h2><p style="margin:0">Your taste profile is your wish list: your friends' gifts for you start from here.</p><div class="row"><a class="btnlink" href="#/profile">Fill it in</a></div></div>`}
    ${coming.length ? `<div class="sec"><h2>Coming up</h2></div><div class="list">${coming.map(comingCard).join("")}</div>` : ""}
    ${(people || []).length ? "" : circleBox}
    <div class="sec"><h2>Your gifts</h2></div>
    <div class="list">${(plans || []).map((p) => `<a class="plan" href="#/plan/${p.id}" style="text-decoration:none"><span class="kind">${esc(KIND[p.kind]?.t || p.kind)}</span><h3>${esc(p.title)}</h3><span class="mut small">${p.recipient_name ? "For " + esc(p.recipient_name) + " · " : ""}${p.event_date ? esc(longDate(p.event_date)) + " · " : ""}${p.organizer_id === uid ? "You organise" : "Invited"}</span></a>`).join("") || `<p class="mut">No gifts yet. Start one, or open an invite link from your friends.</p>`}</div>
    ${(people || []).length ? circleBox : ""}`;
  const ccp = $("#ccp");
  if (ccp) ccp.onclick = async () => { try { await navigator.clipboard.writeText(clink); ccp.textContent = "Copied"; } catch { $("#clnk").select(); toast("Select and copy the link"); } };
  $$("[data-join]").forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    const { data: pid, error } = await sb.rpc("join_plan", { p_code: b.dataset.join });
    if (error || !pid) { b.disabled = false; return toast("Couldn't join that gift."); }
    location.hash = "#/plan/" + pid;
  }));
  const later = $("#later");
  if (later) later.onclick = () => { snooze(nudge.key); $("#nudge").remove(); };
  const bdf = $("#bdf");
  if (bdf) bdf.onsubmit = async (e) => {
    e.preventDefault();
    const md = readBday("hb"); if (md === false) return;
    if (!md) return toast("Pick day and month.");
    const { data, error } = await sb.from("profiles").update({ birthday_md: md, updated_at: new Date().toISOString() }).eq("id", uid).select().single();
    if (error) return fail(error);
    me = data; toast("Birthday saved"); route();
  };
  const xl = $("#xlater");
  if (xl) xl.onclick = () => { snooze(xmasKey); $("#xmb").remove(); };
}

/* ---------- coming up: friends' birthdays in the next 30 days ---------- */
async function upcomingBirthdays() {
  const { data: friends } = await sb.from("profiles").select("id,display_name,birthday_md").neq("id", uid).not("birthday_md", "is", null);
  const soon = (friends || [])
    .map((f) => { const date = nextOccurrence(f.birthday_md); return { ...f, date, days: daysUntil(date) }; })
    .filter((f) => f.days >= 0 && f.days <= 30)
    .sort((a, b) => a.days - b.days)
    .slice(0, 8);
  // Is anyone already organising? (the database never tells the birthday girl herself)
  await Promise.all(soon.map(async (f) => { const { data } = await sb.rpc("gift_plans_for", { r: f.id }); f.gifts = data || []; }));
  return soon;
}
function comingCard(f) {
  const first = f.display_name.split(" ")[0];
  const when = f.days === 0 ? "today" : f.days === 1 ? "tomorrow" : `in ${f.days} days`;
  const mine = f.gifts.find((g) => g.am_member), other = f.gifts.find((g) => !g.am_member);
  const action = mine
    ? `<a class="btnlink" href="#/plan/${esc(mine.plan_id)}">Open the gift</a>`
    : other
      ? `<button type="button" class="pri" data-join="${esc(other.share_code)}">Join ${esc(other.organizer_name.split(" ")[0])}'s gift</button>`
      : `<a class="btnlink" href="#/new/${esc(f.id)}">Start a gift</a>`;
  return `<div class="plan"><h3>🎂 ${esc(first)}</h3><span class="mut small">${esc(f.date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long" }))} · ${when}${other && !mine ? ` · ${esc(other.organizer_name.split(" ")[0])} is already organising` : ""}</span><div class="row" style="margin-top:10px">${action}</div></div>`;
}

/* ---------- new plan ---------- */
async function newPlanView(prefillId = null) {
  head(`<a class="back" href="#/" role="button" style="display:inline-flex;align-items:center;text-decoration:none;border:2px solid rgba(255,255,255,.5);border-radius:12px;padding:0 12px;min-height:38px;margin-bottom:12px">← Back</a><h1>New gift</h1>`);
  const { data: people } = await sb.from("profiles").select("id,display_name,birthday_md").neq("id", uid).order("display_name");
  app.innerHTML = `<form class="box" id="nf">
    <input type="hidden" id="k" value="gift"><!-- other plan types are switched off for now; KIND keeps them for old plans -->
    <label for="t">Name</label><input id="t" maxlength="80" required placeholder="e.g. Giulia's 30th">
    <div id="gift">
      <label for="r">Who's it for?</label><select id="r">${(people || []).map((p) => `<option value="${p.id}">${esc(p.display_name)}</option>`).join("")}<option value="">Someone not on Sorted</option></select>
      <input id="rn" class="${(people || []).length ? "hide" : ""}" maxlength="40" placeholder="Their name" style="margin-top:8px">
      <p class="small mut" style="margin:6px 0 0">They can't see this plan, even with the link. If they're on Sorted, Claude uses their taste profile.</p>
      <label for="dt">Birthday or occasion date</label><input id="dt" type="date" min="${today()}">
    </div>
    <div id="poll" class="hide"><label for="po">Options, one per line</label><textarea id="po" placeholder="Pizzeria Da Gino&#10;Sushi Kyo&#10;Taco place"></textarea></div>
    <label for="d" id="dl">Details (optional)</label><input id="d" maxlength="300" placeholder="e.g. small dinner on Saturday">
    <div class="row"><button class="pri" type="submit">Create and invite friends</button></div><p class="err hide" id="ne"></p></form>`;
  const sync = () => { const k = $("#k").value; $("#gift").classList.toggle("hide", k !== "gift"); $("#poll").classList.toggle("hide", k !== "poll"); };
  sync();
  if (prefillId === "xmas") {
    $("#t").value = "Christmas gift";
    $("#dt").value = isoDay(nextOccurrence("12-24"));
  }
  const pre = prefillId && (people || []).find((p) => p.id === prefillId);
  if (pre) {
    $("#r").value = pre.id;
    $("#t").value = `${pre.display_name.split(" ")[0]}'s birthday`;
    if (pre.birthday_md) $("#dt").value = isoDay(nextOccurrence(pre.birthday_md));
  }
  $("#r").onchange = (e) => $("#rn").classList.toggle("hide", !!e.target.value);
  $("#nf").onsubmit = async (e) => {
    e.preventDefault();
    const k = $("#k").value, err = $("#ne");
    const row = { kind: k, title: $("#t").value.trim(), details: $("#d").value.trim(), organizer_id: uid };
    if (k === "gift") {
      const rid = $("#r").value;
      row.recipient_id = rid || null;
      row.recipient_name = rid ? ((people || []).find((p) => p.id === rid)?.display_name || "").split(" ")[0] : $("#rn").value.trim();
      row.event_date = $("#dt").value || null;
      if (!row.recipient_name) { err.textContent = "Add who the gift is for."; return err.classList.remove("hide"); }
      if (!row.event_date) { err.textContent = "Add the date, so the gift arrives in time."; return err.classList.remove("hide"); }
    }
    if (k === "poll") {
      row.poll_options = [...new Set($("#po").value.split("\n").map((s) => s.trim()).filter(Boolean))].slice(0, 10);
      if (row.poll_options.length < 2) { err.textContent = "A poll needs at least 2 options."; return err.classList.remove("hide"); }
    }
    const { data, error } = await sb.from("plans").insert(row).select("id").single();
    if (error) { err.textContent = error.message; return err.classList.remove("hide"); }
    if (k === "gift") autoGen = data.id; // gift ideas start straight away, from her taste profile
    location.hash = "#/plan/" + data.id;
  };
}

/* ---------- plan ---------- */
async function loadPlan(id) {
  const { data: plan, error } = await sb.from("plans").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!plan) return null;
  const [st, ans, pr, vo, po, pay] = await Promise.all([
    sb.rpc("plan_status", { p: id }),
    sb.from("answers").select("*").eq("plan_id", id).eq("user_id", uid).maybeSingle(),
    sb.from("proposals").select("*").eq("plan_id", id).eq("generation", plan.generation).maybeSingle(),
    sb.from("votes").select("user_id,generation,option_index").eq("plan_id", id),
    sb.from("pots").select("*").eq("plan_id", id).maybeSingle(),
    sb.from("payments").select("user_id,generation").eq("plan_id", id),
  ]);
  return { plan, status: st.data || [], mine: ans.data, prop: pr.data, votes: vo.data || [], pot: po.data, payments: pay.data || [] };
}

async function planView(id) {
  const S = await loadPlan(id);
  if (!S) { head(`<h1>Not found</h1>`); app.innerHTML = `<p>This plan doesn't exist, or you're not part of it.</p><p><a href="#/">All plans</a></p>`; return; }
  renderPlan(S);
  timer = setInterval(async () => {
    if (busy || document.hidden || (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) return;
    try { const fresh = await loadPlan(id); if (fresh) renderPlan(fresh); } catch { /* keep the current view */ }
  }, 10000);
}

function renderPlan(S) {
  const { plan, status, mine, prop, votes, pot, payments } = S;
  const K = KIND[plan.kind] || KIND.other, isOrg = plan.organizer_id === uid, isPoll = plan.kind === "poll";
  const link = `${location.origin}/?join=${plan.share_code}`;
  const n = status.length, answered = status.filter((s) => s.answered).length;
  const gen = isPoll ? 0 : plan.generation;
  const curVotes = votes.filter((v) => v.generation === gen);
  const byOpt = {}; curVotes.forEach((v) => (byOpt[v.option_index] = byOpt[v.option_index] || []).push(v.user_id));
  const myVote = curVotes.find((v) => v.user_id === uid);
  const nameOf = (id) => (id === uid ? "You" : status.find((s) => s.user_id === id)?.display_name || "Someone");
  const potOpen = pot && pot.generation === plan.generation && !isPoll;
  const maxV = Math.max(0, ...Object.values(byOpt).map((a) => a.length));
  const days = plan.event_date ? daysTo(plan.event_date) : null;

  head(`<a href="#/" style="display:inline-flex;align-items:center;color:#fff;text-decoration:none;border:2px solid rgba(255,255,255,.5);border-radius:12px;padding:0 12px;min-height:38px;margin-bottom:12px">← All gifts</a><br>
    <span class="kind">${esc(K.t)}</span><h1>${esc(plan.title)}</h1>
    ${plan.recipient_name ? `<p><b>For ${esc(plan.recipient_name)}</b>${plan.event_date ? ` · ${esc(longDate(plan.event_date))} · ${days < 0 ? "passed" : days === 0 ? "today" : days === 1 ? "tomorrow" : "in " + days + " days"}` : ""}</p>` : ""}
    ${plan.details ? `<p>${esc(plan.details)}</p>` : ""}`);

  const msg = `${plan.title}: let's decide together on Sorted, it takes 2 minutes 👉 ${link}`;
  let h = `<div class="box"><h2>Invite the group</h2><p class="mut" style="margin:0">Send this link in the WhatsApp group. ${plan.recipient_name ? "Don't send it to " + esc(plan.recipient_name) + "!" : ""}</p>
    <div class="invite"><input id="lnk" value="${esc(link)}" readonly aria-label="Invite link"><button type="button" class="ghost" id="cp">Copy</button><a class="btnlink" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a></div></div>`;

  h += `<div class="sec"><h2>${isPoll ? "Who voted" : "Who answered"} · ${isPoll ? curVotes.length : answered}/${n}</h2></div><div class="who">${status.map((s) => `<span class="${(isPoll ? curVotes.some((v) => v.user_id === s.user_id) : s.answered) ? "done" : ""}">${esc(s.user_id === uid ? "You" : s.display_name)}${(isPoll ? curVotes.some((v) => v.user_id === s.user_id) : s.answered) ? " ✓" : ""}</span>`).join("")}</div>`;

  if (isPoll) {
    h += `<div class="sec"><h2>Vote</h2></div>` + (plan.poll_options || []).map((o, i) => optionCard({ title: o }, i)).join("");
  } else {
    const a = mine || {};
    const f = me.prefs || {};
    const pre = !a.updated_at ? (plan.kind === "order" ? { wants: f.food || "", avoid: f.noeat || "" } : {}) : {};
    h += `<form class="box" id="af" style="margin-top:22px"><h2>${a.updated_at ? "Your answer" : "Your answer"}</h2>
      <p class="lock">🔒 <span>Private. Not even the organiser sees your budget, only Claude does.</span></p>
      <div class="two"><div><label for="ab">${esc(K.b)}</label><input id="ab" type="number" inputmode="decimal" min="0" step="1" value="${esc(a.budget ?? "")}" placeholder="e.g. 40"></div>
      <div><label for="at">${esc(K.d)}</label><input id="at" maxlength="300" value="${esc(a.timing || "")}" placeholder="${esc(K.dp)}"></div></div>
      <label for="aw">${esc(K.v)}</label><textarea id="aw" maxlength="1000" placeholder="${esc(K.vp)}">${esc(a.wants ?? pre.wants ?? "")}</textarea>
      <div class="row" style="margin-top:8px"><button type="button" class="ghost mic" id="mic">🎙 Say it instead</button><span class="small mut" id="micst"></span></div>
      <label for="av">${esc(K.n)}</label><textarea id="av" maxlength="1000" placeholder="${esc(K.np)}">${esc(a.avoid ?? pre.avoid ?? "")}</textarea>
      <label class="chk"><input type="checkbox" id="ah" ${a.can_handle ? "checked" : ""}> ${esc(K.h)}</label>
      <div class="row"><button class="pri" type="submit">${a.updated_at ? "Update" : "Send answer"}</button></div></form>`;

    if (prop) h += proposalsHTML(prop.payload);
    if (potOpen) h += potHTML();
  }

  if (isOrg) {
    const minA = plan.kind === "gift" ? 0 : 2;
    h += `<div class="org"><h2 style="font-size:19px">Organiser</h2>
      ${isPoll ? "" : `<p class="mut" style="margin:6px 0 0">${answered < minA ? `Waiting for answers (${answered}/${minA} needed).` : `${answered} of ${n} answered.${prop ? (plan.kind === "gift" ? " Search again once friends have answered: Claude uses their budgets. It resets the votes." : " Regenerating resets the votes.") : " Start when everyone you need has answered."}`}</p>`}
      <div class="row">${isPoll ? "" : `<button class="pri" type="button" id="gen" ${answered < minA ? "disabled" : ""}>${prop ? "Search again" : plan.kind === "order" ? "Build the order" : "Find the options"}</button>`}
      ${!isPoll && prop && plan.kind !== "order" && !potOpen && curVotes.length ? `<button type="button" class="ghost" id="close">Close the vote now</button>` : ""}
      <button type="button" class="ghost" id="del">Delete plan</button></div></div>`;
  } else {
    h += `<div class="row" style="margin-top:28px"><button type="button" class="ghost" id="leave">Leave this plan</button></div>`;
  }
  app.innerHTML = h;
  bindPlan(S);
  if (TEST && lastShare !== plan.share_code) { lastShare = plan.share_code; renderSwitcher(); }
  if (autoGen === plan.id && isOrg && !prop && $("#gen")) {
    autoGen = null;
    toast(`Claude is finding gifts for ${plan.recipient_name || "her"}: about a minute`);
    $("#gen").scrollIntoView({ behavior: "smooth", block: "center" });
    $("#gen").click();
  }

  function optionCard(o, i) {
    const vs = byOpt[i] || [], tot = curVotes.length, won = potOpen ? pot.winner_index === i : tot && vs.length === maxV;
    const c = o.check || {};
    const badge = o.url ? (c.status === "ok" ? `<span class="badge ok">Checked live</span>` : `<span class="badge warn">Check on site</span>`) : "";
    const img = safeUrl(c.image), link = safeUrl(o.url);
    const pic = img ? `${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">` : ""}<img class="pimg" src="${esc(img)}" alt="${esc(o.title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">${link ? "</a>" : ""}` : "";
    return `<article class="opt ${won ? "win" : ""}">${pic}<h3>${potOpen && pot.winner_index === i ? "Winner: " : ""}${esc(o.title)}${badge}</h3>
      ${o.cost ? `<p class="cost">${esc(o.cost)}</p>` : ""}
      ${o.description ? `<p>${esc(o.description)}</p>` : ""}
      ${o.why ? `<p><b>Why it works:</b> ${esc(o.why)}</p>` : ""}
      ${o.tradeoff ? `<p class="mut"><b>Trade-off:</b> ${esc(o.tradeoff)}</p>` : ""}
      ${o.order_by || o.delivery ? `<p><b>Arrives in time:</b> ${o.order_by ? "order by " + esc(o.order_by) + ". " : ""}${esc(o.delivery || "")}</p>` : ""}
      ${safeUrl(o.url) ? `<p><a href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener">View${o.shop ? " at " + esc(o.shop) : ""} ↗</a></p>` : ""}
      <div class="bar"><i style="width:${tot ? Math.round((vs.length / tot) * 100) : 0}%"></i></div>
      <p class="small mut">${vs.length ? vs.map(nameOf).map(esc).join(", ") : "No votes yet"}</p>
      <button type="button" class="${myVote && myVote.option_index === i ? "on" : "ghost"}" data-vote="${i}" ${potOpen ? "disabled" : ""}>${myVote && myVote.option_index === i ? "Your vote" : potOpen ? "Vote closed" : "Vote for this"}</button></article>`;
  }
  function proposalsHTML(p) {
    if (p.kind === "order") {
      return `<div class="sec"><h2>The order</h2></div><p style="font-size:18px;margin:0 0 6px">${esc(p.summary)}</p>
        <div class="facts"><span class="hl">${esc(K.hw)}: ${esc(p.who)}</span>${p.total != null ? `<span>Total ${money(p.total)}</span>` : ""}${p.each != null ? `<span>${money(p.each)} each</span>` : ""}</div>
        <table><thead><tr><th>Qty</th><th>What</th><th>For</th></tr></thead><tbody>${(p.items || []).map((it) => `<tr><td class="q">${esc(it.qty)}</td><td><b>${esc(it.item)}</b></td><td class="mut">${esc(it.for)}</td></tr>`).join("")}</tbody></table>
        ${(p.notes || []).length ? `<p><b>Mention when ordering:</b> ${p.notes.map(esc).join(" · ")}</p>` : ""}
        <div class="row"><button type="button" class="ghost" id="cpo">Copy the order</button></div>`;
    }
    return `<div class="sec"><h2>${p.kind === "gift" ? "Gift ideas, found live" : "The options"}</h2></div><p style="font-size:18px;margin:0 0 6px">${esc(p.summary)}</p>
      <div class="facts">${p.who ? `<span class="hl">${esc(K.hw)}: ${esc(p.who)}</span>` : ""}${p.limit ? `<span>${esc(p.limit)}</span>` : ""}${p.when ? `<span>${esc(p.when)}</span>` : ""}<span>${curVotes.length}/${n} voted</span></div>
      ${(p.options || []).map((o, i) => optionCard(o, i)).join("")}
      ${(p.open || []).length ? `<p class="mut"><b>Double-check:</b> ${p.open.map(esc).join(" · ")}</p>` : ""}`;
  }
  function potHTML() {
    const o = (prop?.payload?.options || [])[pot.winner_index] || {};
    const cur = o.currency || "EUR", total = +pot.total || 0, each = n ? Math.ceil((total / n) * 100) / 100 : 0;
    const paid = payments.filter((p) => p.generation === pot.generation).map((p) => p.user_id);
    const iPaid = paid.includes(uid), full = n && paid.length >= n;
    let x = `<div class="pot"><h2 style="font-size:20px">The pot: ${esc(o.title || "winner")}</h2>
      <p class="mut" style="margin:4px 0 0">Nobody fronts the money: everyone pays their share first, then it gets bought.</p>
      <div class="facts">${total ? `<span>Total ${money(total, cur)}</span><span class="hl">${money(each, cur)} each</span>` : ""}<span>${paid.length}/${n} paid</span></div>`;
    if (pot.bought_at) x += `<p><b>Bought ✓</b> ${esc(new Date(pot.bought_at).toLocaleDateString("en-GB", { day: "numeric", month: "long" }))}. Done.</p>`;
    else if (!pot.payment_link) x += isOrg ? `<form id="potf"><div class="two"><div><label for="pt">Final price (${esc(cur)})</label><input id="pt" type="number" inputmode="decimal" min="1" step="0.01" value="${esc(total || "")}" required></div><div><label for="pl">Your payment link</label><input id="pl" type="url" placeholder="https://revolut.me/… or a TWINT / PayPal link" required></div></div><div class="row"><button class="pri" type="submit">Open the pot</button></div></form>` : `<p class="mut">Waiting for the organiser to open the pot.</p>`;
    else {
      x += `<div class="row"><a class="btnlink" href="${esc(safeUrl(pot.payment_link))}" target="_blank" rel="noopener">Pay your ${money(each, cur)}</a><button type="button" id="paid" class="${iPaid ? "on" : "ghost"}">${iPaid ? "Paid ✓ (undo)" : "I've paid"}</button></div>
        <div class="who" style="margin-top:12px">${status.map((s) => `<span class="${paid.includes(s.user_id) ? "done" : ""}">${esc(s.user_id === uid ? "You" : s.display_name)} ${paid.includes(s.user_id) ? "paid" : "pending"}</span>`).join("")}</div>`;
      if (full) x += isOrg ? `<p style="margin-top:14px"><b>Everyone's in. Buy it now:</b> ${safeUrl(o.url) ? `<a href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener">${esc(o.shop || "open the shop")} ↗</a>` : ""}</p><div class="row"><button class="pri" type="button" id="bought">Mark as bought</button></div>` : `<p style="margin-top:14px"><b>Everyone's in.</b> The organiser is buying it now.</p>`;
      x += `<p class="small mut">"I've paid" is self-reported: the organiser checks her payment app.</p>`;
    }
    return x + `</div>`;
  }
}

function bindPlan(S) {
  const { plan, prop, pot, payments } = S;
  const id = plan.id, reload = () => planView(id).catch(fail);
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el[ev] = fn; };
  on("#cp", "onclick", async (e) => { try { await navigator.clipboard.writeText($("#lnk").value); e.target.textContent = "Copied"; } catch { $("#lnk").select(); toast("Select and copy the link"); } });
  on("#cpo", "onclick", async () => {
    const p = prop.payload;
    const t = `${plan.title}: the order\n\n${(p.items || []).map((it) => `${it.qty} × ${it.item} (${it.for})`).join("\n")}\n\n${p.total != null ? "Total " + money(p.total) + ", " : ""}${p.each != null ? money(p.each) + " each" : ""}\nWho orders: ${p.who}${(p.notes || []).length ? "\nNotes: " + p.notes.join("; ") : ""}`;
    try { await navigator.clipboard.writeText(t); toast("Order copied"); } catch { toast("Couldn't copy"); }
  });

  // answer + voice
  let transcript = S.mine?.transcript || "";
  on("#af", "onsubmit", async (e) => {
    e.preventDefault();
    const b = $("#ab").value;
    const row = { plan_id: id, user_id: uid, budget: b === "" ? null : Math.max(0, +b), timing: $("#at").value.trim(), wants: $("#aw").value.trim(), avoid: $("#av").value.trim(), can_handle: $("#ah").checked, transcript: transcript ? transcript.slice(0, 4000) : null, updated_at: new Date().toISOString() };
    const { error } = await sb.from("answers").upsert(row, { onConflict: "plan_id,user_id" });
    if (error) return fail(error);
    toast("Saved. Only Claude sees your budget.");
    reload();
  });
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $("#mic");
  if (mic && !SR) mic.classList.add("hide");
  if (mic && SR) {
    let rec = null;
    mic.onclick = () => {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = navigator.language || "it-IT"; rec.interimResults = true; rec.continuous = true;
      const box = $("#aw"), base = box.value ? box.value.trim() + " " : "";
      let finalText = "";
      rec.onresult = (ev) => {
        let interim = "";
        for (let i = ev.resultIndex; i < ev.results.length; i++) { const r = ev.results[i]; if (r.isFinal) finalText += r[0].transcript + " "; else interim += r[0].transcript; }
        box.value = (base + finalText + interim).trim();
      };
      rec.onend = () => { transcript = (transcript + " " + finalText).trim(); rec = null; mic.classList.remove("rec"); mic.textContent = "🎙 Say it instead"; $("#micst").textContent = finalText ? "Got it. Check the text, then send." : ""; };
      rec.onerror = (ev) => { $("#micst").textContent = ev.error === "not-allowed" ? "Microphone blocked: allow it in the browser settings." : "Didn't catch that, try again."; };
      try { rec.start(); busy = true; mic.classList.add("rec"); mic.textContent = "■ Stop"; $("#micst").textContent = "Listening… budget, ideas, what to avoid."; } catch { rec = null; }
    };
  }

  // votes
  $$("[data-vote]").forEach((b) => (b.onclick = async () => {
    const i = +b.dataset.vote, gen = plan.kind === "poll" ? 0 : plan.generation;
    const { error } = await sb.from("votes").upsert({ plan_id: id, user_id: uid, generation: gen, option_index: i }, { onConflict: "plan_id,user_id" });
    if (error) return fail(error, "Couldn't vote.");
    if (plan.kind !== "poll" && plan.kind !== "order") await sb.rpc("close_vote", { p: id }); // locks the winner once everyone has voted
    reload();
  }));

  // organiser
  on("#gen", "onclick", async (e) => {
    const btn = e.target; busy = true; btn.disabled = true;
    btn.innerHTML = `<span class="spin"></span>${plan.kind === "order" ? "Building the order…" : "Searching the web… 30–60 s"}`;
    const { error } = await sb.functions.invoke("generate", { body: { plan_id: id } });
    busy = false;
    if (error) {
      let m = "That didn't work, try again.";
      try { const j = await error.context.json(); m = { not_enough_answers: "Not enough answers yet.", missing_api_key: "The Claude API key is missing on the server.", no_live_products: "No available products found. Try again.", organizer_only: "Only the organiser can do this." }[j.error] || j.message || m; } catch { /* keep default */ }
      toast(m); btn.disabled = false; btn.textContent = "Try again"; return;
    }
    reload();
  });
  on("#close", "onclick", async () => { const { error } = await sb.rpc("close_vote", { p: id }); if (error) return fail(error); reload(); });
  on("#del", "onclick", async (e) => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = "Sure? Tap again"; return; }
    const { error } = await sb.from("plans").delete().eq("id", id); if (error) return fail(error);
    location.hash = "#/";
  });
  on("#leave", "onclick", async (e) => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = "Sure? Tap again"; return; }
    const { error } = await sb.from("plan_members").delete().eq("plan_id", id).eq("user_id", uid); if (error) return fail(error);
    location.hash = "#/";
  });

  // pot
  on("#potf", "onsubmit", async (e) => {
    e.preventDefault();
    const link = $("#pl").value.trim();
    if (!/^https:\/\//i.test(link)) return toast("The payment link must start with https://");
    const { error } = await sb.from("pots").update({ total: +$("#pt").value, payment_link: link }).eq("plan_id", id);
    if (error) return fail(error); reload();
  });
  on("#paid", "onclick", async () => {
    const iPaid = payments.some((p) => p.user_id === uid && p.generation === pot.generation);
    await sb.from("payments").delete().eq("plan_id", id).eq("user_id", uid);
    if (!iPaid) { const { error } = await sb.from("payments").insert({ plan_id: id, user_id: uid, generation: pot.generation }); if (error) return fail(error); }
    reload();
  });
  on("#bought", "onclick", async () => { const { error } = await sb.from("pots").update({ bought_at: new Date().toISOString() }).eq("plan_id", id); if (error) return fail(error); reload(); });
}

/* ---------- birthday pickers (day + month, no year) ---------- */
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
function bdaySelects(prefix, md) {
  const [m, d] = (md || "-").split("-");
  return `<div class="two" style="grid-template-columns:1fr 2fr;margin-top:10px"><select id="${prefix}d" aria-label="Day"><option value="">Day</option>${Array.from({ length: 31 }, (_, i) => { const v = String(i + 1).padStart(2, "0"); return `<option value="${v}" ${d === v ? "selected" : ""}>${i + 1}</option>`; }).join("")}</select>
    <select id="${prefix}m" aria-label="Month"><option value="">Month</option>${MONTHS.map((mn, i) => { const v = String(i + 1).padStart(2, "0"); return `<option value="${v}" ${m === v ? "selected" : ""}>${mn}</option>`; }).join("")}</select></div>`;
}
// "MM-DD", null if both empty, false (with a message) if invalid
function readBday(prefix) {
  const m = $(`#${prefix}m`).value, d = $(`#${prefix}d`).value;
  if (!m && !d) return null;
  if (!m || !d) { toast("Pick both day and month."); return false; }
  if (new Date(2024, +m - 1, +d).getMonth() !== +m - 1) { toast("That day doesn't exist in that month."); return false; }
  return `${m}-${d}`;
}

/* ---------- import freshness ---------- */
const NAMES = { instagram: "Instagram", tiktok: "TikTok" };
const fmtDay = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
function importedLine(meta) {
  const parts = Object.entries(meta || {}).filter(([, d]) => d).map(([k, d]) => `${NAMES[k] || k} on ${fmtDay(d)}`);
  return parts.length ? ` <b>Last import: ${esc(parts.join(", "))}.</b>` : "";
}
// Next occurrence of a "MM-DD" date (today counts). Feb 29 falls back to Feb 28 in non-leap years.
function nextOccurrence(md, from = new Date()) {
  const [m, d] = md.split("-").map(Number);
  const t0 = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  for (const y of [t0.getFullYear(), t0.getFullYear() + 1]) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const dt = new Date(y, m - 1, m === 2 && d === 29 && !leap ? 28 : d);
    if (dt >= t0) return dt;
  }
}
const daysUntil = (dt, from = new Date()) => Math.round((dt - new Date(from.getFullYear(), from.getMonth(), from.getDate())) / 864e5);
// Show the "update your brands" nudge in the 30 days before her own birthday and before Christmas,
// only if she never imported or the last import is over a month old. Never tied to anyone's gift plans.
function brandNudge(profile, from = new Date()) {
  const dates = Object.values((profile.prefs || {}).followed_import || {}).filter(Boolean).map((d) => Date.parse(d));
  const last = dates.length ? Math.max(...dates) : null;
  if (last && from - last < 30 * 864e5) return null;
  const windows = [];
  if (profile.birthday_md) windows.push({ kind: "birthday", date: nextOccurrence(profile.birthday_md, from) });
  windows.push({ kind: "christmas", date: nextOccurrence("12-25", from) });
  const w = windows.filter((x) => { const n = daysUntil(x.date, from); return n >= 0 && n <= 30; }).sort((x, y) => x.date - y.date)[0];
  return w ? { ...w, last, key: `${w.kind}-${w.date.getFullYear()}` } : null;
}
const snoozed = (key) => { try { return localStorage.getItem("sorted-nudge-" + key) === "later"; } catch { return false; } };
const snooze = (key) => { try { localStorage.setItem("sorted-nudge-" + key, "later"); } catch { /* private mode */ } };

/* ---------- Instagram / TikTok data download parsing (on device) ---------- */
async function readExport(file, source) {
  const files = [];
  if (/\.zip$/i.test(file.name) || file.type === "application/zip") {
    const { default: JSZip } = await import("https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm");
    const zip = await JSZip.loadAsync(file);
    const pick = source === "instagram"
      ? (n) => /(^|\/)following(_\d+)?\.(json|html?)$/i.test(n)
      : (n) => /(^|\/)(user_data(_tiktok)?\.json|following( list)?\.txt)$/i.test(n) || (/following/i.test(n) && /\.(json|txt)$/i.test(n));
    for (const f of Object.values(zip.files)) if (!f.dir && pick(f.name)) files.push({ path: f.name, text: await f.async("string") });
  } else files.push({ path: file.name, text: await file.text() });
  const out = new Set();
  for (const f of files) (source === "instagram" ? parseInstagram : parseTikTok)(f.path, f.text).forEach((h) => h && out.add(h.toLowerCase()));
  return [...out];
}
function parseInstagram(path, text) {
  const res = [];
  if (/\.html?$/i.test(path) || text.trim().startsWith("<")) {
    for (const m of text.matchAll(/instagram\.com\/(?:_u\/)?([A-Za-z0-9._]{1,30})/g)) res.push(m[1]);
    return res;
  }
  let j; try { j = JSON.parse(text); } catch { return res; }
  const arr = Array.isArray(j) ? j : j.relationships_following || [];
  for (const it of arr) {
    const sd = (it.string_list_data || [])[0] || {};
    const fromHref = (sd.href || "").split("instagram.com/").pop().replace(/^_u\//, "").split(/[/?#]/)[0];
    res.push(sd.value || it.title || fromHref);
  }
  return res;
}
function parseTikTok(path, text) {
  const res = [];
  if (!text.trim().startsWith("{")) {
    for (const m of text.matchAll(/user\s*name:\s*([A-Za-z0-9._]+)/gi)) res.push(m[1]);
    return res;
  }
  let j; try { j = JSON.parse(text); } catch { return res; }
  const walk = (node, inFollowing) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, inFollowing));
    for (const [k, v] of Object.entries(node)) {
      const fol = inFollowing || (/following/i.test(k) && !/follower/i.test(k));
      if (fol && /^user_?name$/i.test(k) && typeof v === "string") res.push(v);
      else walk(v, fol);
    }
  };
  walk(j, false);
  return res;
}

/* ---------- profile ---------- */
const otherChip = (kind) => `<button type="button" class="chip other" data-o="${kind}">+ Other</button>
  <div class="otherrow hide" id="ow-${kind}"><input id="oi-${kind}" maxlength="40" placeholder="${{ i: "e.g. Yoga, Vintage, Opera", s: "e.g. aesop.com or a shop name", b: "e.g. Jacquemus, Aesop" }[kind]}" aria-label="Add your own"><button type="button" class="ghost" id="oa-${kind}">Add</button></div>`;
function profileView() {
  head(`<a href="#/" style="display:inline-flex;align-items:center;color:#fff;text-decoration:none;border:2px solid rgba(255,255,255,.5);border-radius:12px;padding:0 12px;min-height:38px;margin-bottom:12px">← All gifts</a><h1>Your taste profile</h1><p>Fill it in once. Gifts for you, food orders and trips start from here.</p>`);
  const p = me.prefs || {}, ints = new Set(me.interests || []), shops = new Set(me.shops || []);
  const followed = Array.isArray(p.followed) ? p.followed : [];
  const importMeta = { ...(p.followed_import || {}) };
  const bday = (me.birthday_md || "-").split("-");
  app.innerHTML = `<form class="box" id="pf">
    <label for="pn">Name</label><input id="pn" maxlength="40" value="${esc(me.display_name)}" required>
    <label for="bdd">Birthday <span class="mut" style="font-weight:500">(day and month, no year)</span></label>
    <div class="two" style="grid-template-columns:1fr 2fr"><select id="bdd" aria-label="Day"><option value="">Day</option>${Array.from({ length: 31 }, (_, i) => `<option value="${String(i + 1).padStart(2, "0")}" ${bday[1] === String(i + 1).padStart(2, "0") ? "selected" : ""}>${i + 1}</option>`).join("")}</select>
    <select id="bdm" aria-label="Month"><option value="">Month</option>${["January","February","March","April","May","June","July","August","September","October","November","December"].map((mn, i) => `<option value="${String(i + 1).padStart(2, "0")}" ${bday[0] === String(i + 1).padStart(2, "0") ? "selected" : ""}>${mn}</option>`).join("")}</select></div>
    <label>What you're into</label><div class="chips" id="ci">${[...INTERESTS, ...[...ints].filter((t) => !INTERESTS.includes(t))].map((t) => `<button type="button" class="chip" data-i="${esc(t)}" aria-pressed="${ints.has(t)}">${esc(t)}</button>`).join("")}${otherChip("i")}</div>
    ${PREFS.map(([k, l, ph]) => `<label for="p-${k}">${esc(l)}</label><textarea id="p-${k}" maxlength="400" style="min-height:64px" placeholder="${esc(ph)}">${esc(p[k] || "")}</textarea>`).join("")}
    <label>Where you shop most</label><div class="chips" id="cs">${[...SHOPS, ...[...shops].filter((d) => !SHOPS.some((x) => x[1] === d)).map((d) => [d, d])].map(([n, d]) => `<button type="button" class="chip" data-s="${esc(d)}" aria-pressed="${shops.has(d)}">${esc(n)}</button>`).join("")}${otherChip("s")}</div>
    <label>Brands you follow</label>
    <p class="small mut" style="margin:0">Import them from Instagram or TikTok, so gift ideas start from brands you actually love.${importedLine(p.followed_import)}</p>
    <div class="chips" id="cb">${followed.map((b) => `<button type="button" class="chip" data-b="${esc(b)}" aria-pressed="true">${esc(b)}</button>`).join("")}${otherChip("b")}</div>
    <div class="imports">
      <details class="imp"><summary>Import from Instagram</summary>
        <p class="small mut" style="margin:6px 0 0">Button names in English, with Italian in brackets. Takes 2 minutes, then Instagram emails you the file.</p><ol>
        <li>Open Instagram and go to <b>your profile</b> (your photo, bottom right).</li>
        <li>Tap <b>☰</b> (top right). The page <b>Settings and activity</b> (<i>Impostazioni e attività</i>) opens.</li>
        <li>In the <b>search bar</b> at the top, type <b>download</b> (<i>scarica</i>).</li>
        <li>Tap <b>Download your information</b> (<i>Scarica le tue informazioni</i>).</li>
        <li>Tap <b>Download or transfer information</b> (<i>Scarica o trasferisci informazioni</i>) and pick your Instagram account if asked.</li>
        <li>Choose <b>Some of your information</b> (<i>Alcune delle tue informazioni</i>).</li>
        <li>Scroll to <b>Connections</b> (<i>Contatti</i>) and tick <b>only Followers and following</b> (<i>Follower e account seguiti</i>). Tap <b>Next</b> (<i>Avanti</i>).</li>
        <li>Choose <b>Download to device</b> (<i>Scarica sul dispositivo</i>). Not "Transfer to destination": that sends your data to another service.</li>
        <li>Set <b>Date range: All time</b> (<i>Intervallo di date: Dall'inizio</i>) and <b>Format: JSON</b> (<i>Formato: JSON</i>). Leave media quality as it is.</li>
        <li>Tap <b>Create files</b> (<i>Crea file</i>).</li>
        <li>Instagram emails you when it's ready (from a few minutes to a few days). Download the <b>zip</b> from the email and pick it below, as it is, without opening it.</li></ol>
        <p class="small mut" style="margin:0 0 6px">No search bar? On a computer, open <b>accountscenter.instagram.com/info_and_permissions/dyi/</b> and start from step 5.</p>
        <label class="filebtn">Choose the Instagram file<input type="file" id="f-instagram" accept=".zip,.json,.html,application/zip,application/json,text/html"></label></details>
      <details class="imp"><summary>Import from TikTok</summary>
        <p class="small mut" style="margin:6px 0 0">Button names in English, with Italian in brackets. Takes 2 minutes, then TikTok prepares the file.</p><ol>
        <li>Open TikTok and go to <b>your profile</b> (<i>Profilo</i>, bottom right).</li>
        <li>Tap <b>☰</b> (top right), then <b>Settings and privacy</b> (<i>Impostazioni e privacy</i>).</li>
        <li>Tap <b>Account</b>, then <b>Download your data</b> (<i>Scarica i tuoi dati</i>).</li>
        <li>In the <b>Request data</b> tab (<i>Richiedi dati</i>), choose <b>Custom</b> (<i>Personalizzati</i>) if you see it.</li>
        <li>Tick <b>only Profile and settings</b> (<i>Profilo e impostazioni</i>): it holds the list of accounts you follow. Untick everything else (messages, comments, likes, posts…).</li>
        <li>Set the file format to <b>JSON</b>.</li>
        <li>Tap <b>Request data</b> (<i>Richiedi dati</i>).</li>
        <li>When it's ready (a few hours to 4 days), open the <b>Download data</b> tab (<i>Scarica dati</i>) and tap <b>Download</b> (<i>Scarica</i>).</li>
        <li>Pick that <b>zip</b> below, as it is, without opening it.</li></ol>
        <label class="filebtn">Choose the TikTok file<input type="file" id="f-tiktok" accept=".zip,.json,.txt,application/zip,application/json,text/plain"></label></details>
    </div>
    <p class="small" id="impst" role="status"></p>
    <p class="small mut" style="margin:6px 0 0">Your file is opened on this phone and never uploaded. Sorted reads only the list of accounts you follow and ignores everything else in it. Only those account names go to Claude to spot the brands, and we keep just the brands you leave selected.</p>
    <p class="small mut" style="margin-top:14px">Friends you share a plan with can see your profile: that's the point, it's your wish list. Don't write anything private here.</p>
    <div class="row"><button class="pri" type="submit">Save</button></div></form>
    <p class="small mut">This phone is your login. If you clear your browser data, you'll start over.</p>`;
  const toggle = (b) => (b.onclick = () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")));
  $$(".chip:not(.other)").forEach(toggle);
  const ATTR = { i: "data-i", s: "data-s", b: "data-b" };
  const addChip = (kind, raw) => {
    let v = String(raw || "").trim().replace(/\s+/g, " ").slice(0, 40);
    if (kind === "s") v = v.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
    if (!v) return false;
    const attr = ATTR[kind];
    const existing = $$(`.chip[${attr}]`).find((c) => c.getAttribute(attr).toLowerCase() === v.toLowerCase());
    if (existing) { existing.setAttribute("aria-pressed", "true"); return false; }
    const c = document.createElement("button");
    c.type = "button"; c.className = "chip"; c.setAttribute(attr, v); c.setAttribute("aria-pressed", "true"); c.textContent = v;
    toggle(c); $(`.chip.other[data-o="${kind}"]`).before(c);
    return true;
  };
  // "Other": type your own, it becomes a chip like the others (already selected)
  $$(".chip.other").forEach((o) => {
    const kind = o.dataset.o, wrap = $(`#ow-${kind}`), input = $(`#oi-${kind}`);
    o.onclick = () => { wrap.classList.remove("hide"); input.focus(); };
    const add = () => { addChip(kind, input.value); input.value = ""; wrap.classList.add("hide"); };
    $(`#oa-${kind}`).onclick = add;
    input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } };
  });
  // Instagram / TikTok import
  for (const source of ["instagram", "tiktok"]) {
    $(`#f-${source}`).onchange = async (e) => {
      const file = e.target.files[0]; e.target.value = "";
      if (!file) return;
      const st = $("#impst");
      st.className = "small"; st.textContent = "Reading your file…";
      try {
        const handles = await readExport(file, source);
        if (!handles.length) {
          st.className = "small err";
          st.textContent = source === "instagram" ? "No followed accounts in this file. Pick the zip from the email (with 'Followers and following', JSON)." : "No followed accounts in this file. Request a new download and also tick 'Your activity', then pick that zip.";
          return;
        }
        st.innerHTML = `<span class="spin"></span>Found ${handles.length} accounts. Claude is picking out the brands…`;
        const { data, error } = await sb.functions.invoke("brands", { body: { handles: handles.slice(0, 2000), source } });
        if (error) throw error;
        const added = (data.brands || []).filter((b) => addChip("b", b.name)).length;
        importMeta[source] = new Date().toISOString();
        st.className = "small";
        st.textContent = (data.brands || []).length
          ? `Found ${(data.brands || []).length} brands among ${data.checked} accounts${added < (data.brands || []).length ? ` (${added} new)` : ""}. Untick any you don't want, then Save.`
          : "No brands found among the accounts you follow.";
      } catch (err) {
        console.error(err);
        st.className = "small err";
        st.textContent = "Couldn't read that file. Pick the zip exactly as it came from " + (source === "instagram" ? "Instagram" : "TikTok") + ".";
      }
    };
  }
  $("#pf").onsubmit = async (e) => {
    e.preventDefault();
    const bm = $("#bdm").value, bdv = $("#bdd").value;
    if (!!bm !== !!bdv) return toast("Pick both day and month for your birthday.");
    if (bm && new Date(2024, +bm - 1, +bdv).getMonth() !== +bm - 1) return toast("That day doesn't exist in that month.");
    const row = {
      id: uid, display_name: $("#pn").value.trim() || me.display_name, birthday_md: bm ? `${bm}-${bdv}` : null,
      interests: $$(".chip[data-i][aria-pressed=true]").map((b) => b.dataset.i),
      shops: $$(".chip[data-s][aria-pressed=true]").map((b) => b.dataset.s),
      prefs: { ...Object.fromEntries(PREFS.map(([k]) => [k, $("#p-" + k).value.trim()])), followed: $$(".chip[data-b][aria-pressed=true]").map((b) => b.dataset.b).slice(0, 150), followed_import: importMeta },
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await sb.from("profiles").upsert(row).select().single();
    if (error) return fail(error);
    me = data; toast("Profile saved"); location.hash = "#/";
  };
}

boot().catch((e) => { fail(e); app.innerHTML = `<p class="err">Couldn't start. Check your connection and reload.</p>`; });
