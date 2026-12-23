import { useCallback, useEffect, useState } from "react";
import { NavLink, Route, Routes, useNavigate } from "react-router-dom";
import { api, setUnauthorizedHandler } from "./api.ts";
import { SunIcon } from "./components/Icons.tsx";
import { setTimeZone } from "./format.ts";
import { InfluxSettingsPage } from "./pages/InfluxSettings.tsx";
import { InstallationDetail } from "./pages/InstallationDetail.tsx";
import { InstallationForm } from "./pages/InstallationForm.tsx";
import { Login } from "./pages/Login.tsx";
import { Overview } from "./pages/Overview.tsx";

type State = "loading" | "login" | "nopassword" | "ok";

export function App() {
  const [state, setState] = useState<State>("loading");
  const navigate = useNavigate();

  const checkSession = useCallback(async () => {
    try {
      const s = await api<{ authenticated: boolean; timezone: string }>("GET", "/api/session");
      setTimeZone(s.timezone);
      setState("ok");
    } catch (err) {
      setState((err as { status?: number }).status === 503 ? "nopassword" : "login");
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler((status) => setState(status === 503 ? "nopassword" : "login"));
    void checkSession();
  }, [checkSession]);

  const logout = async () => {
    try {
      await api("POST", "/api/logout");
    } finally {
      setState("login");
      navigate("/");
    }
  };

  if (state === "loading") return <div className="login-wrap muted">Lädt …</div>;
  if (state === "nopassword")
    return (
      <div className="login-wrap">
        <div className="card login">
          <div className="brand">
            <SunIcon /> Solar-Log Exporter
          </div>
          <p>
            Die Oberfläche ist gesperrt, weil kein Admin-Passwort gesetzt ist. Setze die Umgebungsvariable{" "}
            <code>ADMIN_PASSWORD</code> und starte den Container neu.
          </p>
        </div>
      </div>
    );
  if (state === "login") return <Login onLoggedIn={() => void checkSession()} />;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <NavLink to="/" className="brand">
            <SunIcon /> <span className="brand-text">Solar-Log Exporter</span>
          </NavLink>
          <nav className="nav" aria-label="Hauptnavigation">
            <NavLink to="/" end>
              Übersicht
            </NavLink>
            <NavLink to="/influx">InfluxDB</NavLink>
          </nav>
          <button type="button" className="btn btn-ghost" onClick={() => void logout()}>
            Abmelden
          </button>
        </div>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/influx" element={<InfluxSettingsPage />} />
          <Route path="/installations/new" element={<InstallationForm />} />
          <Route path="/installations/:id" element={<InstallationDetail />} />
          <Route path="/installations/:id/edit" element={<InstallationForm />} />
          <Route
            path="*"
            element={
              <div className="card">
                <h1>Seite nicht gefunden</h1>
                <p className="muted">
                  Zurück zur <NavLink to="/">Übersicht</NavLink>.
                </p>
              </div>
            }
          />
        </Routes>
      </main>
    </>
  );
}
