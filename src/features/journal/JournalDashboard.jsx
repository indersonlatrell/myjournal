import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RiCalendarLine, RiFocus3Line, RiFundsLine, RiHistoryLine, RiLineChartLine, RiMindMap, RiPercentLine, RiPulseLine, RiQuillPenLine, RiRadarLine, RiRefreshLine, RiShieldCheckLine, RiSparklingLine, RiStackLine, RiWalletLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { StatCards } from "@/components/application/dashboard/stat-cards";
import { cx } from "@/utils/cx";
import RiskGauge, { useFnStatus } from "@/src/features/account/RiskGauge";
import DayContext from "@/src/features/day-context/DayContext";
import { WORKER_URL } from "@/src/config";
import { signedR, signedUSD, usd } from "@/src/features/journal/format";
import { buildEquityCurve, calcStreak, fetchMacroIntel, fetchTrades } from "@/src/features/journal/stats";
import { EquityPanel, MonthlyPnl, PayoutTracker, ProcessCard, StreakStrip, WeeklySummary } from "@/src/features/journal/panels/PerformancePanels";
import { ChartAnnotationsPanel } from "@/src/features/journal/panels/ChartAnnotationsPanel";
import { ConfluencePanel, SetupsPanel, WinRateChart } from "@/src/features/journal/panels/SetupPanels";
import WeekReflections from "@/src/features/journal/WeekReflections";
import WeekOutlook from "@/src/features/journal/WeekOutlook";
import BacktestSection from "@/src/features/backtest/BacktestSection";
import { SessionPanel } from "@/src/features/journal/panels/SessionPanel";
import { DayAnalysisPanel, GoalTracker, MistakesPanel, OneAndDoneTracker, RulesPanel, TradeQualityPanel } from "@/src/features/journal/panels/PsychologyPanels";
import { JournalAI, MacroPanel, MacroWarningBanner, NextBestAction } from "@/src/features/journal/panels/InsightPanels";
import { UpcomingEvents } from "@/src/features/journal/panels/UpcomingEvents";


const RANGES = [
  { label: "7D",  value: "7d"  },
  { label: "30D", value: "30d" },
  { label: "90D", value: "90d" },
  { label: "YTD", value: "ytd" },
];

const ACCOUNTS = [
  { label: "Funded", value: "funded" },
  { label: "Other",  value: "other"  },
];

// ─── Collapsible Section ───────────────────────────────────────────────────
const SECTION_ICONS = { performance: RiLineChartLine, setups: RiFocus3Line, psychology: RiMindMap, ai: RiSparklingLine, reflections: RiQuillPenLine, outlook: RiRadarLine, backtest: RiHistoryLine };

function Section({ id, title, subtitle, children }) {
  const SectionIcon = SECTION_ICONS[id];
  return (
    <section id={id} className="dashboard-section flex flex-col gap-4" aria-labelledby={`${id}-title`}>
      <div className="section-heading">
        <span className="section-icon"><SectionIcon size={18} /></span>
        <span className="flex flex-col items-start">
          <h1 id={`${id}-title`} className="text-title-3-medium text-text-primary">{title}</h1>
          <span className="section-subtitle text-body-2-regular text-text-tertiary">{subtitle}</span>
        </span>
      </div>
      <div id={`${id}-content`} className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

function AccountToggle({ account, onChange }) {
  return (
    <SegmentedControl aria-label="Trading account" selectedKeys={new Set([account])} onSelectionChange={(keys) => onChange([...keys][0])}>
      {ACCOUNTS.map((a) => <SegmentedControlItem key={a.value} id={a.value}>{a.label}</SegmentedControlItem>)}
    </SegmentedControl>
  );
}

// ─── Main Dashboard ────────────────────────────────────────────────────────
export default function JournalDashboard({ page = "overview", onNavigate }) {
  const requestId = useRef(0);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [range, setRange] = useState("30d");
  const [account, setAccount] = useState("other");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Macro state
  const [macro, setMacro] = useState(null);
  const [macroLoading, setMacroLoading] = useState(true);
  const [macroError, setMacroError] = useState(null);
  const [warningDismissed, setWarningDismissed] = useState(false);

  // Live FundedNext account risk (from the Worker `/status` route → FN Account Status Notion DB)
  const { status: fnStatus, accounts: fnAccounts, loading: fnLoading } = useFnStatus(WORKER_URL);

  async function loadData(r, acc) {
    const id = ++requestId.current;
    setLoading(true);
    setData(null);
    setError(null);
    try {
      const json = await fetchTrades(r, acc);
      if (id !== requestId.current) return;
      setData(json);
      setLastUpdated(new Date());
    } catch (err) {
      if (id === requestId.current) setError(err.message || "Unable to sync trades. Try refreshing.");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }

  const loadMacro = useCallback(async () => {
    setMacroLoading(true);
    setMacroError(null);
    setWarningDismissed(false);
    try {
      const result = await fetchMacroIntel();
      setMacro(result);
    } catch (err) {
      setMacroError("Could not load macro data — " + (err.message || "unknown error"));
    } finally {
      setMacroLoading(false);
    }
  }, []);

  useEffect(() => { loadData(range, account); return () => { requestId.current++; }; }, [range, account]);
  useEffect(() => { loadMacro(); }, [loadMacro]);

  const equityCurve = useMemo(() => (data?.trades ? buildEquityCurve(data.trades) : []), [data]);
  const streak = useMemo(() => calcStreak(data?.trades || []), [data]);
  const netPnl = useMemo(() => {
    if (!data?.trades) return 0;
    return data.trades.reduce((sum, t) => sum + (typeof t.pnl === "number" ? t.pnl : 0), 0);
  }, [data]);

  const rangeLabel = { "7d": "last 7 days", "30d": "last 30 days", "90d": "last 90 days", "ytd": "year to date" }[range];
  const isFunded = account === "funded";
  // On the Funded view the P&L is the firm's own figure (Alpha, net of fees); the journal only has what was logged.
  const alpha = isFunded ? data?.alpha || null : null;
  const shownPnl = alpha ? alpha.netPnl : netPnl;
  // Real balance of the funded account (from Alpha's public stats, via /status), shown on the Funded view.
  const fundedBalance = isFunded && fnStatus && Number.isFinite(Number(fnStatus.balance)) && fnStatus.type !== "Evaluation" ? fnStatus : null;

  const openPsychology = () => onNavigate?.("psychology");

  return (
    <main id="overview" className="journal-dashboard">
      <div className="dashboard-content flex flex-col gap-6">
        {page === "overview" && <header className="dashboard-header">
          <div>
            <div className="page-kicker text-body-2-medium"><span className="live-indicator" /> YOUR TRADING WORKSPACE</div>
            <h1 className="text-display-3-medium">Trading Performance<span className="heading-dot">.</span></h1>
            <p className="text-body-regular text-text-secondary">A clear view of your edge. Every trade, every decision.</p>
          </div>
          <div className="header-context"><span className="account-badge"><RiShieldCheckLine size={15} />{isFunded ? "Funded account" : "Personal account"}</span><span className="text-body-2-regular text-text-secondary">{data ? `${data.count} trades in this period` : loading ? "Syncing your journal…" : "Awaiting trade data"}</span></div>
        </header>}
        {page !== "reflections" && page !== "outlook" && page !== "backtest" && <div className="dashboard-toolbar glass-panel">
          <div className="toolbar-group"><span className="toolbar-label text-body-2-medium">Account</span><AccountToggle account={account} onChange={setAccount} /></div>
          <div className="toolbar-group range-group"><RiCalendarLine size={17} className="text-foreground-icon-secondary" /><SegmentedControl aria-label="Date range" selectedKeys={new Set([range])} onSelectionChange={(keys) => setRange([...keys][0])}>{RANGES.map(r => <SegmentedControlItem key={r.value} id={r.value}>{r.label}</SegmentedControlItem>)}</SegmentedControl></div>
          <div className="toolbar-sync"><span className={cx("sync-status text-body-2-regular", error && "sync-error")} role="status"><span />{loading ? "Syncing…" : error ? "Sync unavailable" : `Synced ${lastUpdated?.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) || ""}`}</span><Button variant="secondary" iconOnly leadingIcon={RiRefreshLine} aria-label="Refresh trade data" title="Refresh trade data" disabled={loading} onClick={() => loadData(range, account)} className={cx(loading && "refresh-loading")} /></div>
        </div>}

        {!warningDismissed && macro?.todayWarning && (
          <MacroWarningBanner warning={macro.todayWarning} onDismiss={() => setWarningDismissed(true)} />
        )}

        {page !== "reflections" && page !== "outlook" && page !== "backtest" && error && (
          <p role="alert" className="rounded-2xl border border-border-error-default bg-background-tertiary-error px-4 py-3 text-body-2-regular text-text-error-primary">{error}</p>
        )}

        {page === "overview" && <>
        <div aria-busy={loading} aria-label="Trading summary">
          {loading ? <div className="metric-skeleton-grid">{[1, 2, 3, 4].map(i => <div key={i} className="glass-panel metric-skeleton"><span /><span /><span /></div>)}</div> : <StatCards className="journal-stats" stats={[
            { icon: RiFundsLine, label: "Net P&L", value: data ? signedUSD(shownPnl) : "N/A", valueTone: shownPnl < 0 ? "negative" : shownPnl > 0 ? "positive" : undefined, delta: data ? (alpha ? `${alpha.tradingDays} trading days · Alpha, net of fees` : `${data.count} trades`) : "No data", deltaColor: shownPnl < 0 ? "rose" : "neutral" },
            { icon: RiPulseLine, label: "Net R", value: data ? signedR(data.totalR) : "N/A", valueTone: data?.totalR < 0 ? "negative" : data?.totalR > 0 ? "positive" : undefined, delta: "Risk-adjusted", deltaColor: "neutral" },
            { icon: RiPercentLine, label: "Win Rate", value: data ? `${data.winRate}%` : "N/A", delta: data ? `${data.wins}W / ${data.losses}L` : "No data", deltaColor: "neutral" },
            fundedBalance
              ? { icon: RiWalletLine, label: "Balance", value: usd(fundedBalance.balance), delta: `${signedUSD(fundedBalance.currentProfit)} since start`, deltaColor: fundedBalance.currentProfit < 0 ? "rose" : "neutral" }
              : { icon: RiStackLine, label: "Best Setup", value: data?.bestSetup?.setup || "No trades", delta: data?.bestSetup ? `${data.bestSetup.winRate}% win rate` : "This period", deltaColor: "neutral" },
          ]} />}
        </div>

        {/* Pre-session: levels on the left, actions and macro stacked on the right */}
        {/* The right column takes Day Context's height; the macro list scrolls inside it */}
        <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <DayContext workerUrl={WORKER_URL} />
          <div className="flex flex-col gap-4 xl:h-0 xl:min-h-full">
            <NextBestAction insights={data?.insights} loading={loading} />
            <MacroPanel macro={macro} loading={macroLoading} error={macroError} onRefresh={loadMacro} fill />
          </div>
        </div>

        <UpcomingEvents macro={macro} loading={macroLoading} error={macroError} />
        </>}

        {page === "performance" && <Section id="performance" title="Performance" subtitle="Your results, at a glance">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <EquityPanel data={data} netPnl={netPnl} equityCurve={equityCurve} loading={loading} rangeLabel={rangeLabel} />
            <div className="flex flex-col gap-4 [&>*:last-child]:flex-1">
              <PayoutTracker fnStatus={fnStatus} />
              {isFunded || fnAccounts.length > 0 ? <RiskGauge status={fnStatus} accounts={fnAccounts} loading={fnLoading} /> : <ProcessCard onReview={openPsychology} />}
            </div>
          </div>
          <StreakStrip streak={streak} data={data} loading={loading} />
          <MonthlyPnl trades={data?.trades} loading={loading} />
          <WeeklySummary trades={data?.trades} loading={loading} />
        </Section>}

        {page === "setups" && <Section id="setups" title="Setups" subtitle="Setup stats, win rate, expectancy, trade log">
          <div className="grid gap-4 xl:grid-cols-2">
            <SetupsPanel data={data} loading={loading} />
            <WinRateChart data={data} loading={loading} />
          </div>
          <SessionPanel trades={data?.trades} loading={loading} />
          <ConfluencePanel trades={data?.trades} loading={loading} />
          <ChartAnnotationsPanel trades={data?.trades} loading={loading} />
        </Section>}

        {page === "psychology" && <Section id="psychology" title="Psychology" subtitle="Trade quality, day analysis, mistakes, rules, goals">
          {/* Two balanced columns: cards flow top to bottom so neither side leaves a gap */}
          <div className="gap-4 xl:columns-2 [&>*]:mb-4 [&>*]:break-inside-avoid">
            <TradeQualityPanel data={data} loading={loading} />
            <MistakesPanel trades={data?.trades} loading={loading} />
            <DayAnalysisPanel trades={data?.trades} loading={loading} />
            <GoalTracker data={data} loading={loading} />
            <RulesPanel />
          </div>
          <OneAndDoneTracker trades={data?.trades} />
        </Section>}

        {page === "ai" && <Section id="ai" title="AI Insights" subtitle="Ask questions about your own trade data">
          <JournalAI data={data} />
        </Section>}

        {page === "outlook" && <Section id="outlook" title="Weekanalyse" subtitle="Wat je verwacht van de komende week, hoe je gaat traden en welk risicoprofiel je speelt">
          <WeekOutlook />
        </Section>}

        {page === "reflections" && <Section id="reflections" title="Weekreflecties" subtitle="Blik terug op je week. Je antwoorden gaan naar Weekly Performance Review in Notion">
          <WeekReflections />
        </Section>}

        {page === "backtest" && <Section id="backtest" title="Backtest" subtitle="Replay-sessies en voorbeeldtrades van de MMSM-strategie, los van je echte journal">
          <BacktestSection />
        </Section>}

        <footer className="dashboard-footer text-body-2-regular"><span>MyJournal. Built around your process.</span><span>Trade data from Notion</span></footer>
      </div>
    </main>
  );
}
