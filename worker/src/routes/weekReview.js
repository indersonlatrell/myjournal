import { loadAllTrades } from "./trades.js";

const isoDay = (date) => date.toISOString().slice(0, 10);
const addDays = (week, days) => {
  const d = new Date(week + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return isoDay(d);
};
function validWeek(week) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week || "")) return false;
  const d = new Date(week + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && isoDay(d) === week && d.getUTCDay() === 1;
}

async function weekStats(env, week) {
  const end = addDays(week, 6);
  const trades = (await loadAllTrades(env)).filter((t) => t.date.slice(0, 10) >= week && t.date.slice(0, 10) <= end);
  return {
    trades: trades.length,
    wins: trades.filter((t) => t.win).length,
    netProfit: Math.round(trades.reduce((s, t) => s + t.pnl, 0) * 100) / 100,
    totalR: Math.round(trades.reduce((s, t) => s + t.r, 0) * 100) / 100,
  };
}

const fieldNames = new Set(["story","worked","failed","recurring","focus","tradeType","market","daytime","entryEarly","entryLate","tpEarly","tpLate","stops","riskReward","risk","missed","deviation"]);

export function reviewHeaders(request, env) {
  const headers = { "Cache-Control": "private, no-store", "Vary": "Origin" };
  const origin = request.headers.get("Origin");
  if (origin && origin === env.REFLECTION_ORIGIN && origin !== "null") {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, X-Reflection-Key";
    headers["Access-Control-Allow-Methods"] = "GET, PUT, OPTIONS";
  }
  return headers;
}

async function parseEntry(request) {
  if (!request.headers.get("Content-Type")?.startsWith("application/json") || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 420000) { await reader.cancel(); return null; }
    body += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(body + decoder.decode()); } catch { return null; }
}

export async function handleWeekReview(request, env) {
  const headers = reviewHeaders(request, env);
  const reply = (status, obj = {}) => Response.json(obj, { status, headers });
  if (!headers["Access-Control-Allow-Origin"]) return reply(403);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  const secret = env.REFLECTION_OWNER_KEY;
  if (!env.REFLECTIONS_DB || !/^[a-f0-9]{64}$/.test(secret ?? "") || secret === env.SITE_PASSWORD) return reply(503);
  const key = request.headers.get("X-Reflection-Key") || "";
  if (!/^[a-f0-9]{64}$/.test(key)) return reply(403);
  const encode = new TextEncoder();
  if (!crypto.subtle.timingSafeEqual(encode.encode(key), encode.encode(secret))) return reply(403);
  const week = new URL(request.url).searchParams.get("week");
  if (!validWeek(week)) return reply(400);
  try {
    const db = env.REFLECTIONS_DB;
    if (request.method === "GET") {
      const row = await db.prepare("SELECT fields,rating,revision FROM weekly_reviews WHERE week=?").bind(week).first();
      const stats = await weekStats(env, week).catch(() => null);
      return reply(200, { fields: row ? JSON.parse(row.fields) : {}, rating: row?.rating ?? null, revision: row?.revision ?? 0, stats });
    }
    if (request.method !== "PUT") return reply(405);
    const { fields, rating, revision } = await parseEntry(request) || {};
    if (!fields || typeof fields !== "object" || Array.isArray(fields) ||
        !Object.entries(fields).every(([key, value]) => fieldNames.has(key) && typeof value === "string" && value.length <= 4000) ||
        !(rating === null || Number.isInteger(rating) && rating >= 1 && rating <= 10) ||
        !(rating || Object.values(fields).some(v => v.trim())) || !Number.isSafeInteger(revision) || revision < 0) return reply(400);
    const args = [JSON.stringify(fields), rating, week];
    const sql = revision === 0
      ? "INSERT INTO weekly_reviews(fields,rating,week,revision) VALUES(?,?,?,1) ON CONFLICT(week) DO NOTHING"
      : "UPDATE weekly_reviews SET fields=?,rating=?,revision=revision+1 WHERE week=? AND revision=?";
    if (revision) args.push(revision);
    const result = await db.prepare(sql).bind(...args).run();
    return result.meta.changes ? reply(200, { revision: revision + 1 }) : reply(409);
  } catch { return reply(503); }
}
