import { useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import { useSession } from "../session";

export function Login() {
  const { login } = useSession();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(token);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? "That token was not accepted. It may be invalid, expired or revoked."
          : err instanceof Error
            ? err.message
            : "Sign-in failed",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form className="login-card" onSubmit={submit}>
        <h1>gifgooder</h1>
        <p className="muted">Sign in with an access token.</p>
        <label htmlFor="token">Token</label>
        <textarea
          id="token"
          rows={4}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="eyJhbGciOiJIUzI1NiJ9…"
          spellCheck={false}
          autoComplete="off"
          autoFocus
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={busy || !token.trim()}>
          {busy ? "Checking…" : "Sign in"}
        </button>
        <p className="muted small">
          Issue one on the server with <code>yarn token:issue --role admin --sub you</code>.
        </p>
      </form>
    </main>
  );
}
