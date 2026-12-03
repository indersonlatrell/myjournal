import { useState, useEffect, useCallback } from "react";
import { RiShieldLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { ProgressBar } from "@/components/base/progress/progress";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { EmptyState, Metric, Panel, Tile } from "@/src/features/journal/ui";
import { isBreached } from "@/src/features/account/accountStatus";

// ─── FundedNext Account Risk gauge ──────────────────────────────────────────
// Live challenge-account state (distance-to-breach, profit target, daily-loss
// buffer, consistency) sourced from the Cloudflare Worker `/status` route, which
// reads the "FN Account Status" Notion DB kept fresh twice a day by the
// scheduled jobs. Degrades gracefully: if the route isn't wired up yet, it
// renders a quiet hint instead of breaking the dashboard.

function money(n, d = 2) {
  if (n === null || n === undefined || isNaN(Number(n))) return "—";
  const v = Math.abs(Number(n)).toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
  return (Number(n) < 0 ? "-$" : "$") + v;
}

// Hook: fetch account status from `${workerUrl}status`. Returns null on any
// error or if the route is missing, so callers can render a fallback.
export function useFnStatus(workerUrl) {
  const [status, setStatus] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${workerUrl}status`);
      if (!res.ok) { setStatus(null); setAccounts([]); return; }
      const json = await res.json();
      const acc = json?.account || (json?.success === false ? null : json);
      const valid = acc && (acc.distanceToBreach !== undefined || acc.profitTarget !== undefined);
      setStatus(valid ? acc : null);
      setAccounts(Array.isArray(json?.accounts) ? json.accounts : []);
    } catch {
      setStatus(null);
      setAccounts([]);
    } finally {
      setLoading(false);
    }
  }, [workerUrl]);

  useEffect(() => { load(); }, [load]);
  return { status, accounts, loading, reload: load };
}

function accountName(status) {
  return status.account ? status.account.split(" — ")[0] : "Funded account";
}

// Short label for one account in a list: "MFFU 25K", "Alpha Futures 25K — Asia" → "Asia".
function shortName(status) {
  const [firm, rest] = (status.account || "Account").split(" — ");
  return rest && !/^[A-Z0-9]{8,}$/.test(rest) ? `${firm.replace(/ 25K| 50K/, "")} ${rest}` : firm;
}

// Payout progress for accounts that pay out after a number of winning days (Alpha: 5 days of $200+),
// plus the consistency rule. Renders nothing for accounts without that rule.
export function WinningDaysBar({ status }) {
  const need = Number(status.payoutWinningDays) || 0;
  if (!need) return null;
  const have = Number(status.winningDays) || 0;
  const consistency = status.bestDayShare == null ? "no profit yet"
    : `best day ${status.bestDayShare}% of profit (max ${status.consistencyLimit}%)`;
  return (
    <ProgressBar label="Winning days to payout" value={Math.min(100, (have / need) * 100)}
      description={status.payoutReady ? `${have} of ${need} days · consistency met · payout ready`
        : `${have} of ${need} days of ${money(status.winningDayMin, 0)}+ · ${consistency}`} />
  );
}

// Where the figures come from: Alpha's shared stats page, or the journal (also when Alpha failed).
function sourceLabel(status) {
  if (status.source === "alpha") return "live from Alpha";
  return status.sourceError ? "from journal (Alpha unreachable)" : null;
}

const nearBreach = (a) => Boolean(a.breachAlert) || (Number(a.distanceToBreach) > 0 && Number(a.distanceToBreach) < 500);

// One live account inside the list.
function AccountRow({ status }) {
  const dist = Number(status.distanceToBreach);
  const target = Number(status.profitTarget) || 0;
  const current = Number(status.currentProfit) || 0;
  const alert = nearBreach(status);
  const progress = target > 0 ? Math.min(100, Math.max(0, (current / target) * 100)) : 0;
  const off = status.offSession?.length || 0;
  const isEval = status.type === "Evaluation";
  return (
    <Tile className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-body-medium text-text-primary">{shortName(status)}</p>
          <p className="text-caption-1-medium text-text-tertiary">
            {[status.sessions?.length ? status.sessions.join(" + ") : null, `${status.trades ?? 0} trade${status.trades === 1 ? "" : "s"}${status.fills > status.trades ? ` (${status.fills} fills)` : ""}`, sourceLabel(status)].filter(Boolean).join(" · ")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isEval && <Chip variant="caption" color="gray">Evaluation</Chip>}
          {alert ? <Chip variant="caption" color="rose">Close to breach</Chip>
            : status.passed ? <Chip variant="caption" color="lime">Target reached</Chip>
            : status.dailyLossRemaining != null && status.dailyLossRemaining <= 0 ? <Chip variant="caption" color="rose">Done for today</Chip>
            : status.payoutReady ? <Chip variant="caption" color="lime">Payout ready</Chip>
            : <Chip variant="caption" color="lime">Active</Chip>}
        </div>
      </div>
      <Metric label="Buffer to breach" value={money(dist)} valueClassName={alert ? "text-text-error-primary" : undefined}
        hint={`Floor ${money(status.breachFloorEquity, 0)} · balance ${money(status.balance, 0)}`} />
      <WinningDaysBar status={status} />
      {status.dailyLossRemaining != null && (
        <Metric label="Daily loss left today" value={status.dailyLossRemaining <= 0 ? "Limit reached" : money(status.dailyLossRemaining, 0)}
          valueClassName={status.dailyLossRemaining <= 0 ? "text-text-error-primary" : undefined}
          hint={[status.todayPnl != null && `Today ${money(status.todayPnl, 2)} incl. fees`,
            status.firmDailyLossRemaining != null && `Alpha's own limit: ${money(status.firmDailyLossRemaining, 0)} left`].filter(Boolean).join(" · ") || undefined} />
      )}
      {target > 0 && <ProgressBar label={isEval ? "Pass target" : "Profit target"} value={progress} description={`${money(current, 0)} of ${money(target, 0)}${isEval ? " to get funded" : ""}`} />}
      {status.unjournaled?.length > 0 && (
        <p className="text-caption-1-medium text-text-error-primary">
          Not in your journal: {status.unjournaled.map((d) => `${d.day} (${d.trades} trade${d.trades === 1 ? "" : "s"}, ${money(d.pnl, 2)})`).join(", ")}
        </p>
      )}
      {off > 0 && (
        <p className="text-caption-1-medium text-text-error-primary">
          {off} trade{off === 1 ? "" : "s"} outside {status.sessions.join(" + ")}: {status.offSession.map((t) => t.name).join(", ")}
        </p>
      )}
    </Tile>
  );
}

function accountsSubtitle(accounts) {
  const evals = accounts.filter((a) => a.type === "Evaluation").length;
  const funded = accounts.length - evals;
  const parts = [funded && `${funded} funded`, evals && `${evals} evaluation${evals === 1 ? "" : "s"}`].filter(Boolean);
  const fromAlpha = accounts.filter((a) => a.source === "alpha").length;
  const source = !fromAlpha ? "computed from your journal" : fromAlpha === accounts.length ? "live from Alpha" : "from Alpha and your journal";
  return `${parts.join(" · ")}, ${source}`;
}

export default function RiskGauge({ status, accounts = [], loading }) {
  // The list view also covers a single live evaluation, so it never falls back to an old funded account.
  if (!loading && (accounts.length > 1 || accounts.some((a) => a.type === "Evaluation"))) {
    return (
      <Panel icon={RiShieldLine} title="Account risk" subtitle={accountsSubtitle(accounts)}>
        <div className="flex flex-col gap-3">
          {accounts.map((a) => <AccountRow key={a.id || a.account} status={a} />)}
        </div>
      </Panel>
    );
  }
  if (loading) {
    return (
      <Panel icon={RiShieldLine} title="Account risk">
        <Skeleton className="h-16 w-full rounded-xl" />
      </Panel>
    );
  }

  if (!status) {
    return (
      <Panel icon={RiShieldLine} title="Account risk">
        <EmptyState>Account status isn't connected yet. Add the /status route to the Worker to show the live breach gauge.</EmptyState>
      </Panel>
    );
  }

  if (isBreached(status)) {
    return (
      <Panel icon={RiShieldLine} title="Account risk" subtitle={accountName(status)} action={<Chip variant="caption" color="rose">Breached</Chip>}>
        <p className="text-body-2-regular text-text-secondary">
          This account is closed. Add your new account to the Account Status table in Notion and this card picks it up automatically.
        </p>
        {status.updated && <span className="text-caption-1-medium text-text-tertiary">Marked {new Date(status.updated).toLocaleDateString()}</span>}
      </Panel>
    );
  }

  const dist = Number(status.distanceToBreach);
  const target = Number(status.profitTarget) || 0;
  const current = Number(status.currentProfit) || 0;
  const floor = Number(status.breachFloorEquity) || 0;
  const alert = Boolean(status.breachAlert) || (dist > 0 && dist < 500);
  const progress = target > 0 ? Math.min(100, Math.max(0, (current / target) * 100)) : 0;

  return (
    <Panel icon={RiShieldLine} title="Account risk" subtitle={`${accountName(status)} · ${status.login ? `#${status.login}` : "Active"}`}
      action={alert ? <Chip variant="caption" color="rose">Close to breach</Chip> : <Chip variant="caption" color="lime">Active</Chip>}>
      <Metric size="lg" label="Buffer to breach" value={money(dist)} valueClassName={alert ? "text-text-error-primary" : undefined}
        hint={floor > 0 ? `Equity floor ${money(floor, 0)}` : undefined} />
      {target > 0 && (
        <ProgressBar label="Profit target" value={progress} description={`${money(current, 0)} of ${money(target, 0)}`} />
      )}
      <WinningDaysBar status={status} />
      {(status.dailyLossRemaining != null || status.consistency) && (
        <div className="grid grid-cols-2 gap-2">
          {status.dailyLossRemaining != null && <Tile><Metric label="Daily loss left" value={money(status.dailyLossRemaining)} /></Tile>}
          {status.consistency && <Tile><Metric label="Consistency" value={status.consistency} /></Tile>}
        </div>
      )}
      {status.updated && <span className="text-caption-1-medium text-text-tertiary">Synced {new Date(status.updated).toLocaleString()}</span>}
    </Panel>
  );
}
