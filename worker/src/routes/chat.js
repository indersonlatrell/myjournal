// POST /chat { question, history?, view?, trades? } — answers questions about the journal with Groq.
// The Worker reads the whole journal itself, so answers don't depend on the dashboard's
// account toggle or date range; `trades` from the app is only a fallback if Notion fails.
// `history` is the earlier turns of the conversation, so follow-up questions work.
import { json } from "../lib/http.js";
import { loadAllTrades } from "./trades.js";

const GROQ = "https://api.groq.com/openai/v1";

// Preferred models, best first. Groq retires models over time, so the Worker
// asks Groq which models this key can use and takes the first match.
const PREFERRED_MODELS = [
  "openai/gpt-oss-120b",
  "llama-3.3-70b-versatile",
  "meta-llama/llama-4-maverick-17b-128e-instruct",
  "openai/gpt-oss-20b",
  "llama-3.1-8b-instant",
];
// Models that only do speech, safety checks, etc., never chat answers.
const NON_CHAT = /whisper|tts|guard|playai|orpheus|prompt-guard|distil/i;
const MODEL_CACHE_MS = 6 * 60 * 60 * 1000;

let cachedModels = null; // { ids: [best first], at } kept per Worker isolate

// The chat models this key can use, best first.
async function chatModels(apiKey) {
  if (cachedModels && Date.now() - cachedModels.at < MODEL_CACHE_MS) return cachedModels.ids;
  const res = await fetch(`${GROQ}/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || `Groq models returned ${res.status}`);
  const available = (data?.data || []).filter((m) => m.active !== false).map((m) => m.id);
  const ids = PREFERRED_MODELS.filter((m) => available.includes(m));
  if (!ids.length) ids.push(...available.filter((m) => !NON_CHAT.test(m)).slice(0, 1));
  if (!ids.length) throw new Error("No chat model is available for this Groq key");
  cachedModels = { ids, at: Date.now() };
  return ids;
}
const pickModel = async (apiKey) => (await chatModels(apiKey))[0];
// Next model when the first is at its rate limit (each model has its own limit).
const fallbackModel = async (apiKey, current) => (await chatModels(apiKey)).find((m) => m !== current) || null;

// The trader logs times in his own timezone (the offset is in the Notion date), so the
// date part of the logged time is the day he means when he asks about "Monday" or "this week".
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const localDay = (iso) => String(iso).slice(0, 10);
const weekdayOf = (day) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()];
function weekStart(day) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
function weeksBack(today, n) {
  const d = new Date(`${weekStart(today)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 7 * (n - 1));
  return d.toISOString().slice(0, 10);
}
function daysBack(today, n) {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
// One entry per account a trade was taken on.
const perAccount = (trades) => trades.flatMap((t) =>
  ((t.accounts?.length ? t.accounts : [t.account || "no account"])).map((acc) => ({ ...t, acc })));
const money = (n) => `${n < 0 ? "-" : ""}$${Math.abs(Math.round(n))}`;

// Totals the model would otherwise add up itself (and get wrong).
function totals(trades, keyOf) {
  const map = new Map();
  for (const t of trades) {
    const k = keyOf(t);
    const v = map.get(k) || { trades: 0, wins: 0, pnl: 0, r: 0 };
    v.trades++;
    v.wins += t.win ? 1 : 0;
    v.pnl += t.pnl || 0;
    v.r += t.r || 0;
    map.set(k, v);
  }
  return [...map].sort((x, y) => y[0].localeCompare(x[0]))
    .map(([k, v]) => `${k}: ${v.trades} trade(s), ${v.wins} win(s), ${money(v.pnl)}, ${v.r.toFixed(2)}R`).join("\n");
}

// Groq's free tier allows 8,000 tokens per minute, prompt and answer together, so each
// trade is one short line and only the most recent ones are listed in full.
const MAX_TRADE_LINES = 30;
const WEEKS = 12;
const clip = (v, n) => (v && String(v).length > n ? `${String(v).slice(0, n)}…` : v || "");

function tradeLine(t) {
  const day = localDay(t.date);
  const parts = [
    `${day} ${weekdayOf(day)}${t.date.length > 10 ? ` ${t.date.slice(11, 16)}` : ""}`,
    (t.accounts?.length ? t.accounts : [t.account]).filter(Boolean).join("+") || "-",
    t.session || "-",
    t.setup || "-",
    `${t.win ? "win" : "loss"} ${Number(t.r || 0).toFixed(1)}R ${money(t.pnl || 0)}`,
  ];
  if (t.tradeQuality) parts.push(t.tradeQuality);
  if (t.confluences?.length) parts.push(`conf: ${t.confluences.join(", ")}`);
  if (t.chart?.annotations?.length) parts.push(`labels: ${clip(t.chart.annotations.join(", "), 80)}`);
  if (t.mistakes) parts.push(`mistakes: ${clip(t.mistakes, 60)}`);
  return parts.join(" | ");
}

function systemPrompt(trades, view, today, lines = MAX_TRADE_LINES) {
  const recent = trades.slice(0, lines);
  const viewLine = view ? `The dashboard currently shows: ${view}. Answer about all his trades unless he asks about that view.\n` : "";
  return `You are a trading analyst for Latrell, a futures trader (NQ/ES) on prop-firm accounts. Answer questions about his own journal, concisely and with specific numbers. At most 5 sentences unless he asks for a list. Only analyse his data, no generic advice. Write plain text: no Markdown, no ** or #.

Today is ${today} (${weekdayOf(today)}). Days are his own local dates. A week runs Monday to Sunday; "this week" is the week starting ${weekStart(today)}. When a question names a period, take the trades whose day falls inside it and use the totals below instead of adding up yourself. Never mention a day that is not in the totals; say so plainly when a period has no trades.
Trade lines read: day time | accounts (one trade can count on two accounts) | session | setup | result R P&L | quality | confluences | labels (his own chart annotations) | mistakes.
${viewLine}
Totals per month, all ${trades.length} trades:
${totals(trades, (t) => localDay(t.date).slice(0, 7))}

Totals per week (week starting Monday), last ${WEEKS} weeks:
${totals(trades.filter((t) => weekStart(localDay(t.date)) >= weeksBack(today, WEEKS)), (t) => weekStart(localDay(t.date)))}

Totals per account per day, last 14 days (a trade on two accounts counts for each):
${totals(perAccount(trades.filter((t) => localDay(t.date) >= daysBack(today, 14))), (t) => `${localDay(t.date)} ${t.acc}`)}

Totals per day (days without trades are left out, so they had none):
${totals(recent, (t) => `${localDay(t.date)} ${weekdayOf(localDay(t.date))}`)}

The ${recent.length} most recent trades, newest first:
${recent.map(tradeLine).join("\n")}`;
}

async function complete(apiKey, model, messages, maxTokens = 1000) {
  const res = await fetch(`${GROQ}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      max_completion_tokens: maxTokens,
      messages,
      // Reasoning models spend tokens thinking; keep that short for quick answers.
      ...(model.includes("gpt-oss") ? { reasoning_effort: "medium" } : {}),
    }),
  });
  const data = await res.json().catch(() => null);
  return { res, data, reply: data?.choices?.[0]?.message?.content?.trim() };
}

export async function handleChat(request, env) {
  if (request.method !== "POST") return json({ success: false, message: "Use POST" }, 405);
  // Trim so a key pasted with a trailing space or newline still works.
  const apiKey = String(env.GROQ_API_KEY || "").trim();
  if (!apiKey) return json({ success: false, message: "GROQ_API_KEY is not set on the Worker" }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ success: false, message: "Request body must be JSON" }, 400);
  }
  const question = String(body?.question || "").trim();
  if (!question) return json({ success: false, message: "Missing question" }, 400);

  // The dashboard's one-line insights ask about the trades on screen: those come from the
  // app and stay short, so three of them on page load don't use up Groq's per-minute limit.
  const insight = body.insight === true;
  const sent = Array.isArray(body.trades) ? body.trades.filter((t) => t?.date) : [];
  let trades = sent;
  if (!insight) {
    try {
      trades = await loadAllTrades(env);
    } catch {
      trades = sent;
    }
  }
  // The trader's own timezone (Brazil): his logged dates and "today" use it.
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const history = (!insight && Array.isArray(body.history) ? body.history : []).slice(-6)
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.text === "string")
    .map((m) => ({ role: m.role, content: m.text.slice(0, 800) }));
  const messages = [
    { role: "system", content: systemPrompt(trades, insight ? "" : String(body.view || "").slice(0, 200), today, insight ? 15 : MAX_TRADE_LINES) },
    ...history,
    { role: "user", content: question },
  ];

  try {
    let model = await pickModel(apiKey);
    let { res, data, reply } = await complete(apiKey, model, messages, insight ? 400 : 1000);

    // The cached model may have been retired since; pick again once.
    if (res.status === 404 || data?.error?.code === "model_not_found" || data?.error?.code === "model_decommissioned") {
      cachedModels = null;
      model = await pickModel(apiKey);
      ({ res, data, reply } = await complete(apiKey, model, messages, insight ? 400 : 1000));
    }

    // Groq's free tier allows 8,000 tokens per minute per model; one question uses about half.
    // A short wait is retried on the same model; a longer one goes to the fallback model,
    // which has its own limit.
    if (res.status === 429) {
      const wait = Number(data?.error?.message?.match(/try again in ([\d.]+)s/)?.[1]);
      if (wait > 0 && wait <= 8) {
        await new Promise((r) => setTimeout(r, wait * 1000 + 300));
        ({ res, data, reply } = await complete(apiKey, model, messages, insight ? 400 : 1000));
      }
      const next = res.status === 429 ? await fallbackModel(apiKey, model) : null;
      if (next) {
        model = next;
        ({ res, data, reply } = await complete(apiKey, model, messages, insight ? 400 : 1000));
      }
      if (res.status === 429) {
        return json({ success: false, busy: true, message: "The AI is busy (free-tier limit). Ask again in a minute.", model }, 429);
      }
    }

    if (!res.ok || !reply) {
      // Report the real reason instead of a placeholder that looks like an answer.
      let reason = data?.error?.message || `Groq returned ${res.status}`;
      if (res.status === 401 && !apiKey.startsWith("gsk_")) {
        reason += ". The stored GROQ_API_KEY doesn't look like a Groq key (they start with gsk_).";
      }
      console.error("groq_error", res.status, model, reason);
      return json({ success: false, message: reason, model }, 502);
    }
    return json({ success: true, reply, model });
  } catch (err) {
    console.error("groq_failed", err.message);
    return json({ success: false, message: err.message }, 502);
  }
}
