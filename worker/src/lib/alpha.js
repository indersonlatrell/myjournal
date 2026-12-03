// Alpha Futures public account stats. When the trader shares an account
// ("public-account-stats/<id>" link), Alpha serves its figures without a login at
// backend.alpha-futures.com. Those figures are the firm's own: real balance with fees,
// every fill (also ones not logged in the journal) and Alpha's count toward the payout rules.

const API = "https://backend.alpha-futures.com/v2/accounts/";
const round = (n) => Math.round(n * 100) / 100;

export function alphaId(link) {
  return String(link || "").match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] || null;
}

// Alpha lists every fill. One trade idea is often several entries (scaling in, adjusting
// size), so fills that follow each other within IDEA_GAP of the previous close count as one trade.
const IDEA_GAP = 30 * 60 * 1000;
function groupIdeas(fills) {
  const sorted = [...fills].sort((a, b) => new Date(a.open_time) - new Date(b.open_time));
  const ideas = [];
  let end = -Infinity;
  for (const f of sorted) {
    const open = new Date(f.open_time).getTime();
    const close = new Date(f.close_time || f.open_time).getTime();
    if (open - end > IDEA_GAP) ideas.push({ day: String(f.trade_date || f.date).slice(0, 10), fills: 0 });
    ideas[ideas.length - 1].fills++;
    end = Math.max(end, close);
  }
  return ideas;
}

export async function fetchAlpha(id) {
  const res = await fetch(`${API}${id}/`, {
    headers: { Accept: "application/json", "User-Agent": "myjournal" },
    cf: { cacheTtl: 60 },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body?.success || !body.data) throw new Error(`Alpha stats ${res.status}`);
  return body.data;
}

// Account figures from Alpha's data, in the same shape computeAccount returns.
// `rules` are the row's own settings (own daily loss limit, winning-day minimum);
// `journal` are the journal trades carrying this account's tag, to spot days missing there.
export function fromAlpha(data, { startingBalance, rules = {}, journal = [], tradingDay, now = new Date() }) {
  const m = data.account_metrics || {};
  const calc = m.calculated_data || {};
  const obj = m.program_objectives || {};
  const start = Number(calc.starting_balance) || startingBalance;
  const balance = Number(data.account_balance_equity?.balance ?? calc.current_balance ?? start);
  const floor = Number(obj.max_loss_target) > 0 ? Number(obj.max_loss_target) : start - (rules.maxDrawdown || 0);

  // Net P&L per trading day (fees included), the way Alpha's balance counts it.
  const days = (m.day_wise_data?.day_stats || []).map((d) => ({
    day: String(d.date).slice(0, 10),
    net: round(Number(d.pnl || 0) - Number(d.commission || 0) - Number(d.fee || 0)),
  }));
  const fills = Array.isArray(m.data) ? m.data : [];
  const ideas = groupIdeas(fills);
  const ideasPerDay = new Map();
  for (const i of ideas) ideasPerDay.set(i.day, (ideasPerDay.get(i.day) || 0) + 1);

  const profit = balance - start;
  const bestDay = Math.max(0, ...days.map((d) => d.net));
  const limit = rules.consistencyLimit > 0 ? rules.consistencyLimit : Number(obj.maximum_consistency) || 50;
  const share = profit > 0 ? Math.round((bestDay / profit) * 100) : null;
  const consistencyMet = share !== null && share <= limit;
  // Only funded accounts have a winning-days payout rule; an evaluation's trading_days_target means something else.
  const need = rules.payoutWinningDays > 0 ? rules.payoutWinningDays
    : calc.remaining_winning_days != null ? Number(obj.trading_days_target) || null : null;
  const winningDays = need && calc.remaining_winning_days != null
    ? Math.max(0, need - Number(calc.remaining_winning_days))
    : rules.winningDayMin > 0 ? days.filter((d) => d.net >= rules.winningDayMin).length : null;
  const todayKey = tradingDay(now);
  const today = days.find((d) => d.day === todayKey)?.net || 0;

  const journalDays = new Set(journal.map((t) => tradingDay(t.date)));
  const unjournaled = days.filter((d) => !journalDays.has(d.day)).sort((x, y) => x.day.localeCompare(y.day))
    .map((d) => ({ day: d.day, pnl: d.net, trades: ideasPerDay.get(d.day) || 0 }));

  return {
    source: "alpha",
    balance: round(balance),
    currentProfit: round(profit),
    breachFloorEquity: round(floor),
    distanceToBreach: round(balance - floor),
    tradingDays: days.length,
    trades: ideas.length,
    fills: fills.length || Number(calc.total_trades) || 0,
    journalTrades: journal.length,
    bestDayShare: share,
    consistencyLimit: limit,
    consistencyMet,
    winningDays,
    payoutWinningDays: need,
    winningDayMin: rules.winningDayMin > 0 ? rules.winningDayMin : null,
    todayPnl: round(today),
    dailyLossRemaining: rules.dailyLossLimit > 0 ? round(rules.dailyLossLimit + Math.min(0, today)) : null,
    // Alpha's own daily loss limit, when the account has one (an evaluation reports an equity level here instead).
    firmDailyLossRemaining: Number(obj.max_daily_loss_target) > 0 && Number(obj.max_daily_loss_target) < start / 2
      ? round(Number(obj.remaining_daily_max_loss)) : null,
    payoutReady: need ? winningDays >= need && consistencyMet : null,
    unjournaled,
    breached: Boolean(data.breached_at) || data.is_active === false,
    consistency:
      share === null ? `${limit}% rule: no profit yet · ${days.length} trading day(s)`
      : `${limit}% rule: best day is ${share}% of profit (${consistencyMet ? "met" : "not met"}) · ${days.length} trading day(s)`,
  };
}
