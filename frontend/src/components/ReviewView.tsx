import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, api } from "../api/client";
import type { SubmissionItem } from "../api/types";
import { SLUG_RE, formatBytes, formatDuration, timeAgo } from "../lib/format";
import { pickDefaultPack, usePacks } from "../lib/usePacks";
import { useToast } from "../toast";
import { AuthImage } from "./AuthImage";
import { PackSelect } from "./PackSelect";
import { TermsInput } from "./TermsInput";

/**
 * The moderation queue: everything submitted through the public form, oldest first. The reviewer
 * sets the final name, terms and description and approves it into the library, or rejects it.
 */
export function ReviewView({ items, loading }: { items: SubmissionItem[]; loading: boolean }) {
  const [selected, setSelected] = useState<string | null>(null);
  const current = items.find((i) => i.guid === selected) ?? null;

  // Keep something selected so the queue can be worked through top to bottom.
  useEffect(() => {
    if (!current && items.length) setSelected(items[0]!.guid);
    if (!items.length) setSelected(null);
  }, [items, current]);

  /** After approving or rejecting, move on to the neighbour so the next one is ready. */
  const advance = (guid: string) => {
    const i = items.findIndex((x) => x.guid === guid);
    setSelected((items[i + 1] ?? items[i - 1])?.guid ?? null);
  };

  if (loading) return <main className="results empty muted">Loading…</main>;
  if (items.length === 0) {
    return (
      <main className="results empty">
        <h2>Nothing to review</h2>
        <p className="muted">New submissions from the public page appear here.</p>
      </main>
    );
  }

  return (
    <div className="content with-panel">
      <main className="results">
        <p className="count muted small">{items.length} waiting, oldest first</p>
        <div className="grid">
          {items.map((s) => (
            <button
              key={s.guid}
              className={`card${s.guid === selected ? " card-selected" : ""}`}
              onClick={() => setSelected(s.guid)}
              title={s.description || s.suggestedName}>
              <span className="card-img">
                <AuthImage
                  guid={s.guid}
                  kind="thumb"
                  width={s.width}
                  height={s.height}
                  alt={s.description || s.suggestedName || "submission"}
                />
              </span>
              <span className="card-name">{s.suggestedName || "untitled"}</span>
              <span className="card-pack">
                {s.width}×{s.height} · {timeAgo(s.createdAt)}
              </span>
            </button>
          ))}
        </div>
      </main>
      {current && <ReviewPanel key={current.guid} item={current} onResolved={() => advance(current.guid)} />}
    </div>
  );
}

function ReviewPanel({ item, onResolved }: { item: SubmissionItem; onResolved: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(item.suggestedName);
  const [terms, setTerms] = useState(item.terms);
  const [description, setDescription] = useState(item.description);
  const [error, setError] = useState<string | null>(null);
  const [confirmReject, setConfirmReject] = useState(false);
  // Starts on the submitter's suggestion, or the default pack when they gave none.
  const packs = usePacks();
  const [packChoice, setPackChoice] = useState(item.suggestedPack);
  const pack = packChoice || pickDefaultPack(packs.data);

  const nameOk = SLUG_RE.test(name);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["submissions"] }), qc.invalidateQueries({ queryKey: ["search"] })]);

  const approve = useMutation({
    mutationFn: () => api.approveSubmission(item.guid, { name, description, terms, pack }),
    onSuccess: async (m) => {
      toast.show("success", `Approved “${m.name}”`);
      onResolved();
      await refresh();
    },
    onError: (err) => setError(err instanceof ApiError || err instanceof Error ? err.message : "Could not approve"),
  });
  const reject = useMutation({
    mutationFn: () => api.rejectSubmission(item.guid),
    onSuccess: async () => {
      toast.show("info", "Rejected and deleted");
      onResolved();
      await refresh();
    },
    onError: (err) => toast.show("error", err.message),
  });
  const busy = approve.isPending || reject.isPending;

  return (
    <aside className="panel" aria-label="Review submission">
      <div className="panel-head">
        <h2>Review</h2>
        <span className="muted small">submitted {timeAgo(item.createdAt)}</span>
      </div>

      <div className="preview">
        <AuthImage guid={item.guid} kind="media" width={item.width} height={item.height} alt={item.description || "submission preview"} />
      </div>
      <dl className="facts">
        <dt>Size</dt>
        <dd>
          {item.width}×{item.height} · {formatBytes(item.bytes)}
        </dd>
        <dt>Frames</dt>
        <dd>
          {item.frames} · {formatDuration(item.durationMs)}
        </dd>
      </dl>

      <label htmlFor="rv-name">Name (unique in the library)</label>
      <input
        id="rv-name"
        className={`mono${name && !nameOk ? " invalid" : ""}`}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setError(null);
        }}
        placeholder="surprised-pikachu"
        spellCheck={false}
        disabled={busy}
      />
      {name && !nameOk && <div className="error small">Lowercase letters, digits, - or _ (max 64).</div>}

      <label htmlFor="rv-pack">Pack</label>
      <PackSelect id="rv-pack" value={pack} packs={packs.data ?? []} onChange={setPackChoice} disabled={busy} />

      <label>Search terms</label>
      <TermsInput value={terms} onChange={setTerms} disabled={busy} />

      <label htmlFor="rv-desc">Description</label>
      <textarea
        id="rv-desc"
        rows={3}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={1000}
        disabled={busy}
      />

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button className="btn btn-primary" disabled={!nameOk || !pack || busy} onClick={() => approve.mutate()}>
          {approve.isPending ? "Approving…" : "Approve"}
        </button>
        {confirmReject ? (
          <>
            <button className="btn btn-danger" disabled={busy} onClick={() => reject.mutate()}>
              Delete it
            </button>
            <button className="btn btn-ghost" onClick={() => setConfirmReject(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button className="btn btn-ghost btn-danger-text" disabled={busy} onClick={() => setConfirmReject(true)}>
            Reject…
          </button>
        )}
      </div>
    </aside>
  );
}
