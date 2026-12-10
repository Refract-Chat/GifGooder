import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api/client";
import type { Pack } from "../api/types";
import { SLUG_RE } from "../lib/format";
import { usePacks } from "../lib/usePacks";
import { useToast } from "../toast";
import { Modal } from "./Modal";

/** Admin: list packs, mark them NSFW, create new ones, delete empty ones. */
export function PacksDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const packs = usePacks(true);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [nsfw, setNsfw] = useState(false);

  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["packs"] }), qc.invalidateQueries({ queryKey: ["search"] })]);
  const fail = (err: Error) => toast.show("error", err.message);

  const create = useMutation({
    mutationFn: () => api.createPack({ id, name: name || id, nsfw }),
    onSuccess: async (p) => {
      toast.show("success", `Created “${p.name}”`);
      setId("");
      setName("");
      setNsfw(false);
      await refresh();
    },
    onError: fail,
  });
  const toggleNsfw = useMutation({
    mutationFn: (p: Pack) => api.updatePack(p.id, { nsfw: !p.nsfw }),
    onSuccess: refresh,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (p: Pack) => api.deletePack(p.id),
    onSuccess: async (_r, p) => {
      toast.show("success", `Deleted “${p.name}”`);
      await refresh();
    },
    onError: fail,
  });

  return (
    <Modal title="Packs" onClose={onClose} wide>
      <ul className="pack-list">
        {(packs.data ?? []).map((p) => (
          <li key={p.id} className="pack-row">
            <span className="pack-name">
              <strong>{p.name}</strong> <span className="mono small muted">{p.id}</span>
            </span>
            <span className="muted small">
              {p.count} item{p.count === 1 ? "" : "s"}
            </span>
            <label className="pack-nsfw">
              <input type="checkbox" checked={p.nsfw} disabled={toggleNsfw.isPending} onChange={() => toggleNsfw.mutate(p)} /> NSFW
            </label>
            <button className="btn btn-ghost btn-danger-text" disabled={p.count > 0 || remove.isPending} onClick={() => remove.mutate(p)}>
              Delete
            </button>
          </li>
        ))}
      </ul>

      <form
        className="pack-create"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}>
        <label htmlFor="pk-id">New pack id</label>
        <input
          id="pk-id"
          className={`mono${id && !SLUG_RE.test(id) ? " invalid" : ""}`}
          value={id}
          onChange={(e) => setId(e.target.value)}
          placeholder="reaction-faces"
          spellCheck={false}
          disabled={create.isPending}
        />
        <label htmlFor="pk-name">Name</label>
        <input
          id="pk-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Reaction faces"
          maxLength={100}
          disabled={create.isPending}
        />
        <label className="pack-nsfw">
          <input type="checkbox" checked={nsfw} onChange={(e) => setNsfw(e.target.checked)} disabled={create.isPending} /> NSFW (left out of
          search unless asked for)
        </label>
        <div className="modal-foot">
          <button className="btn btn-primary" disabled={!SLUG_RE.test(id) || create.isPending}>
            {create.isPending ? "Creating…" : "Create pack"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
