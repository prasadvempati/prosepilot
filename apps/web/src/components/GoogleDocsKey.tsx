import { useEffect, useState } from "react";
import { authHeaders } from "../hooks/useGrammarStore";

interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

// Lets a signed-in user create, copy and revoke the personal key the Google Docs add-on uses.
// The full key is shown once, right after it is created.
export function GoogleDocsKey() {
  const [open, setOpen] = useState(false);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await fetch("/v1/api-keys", { headers: await authHeaders() });
    const data = await res.json();
    if (!res.ok) {
      setMessage(data.message || "Could not load your keys.");
      return;
    }
    setKeys(data.keys || []);
  };

  useEffect(() => {
    if (open) load();
  }, [open]);

  const create = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/v1/api-keys", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ name: "Google Docs add-on" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.message || "Could not create a key.");
        return;
      }
      setNewKey(data.key);
      await load();
    } catch {
      setMessage("Could not reach ProsePilot. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/v1/api-keys/${id}`, { method: "DELETE", headers: await authHeaders() });
      if (!res.ok) {
        const data = await res.json();
        setMessage(data.message || "Could not revoke this key.");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  const activeCount = keys.filter((k) => !k.revokedAt).length;

  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="btn-icon text-sm px-3 py-2" aria-expanded={open}>
        Docs key
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-96 max-w-[90vw] bg-surface-0 border border-surface-200 rounded-xl shadow-lg p-5 z-50 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-ink-900">Google Docs add-on key</h2>
            <p className="text-sm text-ink-500">
              Paste this key into the add-on's Settings in Google Docs. It works like a password for the add-on, so keep it private.
            </p>
          </div>

          {newKey && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 space-y-2">
              <p className="text-sm text-amber-800">Copy this key now. It won't be shown again.</p>
              <code className="block break-all text-xs bg-white p-2 rounded border border-amber-200">{newKey}</code>
              <button
                onClick={() => navigator.clipboard?.writeText(newKey)}
                className="px-3 py-1.5 rounded-lg bg-brand-600 text-white text-sm"
              >
                Copy key
              </button>
            </div>
          )}

          <div className="flex items-center justify-between">
            <span className="text-sm text-ink-600">{activeCount} of 5 active keys</span>
            <button
              onClick={create}
              disabled={busy || activeCount >= 5}
              className="px-3 py-1.5 rounded-lg bg-brand-600 text-white text-sm disabled:opacity-50"
            >
              Create key
            </button>
          </div>

          {message && <p role="alert" className="text-sm text-red-600">{message}</p>}

          <ul className="space-y-2 max-h-56 overflow-y-auto">
            {keys.map((k) => (
              <li key={k.id} className="flex items-center justify-between gap-2 text-sm border-b border-surface-100 pb-2">
                <div className="min-w-0">
                  <div className="font-medium text-ink-900 truncate">{k.name}</div>
                  <div className="text-xs text-ink-500">
                    {k.prefix}… · {k.revokedAt ? "revoked" : k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleDateString()}` : "not used yet"}
                  </div>
                </div>
                {!k.revokedAt && (
                  <button onClick={() => revoke(k.id)} disabled={busy} className="text-sm text-red-600 disabled:opacity-50">
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
