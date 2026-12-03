import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { LineChart, Line, ResponsiveContainer, YAxis } from "recharts";
import {
  RefreshCw, CheckCircle2, XCircle, MinusCircle, Circle, Loader2,
  Radio, Clock, TrendingUp, TrendingDown, AlertTriangle, Sparkles, Landmark,
  Bell, BellOff, Search, X, ArrowUp, ArrowDown, Minus, StickyNote,
} from "lucide-react";
import { fetchQuote, searchSymbols, acquireCredits, formatPrice } from "@/src/features/terminal/lib/twelveData";
import { WATCHLIST, fetchFutures } from "@/src/features/terminal/lib/futures";
import { PositionSizer } from "@/src/features/terminal/PositionSizer";
import { RiCalculatorLine } from "@remixicon/react";
import { evaluateScenario, trendOf } from "@/src/features/terminal/lib/marketStructure";
import { GRID_COLS, GRID_ROWS, WORLD_DOTS, SESSION_CITIES } from "@/src/features/terminal/lib/worldMap";
import { useFnStatus } from "@/src/features/account/RiskGauge";
import { isBreached } from "@/src/features/account/accountStatus";

import { WORKER_URL } from "@/src/config";
const AI_BIAS_KEY = "myjournal_terminal_ai_bias";
const NOTES_KEY = "myjournal_terminal_notes";
const ALERTS_ENABLED_KEY = "myjournal_terminal_alerts_enabled";

// NQ/ES quotes and candles come from the Worker's /futures route (cached 60s there),
// so a 2-minute poll keeps prices fresh without hammering the upstream feed.
const FUTURES_INTERVAL_MS = 2 * 60 * 1000;
const SQUAWK_INTERVAL_MS = 5 * 60 * 1000;
// Macro/geopolitical backdrop doesn't move minute to minute, so the AI bias
// call — and the Groq usage it costs — refreshes far less often than price.
const AI_BIAS_INTERVAL_MS = 45 * 60 * 1000;
const AI_BIAS_MAX_AGE_MS = 45 * 60 * 1000;

const STATUS_STYLES = {
  validated:   { text: "text-status-lime-text", bg: "bg-emerald-500/10", border: "border-emerald-500/30", icon: CheckCircle2, label: "VALIDATED" },
  invalidated: { text: "text-status-rose-text",    bg: "bg-rose-500/10",    border: "border-rose-500/30",    icon: XCircle,      label: "INVALIDATED" },
  pending:     { text: "text-status-yellow-text",   bg: "bg-amber-500/10",   border: "border-amber-500/30",   icon: MinusCircle,  label: "PENDING" },
  loading:     { text: "text-text-tertiary",   bg: "bg-background-tertiary-default",   border: "border-slate-800",      icon: Loader2,      label: "LOADING", spin: true },
  neutral:     { text: "text-text-secondary",   bg: "bg-slate-500/10",   border: "border-slate-500/30",   icon: Circle,       label: "NO MACRO EDGE" },
};

const BIAS_STYLES = {
  strengthening: "bg-emerald-500/20 text-status-lime-text",
  weakening:     "bg-rose-500/20 text-status-rose-text",
  neutral:       "bg-background-tertiary-default text-text-secondary",
};

const TREND_ICON = { bullish: ArrowUp, bearish: ArrowDown, ranging: Minus, insufficient: Minus };
const TREND_COLOR = {
  bullish: "text-status-lime-text", bearish: "text-status-rose-text",
  ranging: "text-text-tertiary", insufficient: "text-slate-700",
};

// Approx UTC session windows (not DST-adjusted).
const SESSIONS = [
  { name: "Sydney",   start: 21, end: 6 },
  { name: "Tokyo",    start: 0,  end: 9 },
  { name: "London",   start: 7,  end: 16 },
  { name: "New York", start: 12, end: 21 },
];

function isSessionActive(session, utcHour) {
  if (session.start < session.end) return utcHour >= session.start && utcHour < session.end;
  return utcHour >= session.start || utcHour < session.end;
}

function parseJsonLoose(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* fall through */ }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch { /* give up below */ }
  }
  return null;
}

function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    // Web Audio unavailable — skip the beep, alert still logs/notifies
  }
}

async function fetchMacroContext() {
  try {
    const res = await fetch(WORKER_URL + "macro");
    const data = await res.json();
    return data.success ? data : null;
  } catch {
    return null;
  }
}

function buildBiasPrompt(macro) {
  const macroLines = macro
    ? [
        `Risk sentiment: ${macro.sentiment || "unknown"}`,
        macro.fearGreed ? `Fear & Greed Index: ${macro.fearGreed.score}/100 (${macro.fearGreed.rating})` : null,
        usdEvents(macro).length
          ? `Upcoming USD events: ${usdEvents(macro).slice(0, 6).map((e) => `${e.name} (${e.impact || "high"} impact, ${new Date(e.timestamp).toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "America/New_York" })} ET)`).join("; ")}`
          : "No USD high- or medium-impact events flagged in the next few days.",
      ].filter(Boolean).join("\n")
    : "Macro feed unavailable right now — use your general knowledge of the current macro/rates/geopolitical backdrop.";

  return `You are a macro strategist setting higher-timeframe directional bias for a discretionary NQ/ES futures trader. Ignore any prior trade-journal instructions — this is a pure macro-analysis request, not trade analysis. Base each call ONLY on macro fundamentals, cross-asset risk sentiment, central bank / rate expectations, and geopolitical tension — NOT on any instrument's own recent price action, since that gets checked separately against your call.

Macro backdrop:
${macroLines}

Instruments (assign each a bias):
- NQ: Nasdaq-100 (US tech-heavy equity index)
- ES: S&P 500 (US broad equity index)

For each, decide "strengthening" (bullish HTF bias), "weakening" (bearish HTF bias), or "neutral" (no clear macro edge), with one reason under 18 words.

Respond with ONLY raw JSON, no markdown fences, no prose before or after, exactly this shape:
{"NQ":{"bias":"strengthening","reason":"..."},"ES":{"bias":"...","reason":"..."}}`;
}

function buildSquawkPrompt(quotes, structure, aiBias) {
  const lines = WATCHLIST.map((w) => {
    const q = quotes[w.symbol];
    const st = structure[w.symbol];
    const biasEntry = aiBias?.bias?.[w.biasKey];
    if (!q || q.error) return `${w.label}: no data`;
    const price = formatPrice(w.group, w.symbol, q.price);
    const pct = typeof q.percentChange === "number" ? q.percentChange : 0;
    const chg = (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%";
    return `${w.label} ${price} (${chg}) — AI macro bias: ${biasEntry?.bias || "neutral"}, 1H structure: ${st?.trend || "n/a"} [${st?.status || "n/a"}]`;
  }).join("\n");
  return `You are a Bloomberg-style live market squawk reporter for a discretionary trader's terminal. Ignore any prior trade-journal instructions — this is a pure market-commentary request, not trade analysis.\n\nCurrent snapshot:\n${lines}\n\nIn under 45 words, deliver one punchy, professional squawk-box line covering the most notable move(s), momentum shift, or bias validation/invalidation. No preamble, no bullet points, no markdown — just the line, as if read live on air.`;
}

// ─── Panel shell ────────────────────────────────────────────────────────
function Panel({ icon: Icon, iconColor = "text-amber-500", title, right, children, bodyClass = "p-4" }) {
  return (
    <div className="glass-panel">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-separator-border">
        <div className="flex items-center gap-2 text-[11px] font-bold text-text-secondary uppercase tracking-widest">
          <Icon size={13} className={iconColor} /> {title}
        </div>
        {right}
      </div>
      <div className={bodyClass}>{children}</div>
    </div>
  );
}

// ─── Ticker tape ─────────────────────────────────────────────────────────
function TickerTape({ quotes }) {
  const hasAnyQuote = Object.values(quotes).some((q) => q && !q.error);
  const items = WATCHLIST.map((w) => ({ ...w, q: quotes[w.symbol] }));
  const doubled = [...items, ...items];
  return (
    <div className="w-full overflow-hidden glass-panel terminal-ticker py-2">
      {hasAnyQuote ? (
        <div className="ticker-track flex gap-8 flex-nowrap">
          {doubled.map((it, i) => {
            const q = it.q;
            const up = q && !q.error && (q.percentChange ?? 0) >= 0;
            return (
              <span key={i} className="flex-shrink-0 inline-flex items-center gap-2 text-[11px] px-2 whitespace-nowrap tabular-nums">
                <span className="text-text-tertiary">{it.label}</span>
                <span className={q && !q.error ? (up ? "text-status-lime-text" : "text-status-rose-text") : "text-text-tertiary"}>
                  {q && !q.error ? formatPrice(it.group, it.symbol, q.price) : "—"}
                </span>
                {q && !q.error && (
                  <span className={up ? "text-emerald-500" : "text-rose-500"}>
                    {up ? "▲" : "▼"} {Math.abs(q.percentChange ?? 0).toFixed(2)}%
                  </span>
                )}
              </span>
            );
          })}
        </div>
      ) : (
        <div className="flex items-center justify-center gap-2 text-[11px] text-text-tertiary">
          <Loader2 size={11} className="animate-spin" /> Waiting for live feed…
        </div>
      )}
    </div>
  );
}

// ─── Command bar ────────────────────────────────────────────────────────
function CommandBar({ query, onQueryChange, onSearch, results, onSelect, loading }) {
  return (
    <div className="relative">
      <form onSubmit={onSearch} className="relative">
        <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary" />
        <input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Quick lookup — e.g. AAPL, USD/CHF"
          className="pl-7 pr-3 py-2 text-[11px] rounded bg-background-primary-default border border-border-button-default text-text-secondary placeholder-slate-600 focus:outline-none focus:border-amber-500/40 w-56"
        />
      </form>
      {loading && (
        <div className="absolute z-10 mt-1 w-56 rounded border border-border-button-default bg-background-primary-default px-3 py-2 text-[11px] text-text-tertiary">
          Searching…
        </div>
      )}
      {!loading && results.length > 0 && (
        <div className="absolute z-10 mt-1 w-72 rounded border border-border-button-default bg-background-primary-default shadow-xl overflow-hidden">
          {results.map((r) => (
            <button
              key={`${r.symbol}-${r.exchange}`}
              onClick={() => onSelect(r)}
              className="w-full text-left px-3 py-2 text-[11px] hover:bg-background-secondary-hover transition-colors border-b border-separator-border last:border-b-0"
            >
              <span className="text-text-primary font-bold">{r.symbol}</span>
              <span className="text-text-tertiary ml-2">{r.instrument_name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function LookupCard({ result, onDismiss }) {
  if (!result) return null;
  const { symbol, name, quote, error } = result;
  return (
    <div className="rounded border border-border-button-default bg-background-primary-default px-4 py-3 flex items-center justify-between text-[11px]">
      {error ? (
        <span className="text-status-rose-text">{symbol}: {error}</span>
      ) : (
        <div>
          <p className="text-text-primary font-bold text-sm">
            {symbol} <span className="text-text-tertiary font-normal text-[11px]">{name}</span>
          </p>
          <p className="text-text-secondary mt-0.5 tabular-nums">
            {quote.price}{" "}
            <span className={quote.percentChange >= 0 ? "text-status-lime-text" : "text-status-rose-text"}>
              {quote.percentChange >= 0 ? "+" : ""}{quote.percentChange.toFixed(2)}%
            </span>
          </p>
        </div>
      )}
      <button onClick={onDismiss} className="text-text-tertiary hover:text-text-secondary transition-colors">
        <X size={14} />
      </button>
    </div>
  );
}

// ─── Macro strip ────────────────────────────────────────────────────────
// USD events only: those are what move NQ/ES. Older Worker responses only carry `events`.
function usdEvents(macro) {
  const list = Array.isArray(macro?.upcoming) ? macro.upcoming : macro?.events || [];
  return list.filter((e) => e.currency === "USD");
}

// The Worker reports the calendar feed's last HTTP status; the first entry is this week's feed.
function calendarDown(macro) {
  const status = macro?.calendarStatus?.[0];
  return status != null && status !== 200 && status !== "cached" && !usdEvents(macro).length;
}

function untilLabel(ms) {
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `in ${mins}m`;
  if (mins < 24 * 60) return `in ${Math.floor(mins / 60)}h ${mins % 60}m`;
  return new Date(Date.now() + ms).toLocaleDateString("en-GB", { weekday: "short", timeZone: "America/New_York" });
}

function MacroStrip({ macro, generatedAt, loading, onRefresh, now }) {
  const nowMs = now.getTime();
  const nextEvent = usdEvents(macro).find((e) => e.timestamp >= nowMs);
  const soon = nextEvent && nextEvent.timestamp - nowMs <= 30 * 60 * 1000;
  return (
    <Panel
      icon={Landmark}
      title="Macro"
      bodyClass="px-4 py-2.5"
      right={
        <button onClick={onRefresh} className="text-text-tertiary hover:text-text-secondary transition-colors">
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-[11px]">
        {macro ? (
          <>
            <span className="text-text-secondary capitalize">{macro.sentiment || "unknown"}</span>
            {macro.fearGreed && (
              <span className="text-text-tertiary">F&amp;G {macro.fearGreed.score} · {macro.fearGreed.rating}</span>
            )}
            {nextEvent ? (
              <span className={soon ? "font-bold text-text-error-primary" : "text-text-tertiary"}>
                Next USD: {nextEvent.name}{nextEvent.impact === "medium" ? " (medium)" : ""} · {new Date(nextEvent.timestamp).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "America/New_York" })} ET · {untilLabel(nextEvent.timestamp - nowMs)}
              </span>
            ) : (
              <span className="text-text-tertiary">
                {calendarDown(macro) ? "News calendar unavailable right now" : "No USD high/medium events this week"}
              </span>
            )}
          </>
        ) : (
          <span className="text-text-tertiary">unavailable</span>
        )}
        <span className="text-text-tertiary ml-auto">
          {generatedAt ? `bias set ${new Date(generatedAt).toLocaleTimeString()}` : ""}
        </span>
      </div>
    </Panel>
  );
}

// ─── Structure ladder (D / 4H / 1H) ────────────────────────────────────
function StructureLadder({ daily, h4, h1 }) {
  const rows = [
    { label: "D", trend: daily || "insufficient" },
    { label: "4H", trend: h4 || "insufficient" },
    { label: "1H", trend: h1 || "insufficient" },
  ];
  return (
    <div className="flex items-center gap-3 text-[10px]">
      {rows.map((r) => {
        const Icon = TREND_ICON[r.trend];
        return (
          <span key={r.label} className={`flex items-center gap-1 ${TREND_COLOR[r.trend]}`}>
            <span className="text-text-tertiary">{r.label}</span>
            <Icon size={10} />
          </span>
        );
      })}
    </div>
  );
}

// ─── Scenario card ───────────────────────────────────────────────────────
function ScenarioCard({ item, quote, candles, evalResult, biasEntry, biasLoading, h4Trend, dailyTrend, note, onNoteChange }) {
  const status = evalResult?.status || "neutral";
  const s = STATUS_STYLES[status];
  const Icon = s.icon;
  const up = quote && !quote.error && (quote.percentChange ?? 0) >= 0;
  const sparkData = useMemo(
    () => (candles ? candles.slice(-40).map((c, i) => ({ i, close: c.close })) : []),
    [candles]
  );
  const sparkColor = evalResult?.trend === "bullish" ? "#34d399" : evalResult?.trend === "bearish" ? "#fb7185" : "#64748b";
  const biasValue = biasEntry?.bias || "neutral";

  return (
    <div className="glass-panel p-4 space-y-3">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-sm font-bold text-text-primary">{item.label}</p>
          <p className="text-[10px] uppercase tracking-widest text-text-tertiary">{item.name}</p>
        </div>
        <div className="text-right">
          <p className={`text-lg font-bold tabular-nums ${quote && !quote.error ? (up ? "text-status-lime-text" : "text-status-rose-text") : "text-text-tertiary"}`}>
            {quote && !quote.error ? formatPrice(item.group, item.symbol, quote.price) : "—"}
          </p>
          {quote && !quote.error && (
            <p className={`text-[11px] flex items-center justify-end gap-1 tabular-nums ${up ? "text-emerald-500" : "text-rose-500"}`}>
              {up ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
              {(quote.percentChange ?? 0) >= 0 ? "+" : ""}{(quote.percentChange ?? 0).toFixed(2)}%
            </p>
          )}
          {quote?.error && <p className="text-[10px] text-text-tertiary">no data</p>}
        </div>
      </div>

      {sparkData.length > 3 && (
        <div className="h-10 -mx-1">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={sparkData}>
              <YAxis hide domain={["dataMin", "dataMax"]} />
              <Line type="monotone" dataKey="close" stroke={sparkColor} strokeWidth={1.5} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      <StructureLadder daily={dailyTrend} h4={h4Trend} h1={evalResult?.trend} />

      <div className="rounded border border-separator-border bg-background-secondary-default px-2.5 py-2 space-y-1.5">
        <div className="flex items-center justify-between text-[10px]">
          <span className="flex items-center gap-1.5 text-text-tertiary uppercase tracking-widest">
            <Sparkles size={11} /> AI Bias
          </span>
          <span className={`px-2 py-0.5 rounded-full font-bold uppercase ${BIAS_STYLES[biasValue]}`}>
            {biasLoading && !biasEntry ? "…" : biasValue}
          </span>
        </div>
        <p className="text-[11px] text-text-secondary leading-snug">
          {biasEntry?.reason || (biasLoading ? "Reading macro backdrop…" : "No reasoning yet — refresh the macro panel above.")}
        </p>
      </div>

      <div className={`rounded border ${s.border} ${s.bg} px-2.5 py-2`}>
        <div className={`flex items-center gap-1.5 text-[11px] font-bold ${s.text}`}>
          <Icon size={12} className={s.spin ? "animate-spin" : ""} />
          {s.label}
          {evalResult?.trend && evalResult.trend !== "insufficient" && (
            <span className="text-text-tertiary font-normal normal-case ml-1">· 1H {evalResult.trend}</span>
          )}
        </div>
        {evalResult?.detail && <p className="text-[10px] text-text-tertiary mt-1 leading-snug">{evalResult.detail}</p>}
      </div>

      <div className="space-y-1">
        <span className="flex items-center gap-1.5 text-[10px] text-text-tertiary uppercase tracking-widest">
          <StickyNote size={11} /> Notes
        </span>
        <textarea
          value={note}
          onChange={(e) => onNoteChange(e.target.value)}
          placeholder="Your own read…"
          rows={2}
          className="w-full bg-background-secondary-default border border-separator-border rounded px-2 py-1.5 text-[11px] text-text-secondary placeholder-slate-600 resize-none focus:outline-none focus:border-amber-500/40"
        />
      </div>
    </div>
  );
}

// ─── World map ──────────────────────────────────────────────────────────
function WorldMap({ utcHour }) {
  return (
    <svg viewBox={`0 0 ${GRID_COLS} ${GRID_ROWS}`} className="w-full h-auto block">
      {WORLD_DOTS.map((d, i) => (
        <circle key={i} cx={d.col + 0.5} cy={d.row + 0.5} r={0.34} className="fill-slate-700" />
      ))}
      {SESSIONS.map((sess) => {
        const pos = SESSION_CITIES[sess.name];
        if (!pos) return null;
        const active = isSessionActive(sess, utcHour);
        const cx = pos.col + 0.5;
        const cy = pos.row + 0.5;
        return (
          <g key={sess.name}>
            {active && (
              <circle cx={cx} cy={cy} r={0.9} fill="#34d399" opacity={0.25}>
                <animate attributeName="r" values="0.7;1.8;0.7" dur="2.2s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.35;0.05;0.35" dur="2.2s" repeatCount="indefinite" />
              </circle>
            )}
            <circle cx={cx} cy={cy} r={0.55} fill={active ? "#34d399" : "#64748b"} stroke="#05070a" strokeWidth={0.15} />
          </g>
        );
      })}
    </svg>
  );
}

// ─── Situational awareness ─────────────────────────────────────────────────
function SituationalAwareness({ now, structure, aiBias }) {
  const utcHour = now.getUTCHours() + now.getUTCMinutes() / 60;
  const counts = { validated: 0, invalidated: 0, pending: 0 };
  Object.values(structure).forEach((s) => {
    if (s && counts[s.status] !== undefined) counts[s.status] += 1;
  });
  const activeBiasCount = Object.values(aiBias?.bias || {}).filter((b) => b?.bias && b.bias !== "neutral").length;

  return (
    <Panel icon={Clock} title="Situational Awareness">
      <div className="space-y-4">
        <div className="rounded border border-separator-border bg-background-secondary-default p-2">
          <WorldMap utcHour={utcHour} />
        </div>

        <div className="space-y-1.5">
          {SESSIONS.map((sess) => {
            const active = isSessionActive(sess, utcHour);
            return (
              <div key={sess.name} className="flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-2">
                  <span className={`w-1.5 h-1.5 rounded-full ${active ? "bg-emerald-400 animate-pulse" : "bg-slate-700"}`} />
                  <span className={active ? "text-text-primary" : "text-text-tertiary"}>{sess.name}</span>
                </span>
                <span className={active ? "text-status-lime-text" : "text-text-tertiary"}>{active ? "OPEN" : "closed"}</span>
              </div>
            );
          })}
        </div>

        <div className="pt-3 border-t border-separator-border text-[11px] text-text-secondary space-y-1">
          <p className="tabular-nums">UTC {now.toISOString().slice(11, 19)} · Local {now.toLocaleTimeString()}</p>
          <p>
            <span className="text-text-secondary font-bold">{activeBiasCount}</span> active AI bias{activeBiasCount === 1 ? "" : "es"} ·{" "}
            <span className="text-status-lime-text">{counts.validated} validated</span> ·{" "}
            <span className="text-status-rose-text">{counts.invalidated} invalidated</span> ·{" "}
            <span className="text-status-yellow-text">{counts.pending} pending</span>
          </p>
          {counts.invalidated > 0 && (
            <p className="flex items-center gap-1.5 text-status-rose-text pt-1">
              <AlertTriangle size={12} /> Structure broke against {counts.invalidated} open bias{counts.invalidated === 1 ? "" : "es"} — reassess.
            </p>
          )}
        </div>
      </div>
    </Panel>
  );
}

// ─── Alerts panel ───────────────────────────────────────────────────────
function AlertsPanel({ alerts, enabled, onToggle }) {
  return (
    <Panel
      icon={Bell}
      title="Alerts"
      right={
        <button
          onClick={onToggle}
          className={`flex items-center gap-1.5 text-[10px] px-2 py-1 rounded border transition-colors ${
            enabled ? "border-emerald-500/30 text-status-lime-text bg-emerald-500/10" : "border-separator-border text-text-tertiary hover:text-text-secondary"
          }`}
        >
          {enabled ? <Bell size={11} /> : <BellOff size={11} />} {enabled ? "On" : "Off"}
        </button>
      }
    >
      <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
        {alerts.length === 0 && (
          <p className="text-[11px] text-text-tertiary">No alerts yet — structure flips for/against your AI bias will show up here.</p>
        )}
        {alerts.map((a) => (
          <div key={a.id} className={`border-l-2 pl-2.5 py-0.5 ${a.level === "validated" ? "border-emerald-500/40" : "border-rose-500/40"}`}>
            <p className="text-[10px] text-text-tertiary">{a.time.toLocaleTimeString()}</p>
            <p className={`text-[11px] leading-snug ${a.level === "validated" ? "text-status-lime-text" : "text-status-rose-text"}`}>{a.text}</p>
          </div>
        ))}
      </div>
    </Panel>
  );
}

// ─── Squawk feed ────────────────────────────────────────────────────────
function SquawkFeed({ squawks, loading, onRefresh }) {
  return (
    <Panel
      icon={Radio}
      iconColor={loading ? "animate-pulse text-status-yellow-text" : "text-amber-500"}
      title="Live Market Squawk"
      right={
        <button onClick={onRefresh} className="text-text-tertiary hover:text-text-secondary transition-colors">
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
        </button>
      }
    >
      <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
        {squawks.length === 0 && (
          <p className="text-[11px] text-text-tertiary">{loading ? "Tuning in…" : "No squawk yet."}</p>
        )}
        {squawks.map((sq) => (
          <div key={sq.id} className="border-l-2 border-amber-500/40 pl-2.5 py-0.5">
            <p className="text-[10px] text-text-tertiary">{sq.time.toLocaleTimeString()}</p>
            <p className="text-[11px] text-text-secondary leading-snug">{sq.text}</p>
          </div>
        ))}
      </div>
    </Panel>
  );
}

// ─── Main page ──────────────────────────────────────────────────────────
// ─── FundedNext account risk (pre-trade glance) ─────────────────────────────
function AccountRiskPanel() {
  const { status, accounts, loading } = useFnStatus(WORKER_URL);

  const money = (n, d = 2) =>
    n === null || n === undefined || isNaN(Number(n))
      ? "—"
      : (Number(n) < 0 ? "-$" : "$") +
        Math.abs(Number(n)).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

  const near = (a) => Boolean(a.breachAlert) || (Number(a.distanceToBreach) > 0 && Number(a.distanceToBreach) < 500);
  const list = accounts.length ? accounts : status && !isBreached(status) ? [status] : [];
  const anyAlert = list.some(near);
  const label = (a) => {
    const [firm, rest] = (a.account || "Account").split(" — ");
    return rest && !/^[A-Z0-9]{8,}$/.test(rest) ? `${firm.replace(/ 25K| 50K/, "")} ${rest}` : firm;
  };

  return (
    <Panel
      icon={AlertTriangle}
      iconColor={anyAlert ? "text-red-500" : "text-amber-500"}
      title="Account Risk"
      right={list.length > 1 ? <span className="text-[10px] font-mono text-text-tertiary">{list.length} live</span> : list[0]?.login ? <span className="text-[10px] font-mono text-text-tertiary">#{list[0].login}</span> : null}
    >
      {loading ? (
        <div className="h-10 bg-background-secondary-default rounded animate-pulse" />
      ) : !status && !list.length ? (
        <p className="text-[11px] font-mono text-text-tertiary">Account status offline.</p>
      ) : !list.length ? (
        <p className="text-[11px] font-mono text-text-error-primary">Account breached — no active account. Add the new one in Notion to resume tracking.</p>
      ) : (
        <div className="space-y-2">
          {list.map((a) => {
            const alert = near(a);
            const off = a.offSession?.length || 0;
            return (
              <div key={a.id || a.account} className={`rounded border px-2.5 py-2 ${alert ? "bg-red-500/10 border-red-500/30" : "bg-background-secondary-default border-separator-border"}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-text-secondary truncate">{a.type === "Evaluation" ? "EVAL · " : ""}{label(a)}{a.sessions?.length ? ` · ${a.sessions.join("+")}` : ""}</span>
                  <span className={`text-sm font-bold font-mono ${alert ? "text-text-error-primary" : "text-text-primary"}`}>{money(a.distanceToBreach, 0)}</span>
                </div>
                <div className="flex justify-between text-[10px] font-mono text-text-tertiary">
                  <span>floor {money(a.breachFloorEquity, 0)}</span>
                  {a.payoutWinningDays
                    ? <span>{money(a.currentProfit, 0)} · payout days {a.winningDays ?? 0}/{a.payoutWinningDays}</span>
                    : <span>{a.type === "Evaluation" ? "pass " : ""}{money(a.currentProfit, 0)} / {money(a.profitTarget, 0)}</span>}
                </div>
                {a.dailyLossRemaining != null && (
                  <div className="flex justify-between text-[10px] font-mono text-text-tertiary">
                    <span className={a.dailyLossRemaining <= 0 ? "text-text-error-primary" : undefined}>{a.dailyLossRemaining <= 0 ? "daily loss limit reached" : `daily loss left ${money(a.dailyLossRemaining, 0)}`}</span>
                    <span>{a.bestDayShare == null ? "" : `best day ${a.bestDayShare}% (max ${a.consistencyLimit}%)`}</span>
                  </div>
                )}
                {off > 0 && <p className="text-[10px] font-mono text-text-error-primary">{off} trade(s) outside {a.sessions.join("+")}</p>}
                {a.unjournaled?.length > 0 && <p className="text-[10px] font-mono text-text-error-primary">not in journal: {a.unjournaled.map((d) => d.day.slice(5)).join(", ")}</p>}
              </div>
            );
          })}
          <p className="text-[9px] font-mono text-text-tertiary">buffer to breach{list[0].updated ? ` · synced ${new Date(list[0].updated).toLocaleTimeString()}` : ""}</p>
        </div>
      )}
    </Panel>
  );
}

export default function MarketTerminal() {
  const [aiBias, setAiBias] = useState(() => {
    try { return JSON.parse(localStorage.getItem(AI_BIAS_KEY)) || null; } catch { return null; }
  });
  const [biasLoading, setBiasLoading] = useState(false);
  const [biasError, setBiasError] = useState(null);
  const [quotes, setQuotes] = useState({});
  const [series, setSeries] = useState({});
  const [series4h, setSeries4h] = useState({});
  const [seriesDaily, setSeriesDaily] = useState({});
  const [quoteError, setQuoteError] = useState(null);
  const [lastQuoteAt, setLastQuoteAt] = useState(null);
  const [loadingQuotes, setLoadingQuotes] = useState(false);
  const [squawks, setSquawks] = useState([]);
  const [squawkLoading, setSquawkLoading] = useState(false);
  const [now, setNow] = useState(new Date());
  const [notes, setNotes] = useState(() => {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(NOTES_KEY)) || {}; } catch { /* storage unavailable */ }
    // Notes used to be keyed by QQQ/SPY; carry them over to the futures symbols.
    for (const w of WATCHLIST) {
      if (saved[w.symbol] == null && saved[w.legacySymbol] != null) saved[w.symbol] = saved[w.legacySymbol];
    }
    return saved;
  });
  const [alerts, setAlerts] = useState([]);
  const [alertsEnabled, setAlertsEnabled] = useState(() => localStorage.getItem(ALERTS_ENABLED_KEY) === "1");
  const [lookupQuery, setLookupQuery] = useState("");
  const [lookupResults, setLookupResults] = useState([]);
  const [lookupResult, setLookupResult] = useState(null);
  const [lookupLoading, setLookupLoading] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
  }, [notes]);

  const setNote = (symbol, text) => setNotes((prev) => ({ ...prev, [symbol]: text }));

  const loadQuotes = useCallback(async () => {
    setLoadingQuotes(true);
    const results = await Promise.allSettled(WATCHLIST.map((w) => fetchFutures(w.symbol)));
    const nextQuotes = {}, h1 = {}, h4 = {}, daily = {};
    let failure = null;
    results.forEach((r, i) => {
      const sym = WATCHLIST[i].symbol;
      if (r.status === "fulfilled") {
        nextQuotes[sym] = r.value.quote;
        h1[sym] = r.value.h1;
        h4[sym] = r.value.h4;
        daily[sym] = r.value.daily;
      } else {
        failure = r.reason?.message || "Failed to fetch futures";
      }
    });
    // Keep the last good data for a contract whose refresh failed.
    setQuotes((prev) => ({ ...prev, ...nextQuotes }));
    setSeries((prev) => ({ ...prev, ...h1 }));
    setSeries4h((prev) => ({ ...prev, ...h4 }));
    setSeriesDaily((prev) => ({ ...prev, ...daily }));
    if (Object.keys(nextQuotes).length) setLastQuoteAt(new Date());
    setQuoteError(failure);
    setLoadingQuotes(false);
  }, []);

  useEffect(() => {
    loadQuotes();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") loadQuotes();
    }, FUTURES_INTERVAL_MS);
    return () => clearInterval(id);
  }, [loadQuotes]);

  // AI-determined bias — sourced from macro sentiment/events, not price, so
  // it can be checked independently against 1H structure. Cached so a page
  // reload doesn't burn a fresh Groq call unless the cache is stale.
  const refreshBias = useCallback(async () => {
    setBiasLoading(true);
    try {
      const macro = await fetchMacroContext();
      const prompt = buildBiasPrompt(macro);
      const res = await fetch(WORKER_URL + "chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: prompt, trades: [], stats: {} }),
      });
      const json = await res.json();
      const parsed = json.success ? parseJsonLoose(json.reply) : null;
      if (!parsed) throw new Error("Could not parse AI bias response");
      const next = { bias: parsed, macro, generatedAt: Date.now() };
      setAiBias(next);
      localStorage.setItem(AI_BIAS_KEY, JSON.stringify(next));
      setBiasError(null);
    } catch (e) {
      setBiasError(e.message || "Failed to refresh AI bias");
    } finally {
      setBiasLoading(false);
    }
  }, []);

  useEffect(() => {
    const stale = !aiBias || Date.now() - aiBias.generatedAt > AI_BIAS_MAX_AGE_MS;
    if (stale) refreshBias();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") refreshBias();
    }, AI_BIAS_INTERVAL_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const structure = useMemo(() => {
    const out = {};
    WATCHLIST.forEach((w) => {
      const scenario = aiBias?.bias?.[w.biasKey]?.bias || "neutral";
      out[w.symbol] = evaluateScenario(scenario, series[w.symbol]);
    });
    return out;
  }, [aiBias, series]);

  const structure4h = useMemo(() => {
    const out = {};
    WATCHLIST.forEach((w) => { out[w.symbol] = trendOf(series4h[w.symbol]); });
    return out;
  }, [series4h]);

  const structureDaily = useMemo(() => {
    const out = {};
    WATCHLIST.forEach((w) => { out[w.symbol] = trendOf(seriesDaily[w.symbol]); });
    return out;
  }, [seriesDaily]);

  // Alerts: fire only on a status *change* (validated/invalidated), never on
  // initial load, so opening the page doesn't spam five alerts at once.
  const prevStatusRef = useRef({});
  useEffect(() => {
    const prev = prevStatusRef.current;
    const fresh = [];
    WATCHLIST.forEach((w) => {
      const cur = structure[w.symbol]?.status;
      const before = prev[w.symbol];
      if (before && cur && before !== cur && (cur === "validated" || cur === "invalidated")) {
        fresh.push({
          id: `${w.symbol}-${Date.now()}`,
          time: new Date(),
          level: cur,
          text: `${w.label}: structure just ${cur === "validated" ? "confirmed" : "broke against"} the AI bias.`,
        });
      }
    });
    if (fresh.length) {
      setAlerts((prevAlerts) => [...fresh, ...prevAlerts].slice(0, 30));
      if (alertsEnabled) {
        if ("Notification" in window && Notification.permission === "granted") {
          fresh.forEach((a) => new Notification("Market Command Desk", { body: a.text }));
        }
        playBeep();
      }
    }
    const next = {};
    WATCHLIST.forEach((w) => { next[w.symbol] = structure[w.symbol]?.status; });
    prevStatusRef.current = next;
  }, [structure, alertsEnabled]);

  const toggleAlerts = useCallback(async () => {
    if (!alertsEnabled) {
      if ("Notification" in window && Notification.permission === "default") {
        await Notification.requestPermission();
      }
      setAlertsEnabled(true);
      localStorage.setItem(ALERTS_ENABLED_KEY, "1");
    } else {
      setAlertsEnabled(false);
      localStorage.setItem(ALERTS_ENABLED_KEY, "0");
    }
  }, [alertsEnabled]);

  // Refs so the squawk timer stays stable and always reads fresh state.
  const quotesRef = useRef(quotes);
  const structureRef = useRef(structure);
  const aiBiasRef = useRef(aiBias);
  useEffect(() => { quotesRef.current = quotes; }, [quotes]);
  useEffect(() => { structureRef.current = structure; }, [structure]);
  useEffect(() => { aiBiasRef.current = aiBias; }, [aiBias]);

  const generateSquawk = useCallback(async () => {
    setSquawkLoading(true);
    try {
      const prompt = buildSquawkPrompt(quotesRef.current, structureRef.current, aiBiasRef.current);
      const res = await fetch(WORKER_URL + "chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: prompt, trades: [], stats: {} }),
      });
      const json = await res.json();
      if (json.success && json.reply) {
        setSquawks((prev) => [{ id: Date.now(), time: new Date(), text: json.reply.trim() }, ...prev].slice(0, 25));
      }
    } catch {
      // stay silent — feed just won't get a new line this cycle
    } finally {
      setSquawkLoading(false);
    }
  }, []);

  const squawkStarted = useRef(false);
  useEffect(() => {
    if (Object.keys(quotes).length === 0 || squawkStarted.current) return;
    squawkStarted.current = true;
    generateSquawk();
  }, [quotes, generateSquawk]);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") generateSquawk();
    }, SQUAWK_INTERVAL_MS);
    return () => clearInterval(id);
  }, [generateSquawk]);

  const handleLookupSearch = useCallback(async (e) => {
    e.preventDefault();
    if (!lookupQuery.trim()) return;
    setLookupLoading(true);
    setLookupResults([]);
    try {
      const results = await searchSymbols(lookupQuery.trim());
      setLookupResults(results);
    } catch (e) {
      setLookupResult({ symbol: lookupQuery.trim(), error: e.message || "Search failed" });
    } finally {
      setLookupLoading(false);
    }
  }, [lookupQuery]);

  const handleLookupSelect = useCallback(async (result) => {
    setLookupResults([]);
    setLookupLoading(true);
    try {
      await acquireCredits(1);
      const quote = await fetchQuote(result.symbol);
      setLookupResult({ symbol: result.symbol, name: result.instrument_name, quote });
    } catch (e) {
      setLookupResult({ symbol: result.symbol, error: e.message || "Quote lookup failed" });
    } finally {
      setLookupLoading(false);
    }
  }, []);

  return (
    <div className="market-terminal text-text-primary">
      <TickerTape quotes={quotes} />
      <div className="mx-auto space-y-6 pt-6">
        <header className="flex flex-col md:flex-row md:items-end justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-[0.25em] text-text-tertiary mb-2">
              Latrell's Terminal
            </p>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-text-primary">Market Command Desk</h1>
            <p className="mt-1 text-[11px] text-text-tertiary">
              {lastQuoteAt ? `Quotes updated ${lastQuoteAt.toLocaleTimeString()}` : "Loading quotes…"}
              {quoteError && <span className="text-status-rose-text ml-2">· {quoteError}</span>}
              {biasError && <span className="text-status-rose-text ml-2">· AI bias: {biasError}</span>}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <CommandBar
              query={lookupQuery}
              onQueryChange={setLookupQuery}
              onSearch={handleLookupSearch}
              results={lookupResults}
              onSelect={handleLookupSelect}
              loading={lookupLoading}
            />
            <button
              onClick={loadQuotes}
              className="flex items-center gap-2 text-[11px] px-3 py-2 rounded border border-separator-border text-text-secondary hover:text-text-primary hover:border-white/20 transition-colors"
            >
              <RefreshCw size={12} className={loadingQuotes ? "animate-spin" : ""} /> Refresh
            </button>
          </div>
        </header>

        {lookupResult && <LookupCard result={lookupResult} onDismiss={() => setLookupResult(null)} />}

        <MacroStrip macro={aiBias?.macro} generatedAt={aiBias?.generatedAt} loading={biasLoading} onRefresh={refreshBias} now={now} />

        <div className="grid grid-cols-1 xl:grid-cols-[1fr_340px] gap-6 items-start">
          <div className="space-y-3">
            <p className="text-xs font-bold text-text-secondary uppercase tracking-widest border-b border-separator-border pb-2">Scenario Desk</p>
            <div className="grid sm:grid-cols-2 gap-4">
              {WATCHLIST.map((item) => (
                <ScenarioCard
                  key={item.symbol}
                  item={item}
                  quote={quotes[item.symbol]}
                  candles={series[item.symbol]}
                  evalResult={structure[item.symbol]}
                  biasEntry={aiBias?.bias?.[item.biasKey]}
                  biasLoading={biasLoading}
                  h4Trend={structure4h[item.symbol]}
                  dailyTrend={structureDaily[item.symbol]}
                  note={notes[item.symbol] || ""}
                  onNoteChange={(text) => setNote(item.symbol, text)}
                />
              ))}
            </div>
            <Panel icon={RiCalculatorLine} iconColor="text-foreground-icon-secondary" title="Position size">
              <PositionSizer quotes={quotes} />
            </Panel>
          </div>

          <div className="space-y-3">
            <p className="text-xs font-bold text-text-secondary uppercase tracking-widest border-b border-separator-border pb-2">Market Intel</p>
            <div className="space-y-6">
              <AccountRiskPanel />
              <SituationalAwareness now={now} structure={structure} aiBias={aiBias} />
              <AlertsPanel alerts={alerts} enabled={alertsEnabled} onToggle={toggleAlerts} />
              <SquawkFeed squawks={squawks} loading={squawkLoading} onRefresh={generateSquawk} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
