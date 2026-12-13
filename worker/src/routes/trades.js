// GET /?range=7d|30d|90d|ytd|all&account=funded|other|all
// Reads the trade journal from Notion and returns trades plus summary stats.
import { json } from "../lib/http.js";
import { ANALYSE_FROM, readAnalyses } from "./chartAnalysis.js";
import { checkbox, date, multiSelect, number, queryDatabase, select, text, url as notionUrl } from "../lib/notion.js";
import { ACCOUNT_STATUS_DB } from "./status.js";
import { alphaId, fetchAlpha } from "../lib/alpha.js";

const RANGE_DAYS = { "7d": 7, "30d": 30, "90d": 90 };

// Start of the window, counted back from today (not from the latest trade).
// `all` returns every trade (used by the payout tracker's own start date).
export function rangeStart(range, now = new Date()) {
  if (range === "all") return new Date(0);
  if (range === "ytd") return new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  const days = RANGE_DAYS[range] ?? 30;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return start;
}

function toTrade(page) {
  const p = page.properties;
  const win = checkbox(p["Win?"]);
  const rr = number(p["RR"]) ?? 0;
  const risk = parseFloat(select(p["Risk, %"]).replace("%", ""));
  return {
    id: page.id,
    trade: text(p["Trade"]),
    date: date(p["Date & Time"]),
    session: select(p["Session"]),
    pair: select(p["Pair"]),
    setup: select(p["Setup"]),
    position: select(p["Position"]),
    marketProfile: select(p["Market profile"]),
    tradeQuality: select(p["GOOD // BAD"]),
    tradeResult: select(p["Trade Result"]),
    day: select(p["Day"]),
    confluences: multiSelect(p["Confluences"]),
    mistakes: text(p["Mistakes review"]),
    account: select(p["Account"]),
    accounts: multiSelect(p["Account(s)"]),
    win,
    disciplined: checkbox(p["Disciplined"]),
    r: win ? rr : -Math.abs(rr || 1),
    pnl: number(p["Profit"]) ?? 0,
    risk: Number.isNaN(risk) ? 0 : risk,
    notes: text(p["Notes"]),
  };
}

function buildSetupStats(trades) {
  const grouped = {};
  for (const t of trades) {
    const name = t.setup || "Uncategorized";
    const s = (grouped[name] ||= { setup: name, trades: 0, wins: 0, losses: 0, totalR: 0, totalPnl: 0 });
    s.trades++;
    if (t.win) s.wins++; else s.losses++;
    s.totalR += t.r;
    s.totalPnl += t.pnl;
  }
  return Object.values(grouped)
    .map((s) => ({
      ...s,
      winRate: Math.round((s.wins / s.trades) * 100),
      avgR: Number((s.totalR / s.trades).toFixed(2)),
      totalR: Number(s.totalR.toFixed(2)),
      totalPnl: Number(s.totalPnl.toFixed(2)),
    }))
    .sort((a, b) => b.totalR - a.totalR || b.winRate - a.winRate);
}

function buildInsights(trades) {
  if (!trades.length) return [];
  const notes = trades.map((t) => t.notes.toLowerCase()).join(" ");
  const insights = [];
  if (notes.includes("niet gedisciplineerd") || notes.includes("discipline")) {
    insights.push({ type: "psychology", title: "Discipline needs attention", message: "Your journal mentions discipline issues. Add a pre-entry checklist before every trade." });
  }
  if (notes.includes("profit") || notes.includes("winst")) {
    insights.push({ type: "execution", title: "Profit management theme detected", message: "Several notes mention profit management. Consider rules for partials, break-even, and max giveback." });
  }
  if (notes.includes("vertrouwen")) {
    insights.push({ type: "confidence", title: "Trust in system", message: "Your notes mention needing more confidence in your system. Review A+ setups before session start." });
  }
  if (!insights.length) {
    insights.push({ type: "review", title: "Review recent losing trades", message: "Use the two most recent losses to identify one execution mistake to remove next session." });
  }
  return insights;
}

// Which journal tags are funded accounts, and from when, comes from the Account Status
// database (Type = Funded + Journal Tag + Start Date), the same source the risk card uses.
// A tag before its account's start date is an evaluation, so it never counts as funded.
async function loadFundedTags(env) {
  try {
    const rows = await queryDatabase(env, ACCOUNT_STATUS_DB);
    return rows
      .map((r) => ({ type: select(r.properties["Type"]), tag: text(r.properties["Journal Tag"]).trim(), start: date(r.properties["Start Date"]), status: text(r.properties["Status"]), link: alphaId(notionUrl(r.properties["Public Stats Link"])) }))
      .filter((a) => a.type === "Funded" && a.tag && a.start);
  } catch {
    return null; // Account Status unreachable: fall back to the old Account field alone
  }
}

// The funded account's own P&L for the window, net of fees, straight from Alpha.
async function alphaPnl(fundedTags, start, now) {
  const acc = (fundedTags || []).filter((a) => a.link && !/^\s*(breach|passed)/i.test(a.status || ""))
    .sort((a, b) => new Date(b.start) - new Date(a.start))[0];
  if (!acc) return null;
  try {
    const m = (await fetchAlpha(acc.link)).account_metrics || {};
    const from = start.toISOString().slice(0, 10);
    const days = (m.day_wise_data?.day_stats || [])
      .map((d) => ({ day: String(d.date).slice(0, 10), net: Number(d.pnl || 0) - Number(d.commission || 0) - Number(d.fee || 0) }))
      .filter((d) => d.day >= from && d.day <= now.toISOString().slice(0, 10));
    return {
      account: acc.tag,
      netPnl: Math.round(days.reduce((s, d) => s + d.net, 0) * 100) / 100,
      tradingDays: days.length,
      wins: days.filter((d) => d.net > 0).length,
      losses: days.filter((d) => d.net < 0).length,
    };
  } catch {
    return null;
  }
}

const startMs = (start) => new Date(start.length === 10 ? `${start}T00:00:00Z` : start).getTime();

function isFundedTrade(trade, fundedTags) {
  if (trade.accounts?.length) {
    if (!fundedTags) return trade.account === "Funded";
    const at = new Date(trade.date).getTime();
    return trade.accounts.some((tag) => fundedTags.some((a) => a.tag === tag && at >= startMs(a.start)));
  }
  // Older trades carry no Account(s) tag: they only have the legacy Account field.
  return trade.account === "Funded";
}

function matchesAccount(trade, account, fundedTags) {
  if (account === "funded") return isFundedTrade(trade, fundedTags);
  if (account === "other") return !isFundedTrade(trade, fundedTags);
  return true;
}

// Every journal trade with its chart annotations, newest first (used by /chat too).
export async function loadAllTrades(env) {
  const pages = await queryDatabase(env, env.NOTION_DATABASE_ID, {
    sorts: [{ property: "Date & Time", direction: "descending" }],
  });
  const analyses = await readAnalyses(env);
  return pages
    .map((page) => ({ ...toTrade(page), chart: analyses[page.id]?.annotations?.length && (date(page.properties["Date & Time"]) || "") >= ANALYSE_FROM ? analyses[page.id] : null }))
    .filter((t) => t.date);
}

export async function handleTrades(url, env) {
  const range = url.searchParams.get("range") || "30d";
  const account = url.searchParams.get("account") || "all";

  let pages;
  try {
    pages = await queryDatabase(env, env.NOTION_DATABASE_ID, {
      sorts: [{ property: "Date & Time", direction: "descending" }],
    });
  } catch (err) {
    return json({ success: false, message: err.message, notionError: err.detail }, 502);
  }

  const fundedTags = account === "all" ? null : await loadFundedTags(env);
  const now = new Date();
  const start = rangeStart(range, now);
  const analyses = await readAnalyses(env);
  const trades = pages
    .map((page) => ({ ...toTrade(page), chart: analyses[page.id]?.annotations?.length && (date(page.properties["Date & Time"]) || "") >= ANALYSE_FROM ? analyses[page.id] : null }))
    .filter((t) => t.date && matchesAccount(t, account, fundedTags))
    .filter((t) => {
      const d = new Date(t.date);
      return d >= start && d <= now;
    });

  const wins = trades.filter((t) => t.win).length;
  const totalR = trades.reduce((s, t) => s + t.r, 0);
  const netProfit = trades.reduce((s, t) => s + t.pnl, 0);
  const setupStats = buildSetupStats(trades);
  const alpha = account === "funded" ? await alphaPnl(fundedTags, start, now) : null;

  return json({
    success: true,
    range,
    account,
    from: start.toISOString(),
    to: now.toISOString(),
    count: trades.length,
    wins,
    losses: trades.length - wins,
    winRate: trades.length ? Math.round((wins / trades.length) * 100) : 0,
    totalR: Number(totalR.toFixed(2)),
    avgR: trades.length ? Number((totalR / trades.length).toFixed(2)) : 0,
    netProfit: Number(netProfit.toFixed(2)),
    alpha,
    bestSetup: setupStats[0] || null,
    setupStats,
    insights: buildInsights(trades),
    trades,
  });
}
