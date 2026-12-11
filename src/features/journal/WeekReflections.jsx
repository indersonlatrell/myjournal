import { useCallback, useEffect, useState } from "react";
import { TextArea, TextField } from "react-aria-components";
import { RiArrowLeftSLine, RiArrowRightSLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Label } from "@/components/base/input/label";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { cx } from "@/utils/cx";
import { WORKER_URL } from "../../config";
import { signedR, signedUSD, toneClass } from "@/src/features/journal/format";
import { Metric, Panel, Tile } from "@/src/features/journal/ui";

const ENDPOINT = new URL("private-week-review", WORKER_URL);
// `id` must match the ids in worker/src/routes/weekReview.js.
const GUIDED = [
  { id: "worked", label: "Wat werkte goed?", hint: "Setups, momenten, gedrag dat je moet herhalen." },
  { id: "failed", label: "Wat werkte niet?", hint: "Waar liet je geld of rust liggen?" },
  { id: "recurring", label: "Herken je dit? Komt het terug?", hint: "Zo ja: wat ga je er deze keer echt aan doen?" },
  { id: "focus", label: "Mijn focus voor volgende week", hint: "Eén ding. Kort en concreet." },
];
const DEEPER = [
  { id: "tradeType", label: "Type trade dat wel of niet werkte" },
  { id: "market", label: "Markt die wel of niet werkte" },
  { id: "daytime", label: "Dag of tijd die wel of niet werkte" },
  { id: "entryEarly", label: "Te vroeg ingestapt?" },
  { id: "entryLate", label: "Te laat ingestapt?" },
  { id: "tpEarly", label: "Te vroeg winst genomen?" },
  { id: "tpLate", label: "Te laat winst genomen?" },
  { id: "stops", label: "Stops te strak?" },
  { id: "riskReward", label: "Slechte risk/reward trades genomen?" },
  { id: "risk", label: "Te veel of te weinig risico genomen?" },
  { id: "missed", label: "Trades gemist?" },
  { id: "deviation", label: "Afgeweken van je plan? Waarom en wat was de uitkomst?" },
];

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function monday(date) {
  const d = new Date(date);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return iso(d);
}
function shift(week, days) {
  const d = new Date(week + "T12:00:00");
  d.setDate(d.getDate() + days);
  return iso(d);
}
function weekLabel(week) {
  const start = new Date(week + "T12:00:00");
  const end = new Date(shift(week, 4) + "T12:00:00");
  const fmt = (d, opts) => d.toLocaleDateString("nl-NL", opts);
  return `${fmt(start, { day: "numeric", month: "short" })} – ${fmt(end, { day: "numeric", month: "short", year: "numeric" })}`;
}

function Field({ label, hint, value, onChange, rows = 4, className, children }) {
  return (
    <TextField className={cx("flex min-w-0 flex-col gap-1.5", className)} value={value} onChange={onChange}>
      <div className="flex items-center justify-between gap-2">
        <Label>{label}</Label>
        {children}
      </div>
      {hint && <p className="text-body-2-regular text-text-tertiary">{hint}</p>}
      <TextArea
        rows={rows}
        maxLength={4000}
        className="w-full resize-y rounded-xl border border-border-button-default bg-background-primary-default p-3 text-body-regular text-text-primary outline-none placeholder:text-text-placeholder focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      />
    </TextField>
  );
}

export default function WeekReflections() {
  const [candidate, setCandidate] = useState("");
  const [key, setKey] = useState("");
  const [message, setMessage] = useState("");
  const lock = useCallback((reason = "") => {
    setKey("");
    setCandidate("");
    setMessage(reason);
  }, []);
  if (key) return <ReviewEditor ownerKey={key} lock={lock} />;
  return <form className="grid gap-3" onSubmit={event => {
    event.preventDefault();
    setKey(candidate);
    setCandidate("");
  }}>
    <Input label="Eigenaarsleutel" type="password" value={candidate} onChange={setCandidate} autoComplete="off" />
    <Button type="submit" disabled={!candidate}>Open privéreflecties</Button>
    <p role="status">{message}</p>
  </form>;
}

function ReviewEditor({ ownerKey, lock }) {
  const thisWeek = monday(new Date());
  const [week, setWeek] = useState(thisWeek);
  const [fields, setFields] = useState({});
  const [rating, setRating] = useState(null);
  const [stats, setStats] = useState(null);
  const [revision, setRevision] = useState(null);
  const [state, setState] = useState("loading"); // loading | idle | saving | error
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);


  function goToWeek(target) {
    if (target === week) return;
    setState("loading");
    if (dirty && !window.confirm("Niet-opgeslagen wijzigingen verwerpen?")) return;
    setRevision(null);
    setFields({});
    setRating(null);
    setStats(null);
    setDirty(false);
    setMessage("");
    setWeek(target);
  }

  const setField = useCallback((id, value) => {
    setFields((prev) => ({ ...prev, [id]: value }));
    setDirty(true);
    setMessage("");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const url = new URL(ENDPOINT);
        url.searchParams.set("week", week);
        const response = await fetch(url, { signal: controller.signal, cache: "no-store", redirect: "error",
          headers: { "X-Reflection-Key": ownerKey } });
        if (controller.signal.aborted) return;
        if (response.status === 403) { lock("Toegang geweigerd."); return; }
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!Number.isSafeInteger(result.revision) || result.revision < 0 || !result.fields) throw new Error();
        setFields(result.fields);
        setRating(result.rating);
        setStats(result.stats);
        setRevision(result.revision);
        setState("idle");
      } catch {
        if (!controller.signal.aborted) lock("De privéopslag is niet beschikbaar.");
      }
    }
    load();
    return () => controller.abort();
  }, [week, ownerKey, lock]);

  async function save() {
    setState("saving");
    setMessage("");
    try {
      const url = new URL(ENDPOINT);
      url.searchParams.set("week", week);
      const response = await fetch(url, {
        method: "PUT", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json", "X-Reflection-Key": ownerKey },
        body: JSON.stringify({ revision, rating, fields }),
      });
      if (response.status === 403) { lock("Toegang geweigerd."); return; }
      if (response.status === 409) {
        setState("conflict");
        setMessage("Deze week is elders gewijzigd. Kopieer je concept en heropen de week.");
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result.revision !== revision + 1) throw new Error();
      setRevision(result.revision);
      setDirty(false);
      setState("idle");
      setMessage("Privé opgeslagen.");
    } catch {
      setState("error");
      setMessage("Opslaan mislukt. Je concept staat nog in dit scherm.");
    }
  }

  const busy = state === "loading" || state === "saving";
  const hasContent = rating || Object.values(fields).some((v) => v?.trim());
  const isCurrent = week === thisWeek;
  const winRate = stats?.trades ? Math.round((stats.wins / stats.trades) * 100) : null;

  return (
    <fieldset disabled={busy} lang="nl" className="flex min-w-0 flex-col gap-4">
      <Panel
        title={isCurrent ? "Deze week" : "Week"}
        subtitle={weekLabel(week)}
        action={<>
          <Button variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftSLine} aria-label="Vorige week" onClick={() => goToWeek(shift(week, -7))} />
          <Button variant="secondary" size="small" disabled={busy || isCurrent} onClick={() => goToWeek(thisWeek)}>Vandaag</Button>
          <Button variant="secondary" size="small" iconOnly leadingIcon={RiArrowRightSLine} aria-label="Volgende week" onClick={() => goToWeek(shift(week, 7))} />
        </>}
      >
        {state === "loading" && !stats ? <Skeleton className="h-16 w-full rounded-xl" /> : stats ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile><Metric label="Trades" value={stats.trades} hint={`${stats.wins} winst`} /></Tile>
            <Tile><Metric label="Win rate" value={winRate === null ? "–" : winRate + "%"} /></Tile>
            <Tile><Metric label="Net P&L" value={signedUSD(stats.netProfit)} valueClassName={toneClass(stats.netProfit)} /></Tile>
            <Tile><Metric label="Net R" value={signedR(stats.totalR)} valueClassName={toneClass(stats.totalR)} /></Tile>
          </div>
        ) : null}
      </Panel>

      <Panel title="Hoe was je week?" subtitle="Vertel het in je eigen woorden. Typ of gebruik de dicteerfunctie van je toetsenbord.">
        <div className="flex flex-col gap-2">
          <Label>Cijfer voor je week</Label>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Cijfer voor je week van 1 tot 10">
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <Button key={n} size="small" variant={rating === n ? "primary" : "secondary"} aria-pressed={rating === n}
                className="min-w-9" onClick={() => { setRating(rating === n ? null : n); setDirty(true); setMessage(""); }}>{n}</Button>
            ))}
          </div>
        </div>
        <Field label="Mijn week" rows={7} value={fields.story || ""} onChange={(v) => setField("story", v)} />
      </Panel>

      <Panel title="Wat leerde je?" subtitle="Kort is genoeg. Laat leeg wat niet past.">
        <div className="grid gap-4 md:grid-cols-2">
          {GUIDED.map(({ id, label, hint }) => (
            <Field key={id} label={label} hint={hint} rows={4} value={fields[id] || ""} onChange={(v) => setField(id, v)} />
          ))}
        </div>
      </Panel>

      <Panel as="details" className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
          <span>
            <span className="block text-headline-medium text-text-primary">Dieper graven</span>
            <span className="block text-body-2-regular text-text-tertiary">Optioneel. De vragen uit je Notion-sjabloon.</span>
          </span>
          <RiArrowRightSLine size={20} className="shrink-0 text-foreground-icon-secondary transition-transform group-open:rotate-90" aria-hidden="true" />
        </summary>
        <div className="grid gap-4 pt-4 md:grid-cols-2">
          {DEEPER.map(({ id, label }) => (
            <Field key={id} label={label} rows={2} value={fields[id] || ""} onChange={(v) => setField(id, v)} />
          ))}
        </div>
      </Panel>

      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 p-4">
        <p role="status" className={cx("text-body-2-regular", state === "error" ? "text-text-error-primary" : "text-text-secondary")}>
          {state === "saving" ? "Opslaan…" : message || (dirty ? "Wijzigingen nog niet opgeslagen." : revision > 0 ? "Privé opgeslagen." : "Nog niet opgeslagen.")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => {
            if (!dirty || window.confirm("Niet-opgeslagen wijzigingen verwerpen?")) lock();
          }}>Vergrendelen</Button>
          <Button disabled={busy || revision === null || !dirty || !hasContent || state === "conflict"} onClick={save}>Privé opslaan</Button>
        </div>
      </div>
    </fieldset>
  );
}
