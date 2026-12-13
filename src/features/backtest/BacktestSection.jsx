import { useMemo, useState } from "react";
import { RiAddLine, RiDeleteBinLine, RiHistoryLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Input } from "@/components/base/input/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { cx } from "@/utils/cx";
import { signedR, toneClass } from "@/src/features/journal/format";
import { EmptyState, Metric, Panel, Tile } from "@/src/features/journal/ui";
import { loadTrades, measure, saveTrades, summarise } from "@/src/features/backtest/backtestData";

const SESSIONS = ["Asia", "London", "NY AM", "NY PM"];
const num = (v) => (v === "" || v == null ? null : Number(String(v).replace(",", ".")));
const price = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signedPts = (n) => `${n > 0 ? "+" : ""}${n.toFixed(2)}`;
const EMPTY = { date: "", session: "NY AM", side: "short", model: "MMSM", entry: "", stop: "", target: "", exit: "", tags: "", notes: "" };

function Summary({ stats }) {
  return (
    <Panel icon={RiHistoryLine} title="Backtest resultaten" subtitle="Handmatig gelogde trades uit je replay-sessies">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
        <Metric label="Trades" value={stats.n} hint={`${stats.wins}W / ${stats.losses}L`} />
        <Metric label="Win rate" value={`${stats.winRate}%`} />
        <Metric label="Totaal R" value={signedR(stats.totalR)} valueClassName={toneClass(stats.totalR)} />
        <Metric label="Gem. R" value={signedR(stats.avgR)} valueClassName={toneClass(stats.avgR)} />
        <Metric label="Punten" value={signedPts(stats.totalPoints)} valueClassName={toneClass(stats.totalPoints)} />
      </div>
    </Panel>
  );
}

function TradeCard({ trade, index, onDelete }) {
  const m = measure(trade);
  return (
    <Tile className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-headline-medium text-text-primary">Trade {index}</span>
          <Chip color={trade.side === "long" ? "lime" : "rose"}>{trade.side === "long" ? "Long" : "Short"}</Chip>
          <Chip color="soft">{trade.session}</Chip>
          <span className="text-body-2-regular text-text-tertiary">{trade.date}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className={cx("text-title-3-semibold tabular-nums", toneClass(m.r))}>{signedR(m.r)}</span>
          <Button variant="ghost" size="small" iconOnly leadingIcon={RiDeleteBinLine} aria-label={`Verwijder trade ${index}`} title="Verwijderen" onClick={onDelete} />
        </div>
      </div>
      {trade.model && <p className="text-body-2-medium text-text-secondary">{trade.model}</p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Metric label="Entry" value={price(trade.entry)} />
        <Metric label="Stop" value={price(trade.stop)} hint={`${m.risk.toFixed(2)} pt risico`} />
        <Metric label="Target" value={trade.target != null ? price(trade.target) : "n.v.t."} hint={m.planned != null ? `plan ${signedR(m.planned)}` : undefined} />
        <Metric label="Exit" value={price(trade.exit)} />
        <Metric label="Resultaat" value={`${signedPts(m.points)} pt`} valueClassName={toneClass(m.points)} />
      </div>
      {trade.tags?.length > 0 && (
        <div className="flex flex-wrap gap-1.5">{trade.tags.map((t) => <Chip key={t} color="gray">{t}</Chip>)}</div>
      )}
      {trade.notes && <p className="text-body-2-regular text-text-secondary">{trade.notes}</p>}
    </Tile>
  );
}

function AddTrade({ onAdd }) {
  const [form, setForm] = useState({ ...EMPTY, date: new Date().toISOString().slice(0, 10) });
  const [error, setError] = useState("");
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));

  function submit(event) {
    event.preventDefault();
    const entry = num(form.entry), stop = num(form.stop), exit = num(form.exit), target = num(form.target);
    if (!form.date || [entry, stop, exit].some((v) => v == null || Number.isNaN(v))) { setError("Vul datum, entry, stop en exit in."); return; }
    if (entry === stop) { setError("Entry en stop mogen niet gelijk zijn."); return; }
    setError("");
    onAdd({
      id: `bt-${Date.now()}`,
      date: form.date, session: form.session, side: form.side, model: form.model.trim(),
      entry, stop, exit, target: target != null && !Number.isNaN(target) ? target : null,
      tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
      notes: form.notes.trim(),
    });
    setForm({ ...EMPTY, date: form.date });
  }

  return (
    <Panel icon={RiAddLine} title="Trade toevoegen" subtitle="Prijzen uit je replay. Het resultaat in R wordt automatisch berekend">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid gap-3 md:grid-cols-3">
          <Input label="Datum" type="date" value={form.date} onChange={set("date")} />
          <div className="flex flex-col gap-1.5">
            <span className="text-body-2-medium text-text-secondary">Richting</span>
            <SegmentedControl aria-label="Richting" selectedKeys={new Set([form.side])} onSelectionChange={(keys) => set("side")([...keys][0])}>
              <SegmentedControlItem id="long">Long</SegmentedControlItem>
              <SegmentedControlItem id="short">Short</SegmentedControlItem>
            </SegmentedControl>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-body-2-medium text-text-secondary">Sessie</span>
            <SegmentedControl aria-label="Sessie" selectedKeys={new Set([form.session])} onSelectionChange={(keys) => set("session")([...keys][0])}>
              {SESSIONS.map((s) => <SegmentedControlItem key={s} id={s}>{s}</SegmentedControlItem>)}
            </SegmentedControl>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Input label="Entry" inputMode="decimal" value={form.entry} onChange={set("entry")} />
          <Input label="Stop" inputMode="decimal" value={form.stop} onChange={set("stop")} />
          <Input label="Target (optioneel)" inputMode="decimal" value={form.target} onChange={set("target")} />
          <Input label="Exit" inputMode="decimal" value={form.exit} onChange={set("exit")} />
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Input label="Model" value={form.model} onChange={set("model")} placeholder="MMSM · IRL naar ERL" />
          <Input label="Confluences" value={form.tags} onChange={set("tags")} placeholder="H1 SMT, M5 Breaker, PDH sweep" hint="Gescheiden door komma's" />
        </div>
        <Input label="Notities" value={form.notes} onChange={set("notes")} placeholder="Wat zag je, wat leerde je?" />
        {error && <p role="alert" className="text-body-2-regular text-text-error-primary">{error}</p>}
        <div><Button type="submit" variant="primary" leadingIcon={RiAddLine}>Trade opslaan</Button></div>
      </form>
    </Panel>
  );
}

export default function BacktestSection() {
  const [trades, setTrades] = useState(loadTrades);
  const stats = useMemo(() => summarise(trades), [trades]);

  function update(next) { setTrades(next); saveTrades(next); }

  return (
    <>
      <Summary stats={stats} />
      <Panel title="Trades" subtitle="Nieuwste onderaan. Trade 1 en 2 zijn de MMSM-voorbeelden uit je screenshots">
        {trades.length === 0 ? <EmptyState>Nog geen backtest-trades. Voeg er hieronder een toe.</EmptyState> : (
          <div className="flex flex-col gap-3">
            {trades.map((t, i) => <TradeCard key={t.id} trade={t} index={i + 1} onDelete={() => update(trades.filter((x) => x.id !== t.id))} />)}
          </div>
        )}
      </Panel>
      <AddTrade onAdd={(t) => update([...trades, t])} />
    </>
  );
}
