// GET /status — the trader's prop-firm accounts, from the "Account Status" Notion database.
//
// A row is tracked live when it has Starting Balance, Max Drawdown and Start Date and its
// Status doesn't start with "Breached" or "Passed". Its figures are then computed from the trades in the
// trade journal since Start Date that carry its Journal Tag in "Account(s)" (rows without a
// tag fall back to Account = "Funded"), so they never go stale: balance, current profit,
// trailing breach floor, distance to breach and the 50% consistency rule. When the row lists
// Sessions, trades logged in another session are flagged.
//
// A row with a Public Stats Link (Alpha's shared account page) takes its figures from Alpha
// instead: real balance with fees, every fill, and Alpha's own payout-rule count. Journal
// trades are still read, to flag off-session trades and days Alpha has but the journal lacks.
// If Alpha can't be reached, the row falls back to the journal maths.
//
// Type marks a row as an Evaluation (a challenge with a pass target) or Funded.
//
// Response: { accounts: [...live accounts, evaluations included, oldest start first],
// account: the funded account — the first live one that isn't an evaluation, or else the
// newest non-evaluation row, so a breached funded account still shows as breached. The
// payout tracker reads only `account`, so evaluations never count as funded }.
import { json } from "../lib/http.js";
import { checkbox, date, multiSelect, number, queryDatabase, select, text, url } from "../lib/notion.js";
import { alphaId, fetchAlpha, fromAlpha } from "../lib/alpha.js";

export const ACCOUNT_STATUS_DB = "dca09b8e1f2b402fbaab5a01be912356";
const NY = "America/New_York";

// CME trading day of a trade: the session opens at 18:00 New York time, so an evening
// (Asia) trade belongs to the next day. Same as shifting New York time by six hours.
function tradingDay(date) {
  return new Date(new Date(date).getTime() + 6 * 3600 * 1000).toLocaleDateString("en-CA", { timeZone: NY });
}

// Closed-trade balance path. The floor trails the highest balance by the drawdown and stops
// trailing once it reaches the starting balance (the usual prop-firm lock).
// Optional rules: consistencyLimit (% of total profit the best day may hold, default 50),
// winningDayMin + payoutWinningDays (days needed before a payout), dailyLossLimit.
export function computeAccount({ startingBalance, maxDrawdown, trades, consistencyLimit, winningDayMin, payoutWinningDays, dailyLossLimit, now = new Date() }) {
  let balance = startingBalance;
  let peak = startingBalance;
  const byDay = new Map();
  for (const t of trades) {
    balance += t.pnl;
    peak = Math.max(peak, balance);
    const day = tradingDay(t.date);
    byDay.set(day, (byDay.get(day) || 0) + t.pnl);
  }
  const floor = Math.min(peak - maxDrawdown, startingBalance);
  const profit = balance - startingBalance;
  const bestDay = Math.max(0, ...byDay.values());
  const limit = consistencyLimit > 0 ? consistencyLimit : 50;
  const share = profit > 0 ? Math.round((bestDay / profit) * 100) : null;
  const consistencyMet = share !== null && share <= limit;
  const winningDays = winningDayMin > 0 ? [...byDay.values()].filter((v) => v >= winningDayMin).length : null;
  const today = byDay.get(tradingDay(now)) || 0;
  return {
    balance: round(balance),
    currentProfit: round(profit),
    breachFloorEquity: round(floor),
    distanceToBreach: round(balance - floor),
    tradingDays: byDay.size,
    trades: trades.length,
    bestDayShare: share,
    consistencyLimit: limit,
    consistencyMet,
    winningDays,
    payoutWinningDays: payoutWinningDays > 0 ? payoutWinningDays : null,
    winningDayMin: winningDayMin > 0 ? winningDayMin : null,
    // Own or firm daily loss limit: what is left today after today's losses.
    dailyLossRemaining: dailyLossLimit > 0 ? round(dailyLossLimit + Math.min(0, today)) : null,
    payoutReady: payoutWinningDays > 0 ? winningDays >= payoutWinningDays && consistencyMet : null,
    consistency:
      share === null ? `${limit}% rule: no profit yet · ${byDay.size} trading day(s)`
      : `${limit}% rule: best day is ${share}% of profit (${share <= limit ? "met" : "not met"}) · ${byDay.size} trading day(s)`,
  };
}

const round = (n) => Math.round(n * 100) / 100;

// Journal trades from `start` on, oldest first.
async function journalSince(env, start) {
  const pages = await queryDatabase(env, env.NOTION_DATABASE_ID, {
    filter: { property: "Date & Time", date: { on_or_after: start } },
    sorts: [{ property: "Date & Time", direction: "ascending" }],
  });
  return pages
    .filter((p) => select(p.properties["Position"]) !== "No trade")
    .map((p) => ({
      name: text(p.properties["Trade"]),
      date: date(p.properties["Date & Time"]),
      pnl: number(p.properties["Profit"]) ?? 0,
      session: select(p.properties["Session"]),
      account: select(p.properties["Account"]),
      tags: multiSelect(p.properties["Account(s)"]),
    }))
    .filter((t) => t.date);
}

function fromRow(row) {
  const p = row.properties;
  return {
    id: row.id,
    account: text(p["Account"]) || null,
    login: text(p["Login"]) || null,
    status: text(p["Status"]) || null,
    balance: number(p["Balance"]),
    distanceToBreach: number(p["Distance to Breach"]),
    breachFloorEquity: number(p["Breach Floor Equity"]),
    profitTarget: number(p["Profit Target"]),
    currentProfit: number(p["Current Profit"]),
    dailyLossRemaining: number(p["Daily Loss Remaining"]),
    consistency: text(p["Consistency"]) || null,
    breachAlert: checkbox(p["Breach Alert"]),
    updated: date(p["Updated"]),
    startingBalance: number(p["Starting Balance"]),
    maxDrawdown: number(p["Max Drawdown"]),
    startDate: date(p["Start Date"]),
    journalTag: text(p["Journal Tag"]).trim() || null,
    publicStats: alphaId(url(p["Public Stats Link"])),
    sessions: multiSelect(p["Sessions"]),
    type: select(p["Type"]) || "Funded",
    rules: {
      consistencyLimit: number(p["Consistency Limit"]),
      payoutWinningDays: number(p["Payout Winning Days"]),
      winningDayMin: number(p["Winning Day Min"]),
      dailyLossLimit: number(p["Daily Loss Limit"]),
    },
    computed: false,
  };
}

// A breached account, or an evaluation marked "Passed" in Status, is finished: no longer tracked.
const isLive = (a) => a.startingBalance > 0 && a.maxDrawdown > 0 && a.startDate && !/^\s*(breach|passed)/i.test(a.status || "");
const sameDayOrLater = (tradeDate, start) => new Date(tradeDate) >= new Date(start.length === 10 ? `${start}T00:00:00Z` : start);

export async function handleStatus(env) {
  try {
    const rows = (await queryDatabase(env, ACCOUNT_STATUS_DB, {
      sorts: [{ property: "Updated", direction: "descending" }],
    })).map(fromRow);
    if (!rows.length) return json({ success: true, account: null, accounts: [] });

    const live = rows.filter(isLive).sort((a, b) => new Date(a.startDate) - new Date(b.startDate));
    if (live.length) {
      // One journal query covers every account: from the earliest start date on.
      const journal = await journalSince(env, live[0].startDate.slice(0, 10));
      const now = new Date().toISOString();
      for (const a of live) {
        const trades = journal.filter((t) =>
          sameDayOrLater(t.date, a.startDate) && (a.journalTag ? t.tags.includes(a.journalTag) : t.account === "Funded"));
        let figures = null;
        if (a.publicStats) {
          try {
            figures = fromAlpha(await fetchAlpha(a.publicStats), {
              startingBalance: a.startingBalance, rules: { ...a.rules, maxDrawdown: a.maxDrawdown }, journal: trades, tradingDay,
            });
          } catch (err) {
            a.sourceError = err.message;
          }
        }
        figures ||= { source: "journal", ...computeAccount({ startingBalance: a.startingBalance, maxDrawdown: a.maxDrawdown, trades, ...a.rules }) };
        Object.assign(a, figures, { computed: true, updated: now });
        delete a.publicStats;
        // The app warns by itself when the distance gets small; the flag marks a real breach.
        a.breachAlert = a.distanceToBreach <= 0 || Boolean(a.breached);
        if (a.breachAlert) a.status = `Breached — balance ${a.balance} reached the floor ${a.breachFloorEquity}.`;
        a.passed = a.type === "Evaluation" && a.profitTarget > 0 && a.currentProfit >= a.profitTarget;
        a.offSession = a.sessions.length
          ? trades.filter((t) => !a.sessions.includes(t.session)).map((t) => ({ name: t.name, date: t.date, session: t.session || null }))
          : [];
      }
    }
    const funded = live.find((a) => a.type !== "Evaluation") || rows.find((a) => a.type !== "Evaluation") || null;
    return json({ success: true, account: funded, accounts: live });
  } catch (err) {
    return json({ success: false, message: err.message }, err.status ? 502 : 500);
  }
}
