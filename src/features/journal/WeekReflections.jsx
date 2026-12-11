import { useState } from "react";
import { TextArea } from "react-aria-components";
import { TextField, Input } from "@/components/base/input/input";
import { Label } from "@/components/base/input/label";
import { Button } from "@/components/base/buttons/button";
import { WORKER_URL } from "../../config";

const labels = { market: "Marktcontext", execution: "Uitvoering en setupkwaliteit", feeling: "Gevoel", lesson: "Eén les voor volgende week" };
const blank = Object.fromEntries(Object.keys(labels).map(key => [key, ""]));

function monday(date) {
  const day = new Date(date);
  day.setDate(day.getDate() - (day.getDay() + 6) % 7);
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");
}

export default function WeekReflections() {
  const [key, setKey] = useState("");
  const [week, setWeek] = useState(() => monday(new Date()));
  const [revision, setRevision] = useState(null);
  const [entry, setEntry] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);

  async function request(save, target = week) {
    setBusy(true);
    setMessage("");
    try {
      const url = new URL("reflections", WORKER_URL);
      url.searchParams.set("week", target);
      const response = await fetch(url, {
        method: save ? "PUT" : "GET", cache: "no-store", credentials: "omit", redirect: "error",
        headers: { Authorization: "Bearer " + key, ...(save && { "Content-Type": "application/json" }) },
        body: save ? JSON.stringify({ entry, revision }) : undefined,
      });
      if (!response.ok) {
        setMessage(response.status === 409 ? "Deze week is elders gewijzigd. Kopieer je concept en open de week opnieuw." :
          response.status === 401 || response.status === 403 ? "Toegang geweigerd." : "De privéopslag is niet beschikbaar.");
        return;
      }
      const result = await response.json();
      setRevision(result.revision);
      setWeek(target);
      if (!save) setEntry(result.entry ?? blank);
      setDirty(false);
      setMessage(save ? "Opgeslagen." : result.entry ? "Reflectie geopend." : "Nieuwe weekreflectie.");
    } catch { setMessage("Verbinding mislukt. Probeer het opnieuw."); }
    finally { setBusy(false); }
  }

  function move(offset) {
    if (dirty && !window.confirm("Niet-opgeslagen wijzigingen verwerpen?")) return;
    const date = new Date(week + "T12:00:00");
    date.setDate(date.getDate() + offset);
    request(false, monday(date));
  }

  return <div lang="nl" className="grid min-w-0 gap-4">
    {revision === null ? <form className="grid gap-3" onSubmit={event => { event.preventDefault(); request(false); }}>
      <Input label="Eigenaarsleutel" type="password" value={key} onChange={setKey} autoComplete="off" isDisabled={busy} />
      <Button type="submit" disabled={busy || !key}>Open privéreflecties</Button>
    </form> : <>
      <p className="text-headline-medium">Week van {new Date(week + "T12:00:00").toLocaleDateString("nl-NL", { dateStyle: "long" })}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => move(-7)}>Vorige week</Button>
        <Button variant="secondary" disabled={busy} onClick={() => move(7)}>Volgende week</Button>
        <Button variant="secondary" disabled={busy} onClick={() => move(0)}>Heropenen</Button>
      </div>
      <p className="text-body-regular">Typ of gebruik de dicteerfunctie van je toetsenbord.</p>
      {Object.entries(labels).map(([field, label]) => <TextField key={field} isDisabled={busy} value={entry[field]}
        onChange={value => { setEntry({ ...entry, [field]: value }); setDirty(true); setMessage(""); }}>
        <Label>{label}</Label>
        <TextArea rows={3} maxLength={4000} className="w-full rounded-xl border border-border-button-default bg-background-primary-default p-3 text-body-regular" />
      </TextField>)}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !dirty || !Object.values(entry).some(text => text.trim())} onClick={() => request(true)}>Opslaan</Button>
        <Button variant="secondary" disabled={busy} onClick={() => {
          if (dirty && !window.confirm("Niet-opgeslagen wijzigingen verwerpen?")) return;
          setKey(""); setEntry(blank); setDirty(false); setRevision(null); setMessage("");
        }}>Vergrendelen</Button>
      </div>
    </>}
    <p role="status" className="text-body-regular">{message}</p>
  </div>;
}
