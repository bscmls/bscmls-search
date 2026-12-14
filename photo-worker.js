// BSCMLS listing photo service (Cloudflare Worker).
// URLs: https://<worker>/<ListingKey>/<photo number>   e.g. /1197202560/1   (listing photos)
//       https://<worker>/agent/<MemberKey>                e.g. /agent/8856020  (agent headshot)
// Holds the Trestle credentials as Worker secrets (TRESTLE_CLIENT_ID, TRESTLE_CLIENT_SECRET),
// so they never appear in the public site. Serves a photo only for an Active, Active Under Contract or Pending
// BSCMLS listing whose IDX Include flag is Yes. Photos are cached at Cloudflare for a day.

const BASE = "https://api.cotality.com/trestle";
const ALLOWED_ORIGINS = ["https://search.bscmls.com", "https://bscmls.com", "https://www.bscmls.com", "https://bscmls.github.io"];
let tokenCache = { value: null, expires: 0 };

async function getToken(env) {
  if (tokenCache.value && Date.now() < tokenCache.expires) return tokenCache.value;
  const r = await fetch(`${BASE}/oidc/connect/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.TRESTLE_CLIENT_ID, client_secret: env.TRESTLE_CLIENT_SECRET,
                                grant_type: "client_credentials", scope: "api" }),
  });
  if (!r.ok) throw new Error("token " + r.status);
  const j = await r.json();
  tokenCache = { value: j.access_token, expires: Date.now() + (j.expires_in - 300) * 1000 };
  return tokenCache.value;
}

async function mediaList(key, env, ctx) {
  const cache = caches.default, ck = new Request(`https://media-list-v2/${key}`);   // v2: skips old saved "no photos" answers
  const hit = await cache.match(ck);
  if (hit) return hit.json();
  const tok = await getToken(env);
  const q = new URLSearchParams({
    $filter: `ListingKey eq '${key}'`,
    $select: "ListingKey,StandardStatus,OriginatingSystemSubName,InternetEntireListingDisplayYN",
    $expand: "Media($select=MediaURL,Order;$orderby=Order)",
  });
  const r = await fetch(`${BASE}/odata/Property?${q}`, { headers: { Authorization: `Bearer ${tok}` } });
  if (!r.ok) throw new Error("property " + r.status);
  const p = (await r.json()).value?.[0];
  const ok = p && p.InternetEntireListingDisplayYN === true && p.OriginatingSystemSubName === "SWMT_BSC"
             && ["Active", "ActiveUnderContract", "Pending"].includes(p.StandardStatus);
  const list = ok ? (p.Media || []).map(m => m.MediaURL).filter(Boolean) : [];
  if (list.length)   // don't remember "no photos": a listing that was refused may be allowed after the next update
    ctx.waitUntil(cache.put(ck, new Response(JSON.stringify(list), { headers: { "Cache-Control": "max-age=3600" } })));
  return list;
}

async function agentPhoto(key, env, ctx) {
  const cache = caches.default, ck = new Request(`https://agent-photo-v2/${key}`);   // v2: ignores old saved "no photo" answers
  const hit = await cache.match(ck);
  if (hit) return (await hit.json()).url;
  const tok = await getToken(env);
  const q = new URLSearchParams({
    $filter: `ResourceName eq 'Member' and MediaCategory eq 'AgentPhoto' and ResourceRecordKey eq '${key}'`,
    $select: "MediaKey,MediaURL", $top: "1",
  });
  const r = await fetch(`${BASE}/odata/Media?${q}`, { headers: { Authorization: `Bearer ${tok}` } });
  if (!r.ok) throw new Error("media " + r.status);
  const url = (await r.json()).value?.[0]?.MediaURL || null;
  if (url)   // don't remember "no photo": the agent may add one later
    ctx.waitUntil(cache.put(ck, new Response(JSON.stringify({ url }), { headers: { "Cache-Control": "max-age=3600" } })));
  return url;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/(\d+)\/(\d{1,3})$/), a = url.pathname.match(/^\/agent\/(\d+)$/);
    if ((!m && !a) || request.method !== "GET") return new Response("Not found", { status: 404 });

    const referer = request.headers.get("Referer") || "";
    if (referer && !ALLOWED_ORIGINS.some(o => referer.startsWith(o))) return new Response("Forbidden", { status: 403 });

    const cache = caches.default, ck = new Request(url.toString());
    const hit = await cache.match(ck);
    if (hit) return hit;

    try {
      const src = a ? await agentPhoto(a[1], env, ctx) : (await mediaList(m[1], env, ctx))[Number(m[2]) - 1];
      if (!src) return new Response(`Not found (no ${a ? "agent" : "listing"} photo on file)`, { status: 404 });
      let img = await fetch(src);   // Trestle photo links are pre-signed (they expire), so usually no login header is needed
      if (!img.ok) img = await fetch(src, { headers: { Authorization: `Bearer ${await getToken(env)}` } });   // agent headshots may need it
      if (!img.ok) return new Response(`Not found (${a ? "agent" : "listing"} photo link ${img.status})`, { status: 404 });
      const res = new Response(img.body, { headers: {
        "Content-Type": img.headers.get("Content-Type") || "image/jpeg",
        "Cache-Control": "public, max-age=86400",
      } });
      ctx.waitUntil(cache.put(ck, res.clone()));
      return res;
    } catch (e) {
      return new Response("Unavailable", { status: 502 });
    }
  },
};
