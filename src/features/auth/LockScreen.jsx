import { useState } from "react";
import { RiBookOpenLine, RiLockLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { checkPassword, setPassword } from "@/src/lib/workerAuth";

const MESSAGES = {
  wrong: "Dat wachtwoord klopt niet.",
  blocked: "Te veel pogingen. Probeer het over 15 minuten opnieuw.",
  offline: "Geen verbinding met de server. Probeer het opnieuw.",
};

export default function LockScreen() {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function unlock(event) {
    event.preventDefault();
    const candidate = value.trim();
    if (!candidate) return;
    setBusy(true);
    setError("");
    const result = await checkPassword(candidate);
    setBusy(false);
    if (result === "ok") setPassword(candidate);
    else setError(MESSAGES[result]);
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <form onSubmit={unlock} className="glass-panel flex w-full max-w-sm flex-col gap-5 p-6" aria-labelledby="lock-title">
        <div className="flex items-center gap-3">
          <span className="brand-symbol"><RiBookOpenLine size={23} /></span>
          <div>
            <h1 id="lock-title" className="text-title-3-medium text-text-primary">myjournal<span className="brand-period">.</span></h1>
            <p className="text-body-2-regular text-text-tertiary">Privé. Voer je wachtwoord in.</p>
          </div>
        </div>
        <Input label="Wachtwoord" type="password" value={value} onChange={setValue} autoComplete="current-password" isDisabled={busy} autoFocus />
        <p role="alert" className="min-h-5 text-body-2-regular text-text-error-primary">{error}</p>
        <Button type="submit" leadingIcon={RiLockLine} disabled={busy || !value.trim()}>{busy ? "Controleren…" : "Ontgrendel"}</Button>
      </form>
    </main>
  );
}
