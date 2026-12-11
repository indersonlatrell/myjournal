// A dedicated database and 256-bit owner key are required. Never reuse ANALYZE_TOKEN.
const fields = ["market", "execution", "feeling", "lesson"];
const digest = value => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));

export async function handleReflections(request, env) {
  const origin = request.headers.get("Origin");
  const headers = { "Cache-Control": "private, no-store", "Vary": "Origin" };
  const reply = (status, data) => Response.json(data, { status, headers });
  if (origin !== env.REFLECTION_ORIGIN || !origin) return reply(403, {});
  headers["Access-Control-Allow-Origin"] = origin;
  headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
  headers["Access-Control-Allow-Methods"] = "GET, PUT, OPTIONS";
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (!env.REFLECTIONS_DB || !/^[a-f0-9]{64}$/.test(env.REFLECTION_OWNER_KEY ?? "")) return reply(503, {});
  const match = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization") || "");
  if (!match) return reply(401, {});
  const [actual, expected] = await Promise.all([digest(match[1]), digest(env.REFLECTION_OWNER_KEY)]);
  if (!crypto.subtle.timingSafeEqual(actual, expected)) return reply(403, {});
  const week = new URL(request.url).searchParams.get("week") || "";
  const date = new Date(week + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || date.getUTCDay() !== 1 || !date.toISOString().startsWith(week)) return reply(400, {});
  try {
    if (request.method === "GET") {
      const row = await env.REFLECTIONS_DB.prepare("SELECT entry, revision FROM reflections WHERE week = ?").bind(week).first();
      return reply(200, row ? { entry: JSON.parse(row.entry), revision: row.revision } : { entry: null, revision: 0 });
    }
    if (request.method !== "PUT") return reply(405, {});
    if (!request.headers.get("Content-Type")?.startsWith("application/json") || !request.body) return reply(400, {});
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let size = 0, body = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 100000) { await reader.cancel(); return reply(413, {}); }
      body += decoder.decode(value, { stream: true });
    }
    let payload;
    try { payload = JSON.parse(body + decoder.decode()); } catch { return reply(400, {}); }
    const { entry, revision } = payload || {};
    if (!Number.isSafeInteger(revision) || revision < 0 || !entry || Object.keys(entry).length !== fields.length ||
        !fields.every(key => typeof entry[key] === "string" && entry[key].length <= 4000) ||
        !fields.some(key => entry[key].trim())) return reply(400, {});
    const sql = revision === 0
      ? "INSERT INTO reflections (entry,week,revision) VALUES (?,?,1) ON CONFLICT DO NOTHING"
      : "UPDATE reflections SET entry=?, revision=revision+1 WHERE week=? AND revision=?";
    const args = [JSON.stringify(entry), week];
    if (revision) args.push(revision);
    const result = await env.REFLECTIONS_DB.prepare(sql).bind(...args).run();
    return result.meta.changes ? reply(200, { revision: revision + 1 }) : reply(409, {});
  } catch { return reply(503, {}); }
}
