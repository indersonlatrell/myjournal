import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RiArrowLeftSLine, RiArrowRightSLine, RiArrowRightUpLine, RiDeleteBinLine, RiImageAddLine } from "@remixicon/react";
import { Button, ButtonLink } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { cx } from "@/utils/cx";
import { WORKER_URL } from "../../config";
import { useFnStatus } from "@/src/features/account/RiskGauge";
import { EmptyState, Metric, Panel, Tile } from "@/src/features/journal/ui";
import { Field } from "@/src/features/journal/WeekField";
import { monday, shift, weekLabel } from "@/src/features/journal/weekUtils";

const ENDPOINT = new URL("week-outlook", WORKER_URL);
const IMAGE_ENDPOINT = new URL("week-outlook/image", WORKER_URL);
const draftKey = (week) => "myjournal_weekoutlook_draft_" + week;
const MAX_IMAGES = 12;
const UPLOAD_VALID_MS = 40 * 60 * 1000; // Notion drops an upload that isn't attached within the hour.

const PROFILES = [
  { id: "capital", label: "Kapitaal beheren", hint: "Beschermen wat er staat" },
  { id: "breakeven", label: "Break-even / uit drawdown", hint: "Terug naar nul" },
  { id: "profit", label: "Winst maken", hint: "Actief naar de target" },
];

const usd = (n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? "–" : (n < 0 ? "-$" : "$") + Math.abs(Math.round(n)).toLocaleString("nl-NL"));
const accountName = (a) => (a.account ? a.account.split(" — ")[0] : "Account");

// On Saturday and Sunday the coming week is the one to prepare.
function defaultWeek() {
  const now = new Date();
  const day = now.getDay();
  const thisWeek = monday(now);
  return day === 0 || day === 6 ? shift(thisWeek, 7) : thisWeek;
}

function snapshotOf(a) {
  if (!a) return "";
  const parts = [];
  if (a.balance != null) parts.push("saldo " + usd(a.balance));
  if (a.distanceToBreach != null) parts.push("buffer tot breach " + usd(a.distanceToBreach));
  if (a.profitTarget > 0 && a.currentProfit != null) parts.push(`winst ${usd(a.currentProfit)} van ${usd(a.profitTarget)}`);
  else if (a.currentProfit != null) parts.push("winst " + usd(a.currentProfit));
  return parts.join(" · ");
}

// Screenshots are scaled down before upload: a chart stays readable at 1800px and the file stays small.
async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  if (!blob) throw new Error("Afbeelding niet te lezen");
  return blob;
}

let imageKey = 0;
const nextKey = () => "img" + ++imageKey;

function AccountCard({ account, saved, data, readOnlyStats, onChange }) {
  const live = account;
  const tone = live && live.distanceToBreach != null && live.distanceToBreach <= 0 ? "text-text-error-primary" : undefined;
  return (
    <Tile className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-headline-medium text-text-primary">{data.name}</h3>
        {live?.type && (
          <span className="rounded-full border border-separator-border px-2 py-0.5 text-caption-1-semibold text-text-secondary">{live.type === "Evaluation" ? "Evaluatie" : "Funded"}</span>
        )}
      </div>

      {live && !readOnlyStats ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Metric label="Saldo" value={usd(live.balance)} />
          <Metric label="Buffer tot breach" value={usd(live.distanceToBreach)} valueClassName={tone} />
          <Metric label={live.profitTarget > 0 ? "Winst / target" : "Winst"} value={live.profitTarget > 0 ? `${usd(live.currentProfit)} / ${usd(live.profitTarget)}` : usd(live.currentProfit)} />
          <Metric label="Daglimiet over" value={live.dailyLossRemaining != null ? usd(live.dailyLossRemaining) : "–"} />
        </div>
      ) : saved ? (
        <p className="text-body-2-regular text-text-tertiary">Stand bij opslaan: {saved}</p>
      ) : (
        <p className="text-body-2-regular text-text-tertiary">Geen live gegevens voor dit account.</p>
      )}

      <div className="flex flex-col gap-2">
        <span className="text-body-2-medium text-text-primary">Mijn profiel deze week</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label={`Profiel voor ${data.name}`}>
          {PROFILES.map((p) => (
            <Button key={p.id} size="small" variant={data.profile === p.id ? "primary" : "secondary"} aria-pressed={data.profile === p.id}
              title={p.hint} onClick={() => onChange({ profile: data.profile === p.id ? null : p.id })}>{p.label}</Button>
          ))}
        </div>
      </div>

      <Input label="Risico per trade" placeholder="Bijv. 0,5% of $250" value={data.risk} onChange={(risk) => onChange({ risk })} maxLength={200} />
      <Field label="Toelichting" hint="Waarom dit profiel? Wat is je plan voor dit account?" rows={3} value={data.note} onChange={(note) => onChange({ note })} />
    </Tile>
  );
}

export default function WeekOutlook() {
  const [startWeek] = useState(defaultWeek);
  const [thisMonday] = useState(() => monday(new Date()));
  const [week, setWeek] = useState(startWeek);
  const [fields, setFields] = useState({});
  const [accountData, setAccountData] = useState({}); // name -> { profile, risk, note }
  const [savedSnapshots, setSavedSnapshots] = useState({});
  const [savedOnly, setSavedOnly] = useState([]); // accounts on the page that aren't live any more
  const [images, setImages] = useState([]);
  const [notionUrl, setNotionUrl] = useState(null);
  const [state, setState] = useState("loading"); // loading | idle | saving | error
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const [loadedWeek, setLoadedWeek] = useState(null);
  const [dragging, setDragging] = useState(false);
  const weekRef = useRef(week);
  const fileInput = useRef(null);
  const imagesRef = useRef(images);
  useEffect(() => { imagesRef.current = images; }, [images]);

  const { accounts: liveAccounts, loading: statusLoading } = useFnStatus(WORKER_URL);

  // Unique display names for the live accounts, in the order the Worker sends them.
  const live = useMemo(() => {
    const seen = new Map();
    return liveAccounts.map((a) => {
      const base = accountName(a);
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      return { name: n > 1 ? `${base} (${n})` : base, account: a };
    });
  }, [liveAccounts]);

  const isPast = week < thisMonday;
  const names = useMemo(() => {
    const list = live.map((l) => l.name);
    for (const name of savedOnly) if (!list.includes(name)) list.push(name);
    return list;
  }, [live, savedOnly]);

  const markDirty = useCallback(() => { setDirty(true); setMessage(""); }, []);
  const setField = useCallback((id, value) => { setFields((prev) => ({ ...prev, [id]: value })); markDirty(); }, [markDirty]);
  const setAccount = useCallback((name, patch) => {
    setAccountData((prev) => ({ ...prev, [name]: { profile: null, risk: "", note: "", ...prev[name], ...patch } }));
    markDirty();
  }, [markDirty]);

  function goToWeek(target) {
    if (target === week) return;
    setState("loading");
    setLoadedWeek(null);
    setMessage("");
    setWeek(target);
  }

  const revokeAll = useCallback((list) => list.forEach((i) => i.blob && URL.revokeObjectURL(i.url)), []);
  useEffect(() => () => revokeAll(imagesRef.current), [revokeAll]);

  const load = useCallback(async (target, { signal, useDraft = true } = {}) => {
    try {
      const url = new URL(ENDPOINT);
      url.searchParams.set("week", target);
      const response = await fetch(url, { signal, cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNotionUrl(null);
        setState("error");
        setMessage(result.code === "notion_access"
          ? "Notion geeft de Worker nog geen toegang tot Weekly Performance Review. Verbind de integratie met die database."
          : "Kon deze week niet laden uit Notion.");
        return;
      }
      let draft = null;
      if (useDraft) { try { draft = JSON.parse(localStorage.getItem(draftKey(target)) || "null"); } catch { /* ignore */ } }
      const savedAccounts = Object.fromEntries((result.accounts || []).map((a) => [a.name, a]));
      setNotionUrl(result.url);
      setSavedSnapshots(Object.fromEntries((result.accounts || []).map((a) => [a.name, a.snapshot])));
      setSavedOnly((result.accounts || []).map((a) => a.name));
      setImages((prev) => { revokeAll(prev); return (result.images || []).map((i) => ({ key: nextKey(), blockId: i.blockId, url: i.url, caption: i.caption })); });
      if (draft) {
        setFields(draft.fields || {});
        setAccountData(draft.accountData || {});
        setDirty(true);
        setMessage("Niet-opgeslagen concept teruggezet. Screenshots moet je opnieuw toevoegen.");
      } else {
        setFields(result.fields || {});
        setAccountData(Object.fromEntries(Object.entries(savedAccounts).map(([name, a]) => [name, { profile: a.profile, risk: a.risk, note: a.note }])));
        setDirty(false);
      }
      setLoadedWeek(target);
      setState("idle");
    } catch (error) {
      if (error.name === "AbortError") return;
      setState("error");
      setMessage("Geen verbinding. Je tekst blijft bewaard op dit apparaat.");
    }
  }, [revokeAll]);

  useEffect(() => {
    weekRef.current = week;
    const controller = new AbortController();
    (async () => { await load(week, { signal: controller.signal }); })();
    return () => controller.abort();
  }, [week, load]);

  // Unsaved text is kept per week. Screenshots can't be, so they are the one thing a reload loses.
  useEffect(() => {
    if (!dirty || loadedWeek !== week) return;
    try { localStorage.setItem(draftKey(week), JSON.stringify({ fields, accountData })); } catch { /* storage unavailable */ }
  }, [dirty, fields, accountData, week, loadedWeek]);

  const addFiles = useCallback(async (files) => {
    const picked = [...files].filter((f) => f.type.startsWith("image/"));
    if (!picked.length) return;
    const room = MAX_IMAGES - imagesRef.current.length;
    if (room <= 0) { setMessage(`Maximaal ${MAX_IMAGES} screenshots per week.`); return; }
    try {
      const blobs = await Promise.all(picked.slice(0, room).map(shrink));
      setImages((prev) => [...prev, ...blobs.map((blob) => ({ key: nextKey(), blob, url: URL.createObjectURL(blob), caption: "" }))]);
      setDirty(true);
      setMessage(picked.length > room ? `Maximaal ${MAX_IMAGES} screenshots, de rest is overgeslagen.` : "");
    } catch {
      setMessage("Een afbeelding kon niet worden gelezen.");
    }
  }, []);

  // Paste a screenshot straight from the clipboard.
  useEffect(() => {
    function onPaste(event) {
      const files = [...(event.clipboardData?.items || [])].filter((i) => i.kind === "file" && i.type.startsWith("image/")).map((i) => i.getAsFile()).filter(Boolean);
      if (!files.length) return;
      event.preventDefault();
      addFiles(files);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [addFiles]);

  function setCaption(key, caption) {
    setImages((prev) => prev.map((i) => (i.key === key ? { ...i, caption } : i)));
    markDirty();
  }
  function removeImage(key) {
    setImages((prev) => { const gone = prev.find((i) => i.key === key); if (gone?.blob) URL.revokeObjectURL(gone.url); return prev.filter((i) => i.key !== key); });
    markDirty();
  }

  async function uploadNew(image) {
    if (image.uploadId && Date.now() - image.uploadedAt < UPLOAD_VALID_MS) return image.uploadId;
    const url = new URL(IMAGE_ENDPOINT);
    url.searchParams.set("week", week);
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: image.blob });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.uploadId) throw Object.assign(new Error("upload"), { code: result.code });
    setImages((prev) => prev.map((i) => (i.key === image.key ? { ...i, uploadId: result.uploadId, uploadedAt: Date.now() } : i)));
    return result.uploadId;
  }

  async function save() {
    const target = week;
    setState("saving");
    setMessage("");
    try {
      const payloadImages = [];
      for (const image of images) {
        if (image.blockId) payloadImages.push({ blockId: image.blockId, caption: image.caption });
        else payloadImages.push({ uploadId: await uploadNew(image), caption: image.caption });
      }
      const payloadAccounts = names.map((name) => {
        const l = live.find((x) => x.name === name);
        const d = accountData[name] || {};
        return { name, profile: d.profile || null, risk: d.risk || "", note: d.note || "", snapshot: l && !isPast ? snapshotOf(l.account) : savedSnapshots[name] || "" };
      });
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ week: target, fields, accounts: payloadAccounts, images: payloadImages }),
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
      await load(target, { useDraft: false });
      setMessage("Opgeslagen in Notion.");
    } catch {
      setState("error");
      setMessage("Opslaan mislukt. Je tekst staat nog hier, probeer het opnieuw.");
    }
  }

  const busy = state === "loading" || state === "saving";
  const hasContent = Object.values(fields).some((v) => v?.trim()) || images.length > 0
    || Object.values(accountData).some((d) => d.profile || d.risk?.trim() || d.note?.trim());
  const heading = week === thisMonday ? "Deze week" : week === shift(thisMonday, 7) ? "Komende week" : "Week";

  return (
    <div lang="nl" className="flex min-w-0 flex-col gap-4">
      <Panel
        title={heading}
        subtitle={weekLabel(week)}
        action={<>
          <Button variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftSLine} aria-label="Vorige week" onClick={() => goToWeek(shift(week, -7))} />
          <Button variant="secondary" size="small" disabled={week === startWeek} onClick={() => goToWeek(startWeek)}>Komende week</Button>
          <Button variant="secondary" size="small" iconOnly leadingIcon={RiArrowRightSLine} aria-label="Volgende week" onClick={() => goToWeek(shift(week, 7))} />
        </>}
      />

      <Panel title="Wat verwacht ik?" subtitle="Je lezing van de markt voor deze week.">
        <Field label="Marktverwachting" hint="Bias, wat er volgens jou gaat gebeuren en waarom." rows={6} value={fields.expectation || ""} onChange={(v) => setField("expectation", v)} />
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Waar kijk ik naar uit?" hint="Events, levels, setups die je wilt zien." rows={5} value={fields.forward || ""} onChange={(v) => setField("forward", v)} />
          <Field label="Scenario's en belangrijke levels" hint="Als dit, dan dat. Bull, bear en range." rows={5} value={fields.scenarios || ""} onChange={(v) => setField("scenarios", v)} />
        </div>
      </Panel>

      <Panel title="Charts" subtitle="Plak een screenshot (Cmd+V), sleep afbeeldingen hierheen of kies ze. Geef elke chart een bijschrift.">
        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
          className={cx("flex flex-col items-center gap-2 rounded-xl border border-dashed border-border-button-default p-6 text-center", dragging && "bg-background-secondary-default")}
        >
          <RiImageAddLine size={22} className="text-foreground-icon-secondary" aria-hidden="true" />
          <p className="text-body-2-regular text-text-secondary">Plak, sleep of kies screenshots ({images.length} van {MAX_IMAGES})</p>
          <Button variant="secondary" size="small" disabled={images.length >= MAX_IMAGES} onClick={() => fileInput.current?.click()}>Kies afbeeldingen</Button>
          <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
        </div>
        {images.length > 0 && (
          <ul className="grid gap-4 md:grid-cols-2">
            {images.map((image, index) => (
              <li key={image.key} className="flex min-w-0 flex-col gap-3 rounded-xl border border-separator-border bg-background-primary-default p-3">
                <a href={image.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-md outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                  <img src={image.url} alt={image.caption || `Chart ${index + 1}`} className="max-h-72 w-full object-contain" />
                </a>
                <div className="flex items-end gap-2">
                  <Input className="min-w-0 flex-1" label="Bijschrift" placeholder="Bijv. NQ 4H, bias omhoog" value={image.caption} onChange={(v) => setCaption(image.key, v)} maxLength={300} />
                  <Button variant="secondary" iconOnly leadingIcon={RiDeleteBinLine} aria-label={`Verwijder chart ${index + 1}`} onClick={() => removeImage(image.key)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Mijn accounts" subtitle="De stand van elk account, en welk profiel je deze week speelt.">
        {statusLoading && !names.length ? <Skeleton className="h-40 w-full rounded-xl" /> : names.length ? (
          <div className="flex flex-col gap-4">
            {names.map((name) => (
              <AccountCard key={name} account={live.find((l) => l.name === name)?.account} saved={savedSnapshots[name]} readOnlyStats={isPast}
                data={{ profile: null, risk: "", note: "", ...accountData[name], name }} onChange={(patch) => setAccount(name, patch)} />
            ))}
          </div>
        ) : <EmptyState>Geen accounts gevonden in Account Status. Voeg ze toe in Notion, dan verschijnen ze hier.</EmptyState>}
      </Panel>

      <Panel title="Hoe ga ik traden?" subtitle="Je aanpak voor de week: wanneer je wel en niet handelt, en wat je laat liggen.">
        <Field label="Mijn plan" rows={5} value={fields.plan || ""} onChange={(v) => setField("plan", v)} />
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
