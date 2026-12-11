import { useCallback, useEffect, useRef, useState } from "react";
import { TextArea, TextField } from "react-aria-components";
import { RiArrowLeftSLine, RiArrowRightSLine, RiArrowRightUpLine, RiMicLine, RiStopCircleLine } from "@remixicon/react";
import { Button, ButtonLink } from "@/components/base/buttons/button";
import { Label } from "@/components/base/input/label";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { cx } from "@/utils/cx";
import { WORKER_URL } from "../../config";
import { signedR, signedUSD, toneClass } from "@/src/features/journal/format";
import { Metric, Panel, Tile } from "@/src/features/journal/ui";

const ENDPOINT = new URL("week-review", WORKER_URL);
const draftKey = (week) => "myjournal_weekreview_draft_" + week;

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

// Dictation through the browser's speech recognition. Hidden where it isn't supported.
function useDictation(onText) {
  const [listening, setListening] = useState(false);
  const recognition = useRef(null);
  const Supported = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);

  const stop = useCallback(() => { recognition.current?.stop(); }, []);
  const start = useCallback(() => {
    if (!Supported) return;
    const rec = new Supported();
    rec.lang = "nl-NL";
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) onText(event.results[i][0].transcript.trim());
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognition.current = rec;
    rec.start();
    setListening(true);
  }, [Supported, onText]);

  useEffect(() => () => recognition.current?.abort(), []);
  return { supported: !!Supported, listening, start, stop };
}

export default function WeekReflections() {
  const thisWeek = monday(new Date());
  const [week, setWeek] = useState(thisWeek);
  const [fields, setFields] = useState({});
  const [rating, setRating] = useState(null);
  const [stats, setStats] = useState(null);
  const [notionUrl, setNotionUrl] = useState(null);
  const [state, setState] = useState("loading"); // loading | idle | saving | error
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const [loadedWeek, setLoadedWeek] = useState(null);
  const weekRef = useRef(week);

  function goToWeek(target) {
    if (target === week) return;
    setState("loading");
    setLoadedWeek(null);
    setMessage("");
    setWeek(target);
  }

  const setField = useCallback((id, value) => {
    setFields((prev) => ({ ...prev, [id]: value }));
    setDirty(true);
    setMessage("");
  }, []);

  const dictation = useDictation(useCallback((text) => {
    setFields((prev) => ({ ...prev, story: ((prev.story || "") + " " + text).trim() }));
    setDirty(true);
  }, []));

  // Keep an unsaved draft per week, so switching week or closing the tab loses nothing.
  useEffect(() => {
    if (!dirty || loadedWeek !== week) return;
    try { localStorage.setItem(draftKey(week), JSON.stringify({ fields, rating })); } catch { /* storage unavailable */ }
  }, [dirty, fields, rating, week, loadedWeek]);

  useEffect(() => {
    weekRef.current = week;
    const controller = new AbortController();
    (async () => {
      try {
        const url = new URL(ENDPOINT);
        url.searchParams.set("week", week);
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          setStats(null);
          setNotionUrl(null);
          setState("error");
          setMessage(result.code === "notion_access"
            ? "Notion geeft de Worker nog geen toegang tot Weekly Performance Review. Verbind de integratie met die database."
            : "Kon deze week niet laden uit Notion.");
          return;
        }
        let draft = null;
        try { draft = JSON.parse(localStorage.getItem(draftKey(week)) || "null"); } catch { /* ignore */ }
        setStats(result.stats);
        setNotionUrl(result.url);
        if (draft) {
          setFields(draft.fields || {});
          setRating(draft.rating ?? null);
          setDirty(true);
          setMessage("Niet-opgeslagen concept teruggezet.");
        } else {
          setFields(result.fields || {});
          setRating(result.rating ?? null);
          setDirty(false);
        }
        setLoadedWeek(week);
        setState("idle");
      } catch (error) {
        if (error.name === "AbortError") return;
        setState("error");
        setMessage("Geen verbinding. Je tekst blijft bewaard op dit apparaat.");
      }
    })();
    return () => controller.abort();
  }, [week]);

  async function save() {
    const target = week;
    setState("saving");
    setMessage("");
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ week: target, rating, fields }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setState("error");
        setMessage(result.code === "notion_access"
          ? "Notion geeft de Worker nog geen toegang tot Weekly Performance Review."
          : "Opslaan mislukt. Je tekst staat nog hier, probeer het opnieuw.");
        return;
      }
      try { localStorage.removeItem(draftKey(target)); } catch { /* ignore */ }
      if (weekRef.current !== target) return;
      setNotionUrl(result.url);
      setDirty(false);
      setState("idle");
      setMessage("Opgeslagen in Notion.");
    } catch {
      setState("error");
      setMessage("Geen verbinding. Je tekst blijft bewaard op dit apparaat.");
    }
  }

  const busy = state === "loading" || state === "saving";
  const hasContent = rating || Object.values(fields).some((v) => v?.trim());
  const isCurrent = week === thisWeek;
  const winRate = stats?.trades ? Math.round((stats.wins / stats.trades) * 100) : null;

  return (
    <div lang="nl" className="flex min-w-0 flex-col gap-4">
      <Panel
        title={isCurrent ? "Deze week" : "Week"}
        subtitle={weekLabel(week)}
        action={<>
          <Button variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftSLine} aria-label="Vorige week" onClick={() => goToWeek(shift(week, -7))} />
          <Button variant="secondary" size="small" disabled={isCurrent} onClick={() => goToWeek(thisWeek)}>Vandaag</Button>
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

      <Panel title="Hoe was je week?" subtitle="Vertel het in je eigen woorden. Typ, of gebruik de microfoon.">
        <div className="flex flex-col gap-2">
          <Label>Cijfer voor je week</Label>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Cijfer voor je week van 1 tot 10">
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <Button key={n} size="small" variant={rating === n ? "primary" : "secondary"} aria-pressed={rating === n}
                className="min-w-9" onClick={() => { setRating(rating === n ? null : n); setDirty(true); setMessage(""); }}>{n}</Button>
            ))}
          </div>
        </div>
        <Field label="Mijn week" rows={7} value={fields.story || ""} onChange={(v) => setField("story", v)}>
          {dictation.supported && (
            <Button variant="secondary" size="small" leadingIcon={dictation.listening ? RiStopCircleLine : RiMicLine}
              onClick={dictation.listening ? dictation.stop : dictation.start}>
              {dictation.listening ? "Stop" : "Spreek in"}
            </Button>
          )}
        </Field>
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
          {state === "saving" ? "Opslaan…" : message || (dirty ? "Wijzigingen nog niet opgeslagen." : notionUrl ? "Staat in Notion." : "Nog niet opgeslagen.")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {notionUrl && (
            <ButtonLink href={notionUrl} target="_blank" rel="noreferrer" variant="secondary" trailingIcon={RiArrowRightUpLine}>Open in Notion</ButtonLink>
          )}
          <Button disabled={busy || !hasContent || state === "error" && !dirty} onClick={save}>Opslaan in Notion</Button>
        </div>
      </div>
    </div>
  );
}
