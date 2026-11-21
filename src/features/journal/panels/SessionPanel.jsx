import { useMemo } from "react";
import { RiTimeZoneLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { cx } from "@/utils/cx";
import { signedR, signedUSD } from "@/src/features/journal/format";
import { EmptyState, Metric, Panel, SkeletonStack, Tile } from "@/src/features/journal/ui";

// ─── Sessions ───────────────────────────────────────────────────────────────
// Results per trading session, from the journal's Session field. New York is
// AM + PM together. With one account per session (Alpha Asia / Alpha NY) this
// is the head-to-head that tells which session the strategy works in. The most
// frequent chart annotations per session show what the winning trades had.

const GROUPS = [
  { key: "asia", label: "Asia", sessions: ["ASIA"] },
  { key: "ny", label: "New York", sessions: ["AM", "PM"] },
  { key: "ldn", label: "London", sessions: ["LDN"] },
];
const MIN_SAMPLE = 20;

const normalise = (label) => label.trim().replace(/\s+/g, " ").toUpperCase();

function buildSessionStats(trades) {
  return GROUPS.map((g) => {
    const list = trades.filter((t) => g.sessions.includes(t.session));
    const wins = list.filter((t) => t.win).length;
    const totalR = list.reduce((s, t) => s + (typeof t.r === "number" ? t.r : 0), 0);
    const pnl = list.reduce((s, t) => s + (typeof t.pnl === "number" ? t.pnl : 0), 0);
    const labels = new Map();
    for (const t of list) {
      for (const a of new Set((t.chart?.annotations || []).map(normalise))) labels.set(a, (labels.get(a) || 0) + 1);
    }
    return {
      ...g,
      count: list.length,
      winRate: list.length ? Math.round((wins / list.length) * 100) : null,
      avgR: list.length ? Number((totalR / list.length).toFixed(2)) : null,
      pnl,
      labels: [...labels.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4),
    };
  }).filter((g) => g.count > 0 || g.key !== "ldn");
}

export function SessionPanel({ trades, loading }) {
  const stats = useMemo(() => buildSessionStats(trades || []), [trades]);
  const unlabelled = (trades || []).filter((t) => !t.session).length;

  return (
    <Panel icon={RiTimeZoneLine} title="Sessions" subtitle="Asia against New York, from the Session field on each trade">
      {loading ? (
        <SkeletonStack count={2} className="h-28" />
      ) : !trades?.length ? (
        <EmptyState>No trades in this period.</EmptyState>
      ) : (
        <>
          <div className={cx("grid gap-3", stats.length > 2 ? "md:grid-cols-3" : "md:grid-cols-2")}>
            {stats.map((s) => (
              <Tile key={s.key} className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-body-medium text-text-primary">{s.label}</span>
                  <span className="text-caption-1-medium text-text-tertiary">{s.count} trade{s.count === 1 ? "" : "s"}</span>
                </div>
                {s.count ? (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      <Metric label="Win rate" value={`${s.winRate}%`} />
                      <Metric label="Avg R" value={signedR(s.avgR)} />
                      <Metric label="P&L" value={signedUSD(s.pnl)} valueClassName={s.pnl < 0 ? "text-text-error-primary" : undefined} />
                    </div>
                    {s.labels.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {s.labels.map(([label, n]) => <Chip key={label} variant="caption" color="gray">{label} · {n}</Chip>)}
                      </div>
                    )}
                    {s.count < MIN_SAMPLE && (
                      <span className="text-caption-1-medium text-text-tertiary">{MIN_SAMPLE - s.count} more trades before this says much</span>
                    )}
                  </>
                ) : (
                  <span className="text-body-2-regular text-text-tertiary">No trades yet.</span>
                )}
              </Tile>
            ))}
          </div>
          {unlabelled > 0 && (
            <p className="text-caption-1-medium text-text-tertiary">
              {unlabelled} trade{unlabelled === 1 ? " has" : "s have"} no Session in Notion and {unlabelled === 1 ? "is" : "are"} left out.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}
