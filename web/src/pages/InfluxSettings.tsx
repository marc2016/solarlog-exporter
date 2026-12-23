import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type FieldErrors, type InfluxSettings, type TestResult } from "../api.ts";
import { Field, Notice } from "../components/Field.tsx";
import { PlugIcon } from "../components/Icons.tsx";
import { SecretInput, secretPayload, type SecretState } from "../components/SecretInput.tsx";

export function InfluxSettingsPage() {
  const [stored, setStored] = useState<InfluxSettings | null>(null);
  const [url, setUrl] = useState("");
  const [org, setOrg] = useState("");
  const [bucket, setBucket] = useState("");
  const [token, setToken] = useState<SecretState>({ mode: "set", value: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [formKey, setFormKey] = useState(0);

  const apply = (s: InfluxSettings) => {
    setStored(s);
    setUrl(s.url);
    setOrg(s.org);
    setBucket(s.bucket);
    setToken(s.tokenSet ? { mode: "keep" } : { mode: "set", value: "" });
    setFormKey((k) => k + 1);
  };

  useEffect(() => {
    api<InfluxSettings>("GET", "/api/influx")
      .then(apply)
      .catch((err: Error) => setMessage({ kind: "error", text: err.message }));
  }, []);

  const body = () => {
    const t = secretPayload(token);
    return { url, org, bucket, ...(t === undefined ? {} : { token: t }) };
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    setErrors({});
    try {
      apply(await api<InfluxSettings>("PUT", "/api/influx", body()));
      setMessage({
        kind: "ok",
        text: "Gespeichert. Die nächsten Importe schreiben mit diesen Einstellungen.",
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        setMessage({
          kind: "error",
          text: Object.keys(err.fields).length > 0 ? "Bitte die markierten Felder prüfen." : err.message,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await api<TestResult>("POST", "/api/influx/test", body()));
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fields).length > 0) setErrors(err.fields);
      setTestResult({ ok: false, error: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  if (!stored && !message) return <p className="muted">Lädt …</p>;
  const inv = (k: string) => (errors[k] ? true : undefined);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>InfluxDB</h1>
          <div className="sub">
            Eine gemeinsame InfluxDB 2 für alle Anlagen. Jede Anlage schreibt mit ihrem eigenen Tag{" "}
            <code>system</code>.
          </div>
        </div>
      </div>
      <form className="card form" onSubmit={(e) => void submit(e)} noValidate>
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
        <Field id="url" label="URL" error={errors.url} hint="z. B. http://influxdb:8086">
          <input
            id="url"
            type="url"
            value={url}
            aria-invalid={inv("url")}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <div className="form-row">
          <Field id="org" label="Organisation" error={errors.org}>
            <input
              id="org"
              type="text"
              value={org}
              aria-invalid={inv("org")}
              onChange={(e) => setOrg(e.target.value)}
            />
          </Field>
          <Field id="bucket" label="Bucket" error={errors.bucket}>
            <input
              id="bucket"
              type="text"
              value={bucket}
              aria-invalid={inv("bucket")}
              onChange={(e) => setBucket(e.target.value)}
            />
          </Field>
        </div>
        <Field
          id="token"
          label="API-Token"
          error={errors.token}
          hint="Braucht Lese- und Schreibrechte auf den Bucket."
        >
          <SecretInput
            key={formKey}
            id="token"
            isSet={Boolean(stored?.tokenSet)}
            value={token}
            onChange={setToken}
            invalid={Boolean(errors.token)}
          />
        </Field>
        <div>
          <button type="button" className="btn" onClick={() => void test()} disabled={testing}>
            <PlugIcon /> {testing ? "Teste …" : "Verbindung testen"}
          </button>
          {testResult && (
            <div className="test-result">
              <Notice kind={testResult.ok ? "ok" : "error"}>
                {testResult.ok ? testResult.message : testResult.error}
              </Notice>
            </div>
          )}
        </div>
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Speichert …" : "Speichern"}
          </button>
        </div>
      </form>
    </div>
  );
}
