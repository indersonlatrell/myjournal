// Site password. Every route except /analyze* (which has its own ANALYZE_TOKEN) needs
// `Authorization: Bearer <encodeURIComponent(password)>`. The password is the Worker
// secret SITE_PASSWORD. With no secret set, every request is refused.
//
// Wrong attempts are counted per IP in KV; after MAX_FAILS within the window the IP
// gets 429 until it expires. KV is eventually consistent, so this slows guessing
// down rather than stopping it completely.
const MAX_FAILS = 10;
const WINDOW_SECONDS = 15 * 60;

const digest = (value) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));

function readPassword(request) {
  const match = /^Bearer (.{1,400})$/.exec(request.headers.get("Authorization") || "");
  if (!match) return null;
  try { return decodeURIComponent(match[1]); } catch { return null; }
}

// Returns null when allowed, otherwise { status, message }.
export async function checkAuth(request, env) {
  if (!env.SITE_PASSWORD) return { status: 401, message: "Unauthorized" };
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const failKey = "authfail:" + ip;
  const fails = Number(await env.ANALYSIS.get(failKey)) || 0;
  if (fails >= MAX_FAILS) return { status: 429, message: "Too many attempts. Try again later." };

  const given = readPassword(request);
  if (given !== null) {
    const [a, b] = await Promise.all([digest(given), digest(env.SITE_PASSWORD)]);
    if (crypto.subtle.timingSafeEqual(a, b)) return null;
    await env.ANALYSIS.put(failKey, String(fails + 1), { expirationTtl: WINDOW_SECONDS });
  }
  return { status: 401, message: "Unauthorized" };
}
