// Backtest trades are kept in this browser (localStorage). The two seed trades are the
// textbook MMSM examples taken from the replay screenshots; prices are read off the charts.
const KEY = "myjournal_backtest_trades";

export const SEED_TRADES = [
  {
    id: "seed-1",
    date: "2026-11-04",
    session: "NY AM",
    side: "short",
    model: "MMSM · IRL naar ERL",
    entry: 28625,
    stop: 28826.75,
    target: 27708.75,
    exit: 27708.75,
    tags: ["Daily Breaker", "Daily FVG", "PWH sweep", "H1 SMT", "PDH sweep", "M5 Breaker"],
    notes: "Daily bias short vanuit de Daily Breaker met FVG erin. H1 SMT op de PDH-sweep, entry op de retrace in de M5 Breaker. Target onder de PDL (ERL). Uit screenshot gelezen, prijzen bij benadering.",
  },
  {
    id: "seed-2",
    date: "2026-11-05",
    session: "London",
    side: "short",
    model: "MMSM · zelfde daily bias",
    entry: 28222.5,
    stop: 28272.75,
    target: 27976.25,
    exit: 27976.25,
    tags: ["Retrace in H1 FVG", "H1 SMT", "M5 Breaker", "London Low"],
    notes: "Zelfde daily bias als trade 1. Retracement in een H1 FVG, daarna SMT. Prijs raakte op de M5 een Breaker, dus geen retrace in een FVG nodig. Exit staat op het replay-moment, niet op een echte sluiting. Prijzen bij benadering uit screenshot.",
  },
];

export function loadTrades() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch { /* fall through to the seed */ }
  return SEED_TRADES;
}

export function saveTrades(trades) {
  localStorage.setItem(KEY, JSON.stringify(trades));
}

// Points are signed by direction; R is points over the planned risk (entry to stop).
export function measure(trade) {
  const dir = trade.side === "long" ? 1 : -1;
  const risk = Math.abs(trade.entry - trade.stop);
  const points = (trade.exit - trade.entry) * dir;
  const r = risk > 0 ? points / risk : 0;
  const planned = trade.target != null && risk > 0 ? ((trade.target - trade.entry) * dir) / risk : null;
  return { risk, points, r, planned, win: points > 0 };
}

export function summarise(trades) {
  const rows = trades.map(measure);
  const n = rows.length;
  const wins = rows.filter((m) => m.win).length;
  const totalR = rows.reduce((s, m) => s + m.r, 0);
  const totalPoints = rows.reduce((s, m) => s + m.points, 0);
  return {
    n,
    wins,
    losses: n - wins,
    winRate: n ? Math.round((wins / n) * 100) : 0,
    totalR,
    avgR: n ? totalR / n : 0,
    totalPoints,
  };
}
