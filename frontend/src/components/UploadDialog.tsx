import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import { SLUG_RE, formatBytes, slugify } from '../lib/format';
import { pickDefaultPack, usePacks } from '../lib/usePacks';
import { useToast } from '../toast';
import { Modal } from './Modal';
import { PackSelect } from './PackSelect';
import { TermsInput } from './TermsInput';

type Status = 'ready' | 'uploading' | 'done' | 'error';

interface Row {
  id: number;
  file: File;
  preview: string;
  name: string;
  terms: string[];
  description: string;
  status: Status;
  error?: string;
}

let nextId = 1;

/** Make `base` unique among `taken`, appending -2, -3… */
function uniqueName(base: string, taken: Set<string>): string {
  const stem = base || 'untitled';
  let name = stem;
  for (let i = 2; taken.has(name); i++) name = `${stem.slice(0, 60)}-${i}`;
  return name;
}

/** Admin upload: items go straight into the library (no review step). */
export function UploadDialog({ files, onClose }: { files: File[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [rows, setRows] = useState<Row[]>(() => {
    const taken = new Set<string>();
    return files.map((file) => {
      const name = uniqueName(slugify(file.name), taken);
      taken.add(name);
      return { id: nextId++, file, preview: URL.createObjectURL(file), name, terms: [], description: '', status: 'ready' as Status };
    });
  });

  // Release object URLs when the dialog goes away.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => () => rowsRef.current.forEach((r) => URL.revokeObjectURL(r.preview)), []);

  const patch = (id: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));

  // One pack for the whole batch. Until the list loads, or if nothing is chosen, it is the default pack.
  const packs = usePacks();
  const [packChoice, setPackChoice] = useState('');
  const pack = packChoice || pickDefaultPack(packs.data);

  const pending = rows.filter((r) => r.status === 'ready' || r.status === 'error');
  const nameProblem = (r: Row) =>
    !SLUG_RE.test(r.name)
      ? 'Use lowercase letters, digits, - or _'
      : rows.some((o) => o !== r && o.name === r.name && o.status !== 'done')
        ? 'Duplicate name in this batch'
        : null;
  const valid = pending.length > 0 && pending.every((r) => !nameProblem(r)) && pack !== '';

  const upload = useMutation({
    mutationFn: async () => {
      // Count results here: React state (and so rowsRef) hasn't re-rendered yet when onSuccess runs.
      let failed = 0;
      for (const r of rowsRef.current.filter((x) => x.status === 'ready' || x.status === 'error')) {
        patch(r.id, { status: 'uploading', error: undefined });
        try {
          await api.uploadMedia({ name: r.name, description: r.description, terms: r.terms, pack }, r.file);
          patch(r.id, { status: 'done' });
        } catch (err) {
          failed++;
          patch(r.id, { status: 'error', error: err instanceof ApiError ? err.message : 'Upload failed' });
        }
      }
      return { failed };
    },
    onSettled: () => qc.invalidateQueries(),
    onSuccess: ({ failed }) => {
      if (failed === 0) {
        const n = rowsRef.current.length;
        toast.show('success', `Added ${n} item${n === 1 ? '' : 's'}`);
        onClose();
      }
    },
    onError: (err) => toast.show('error', err.message),
  });

  const total = rows.length;
  const done = rows.filter((r) => r.status === 'done').length;
  const busy = upload.isPending;
  const title = useMemo(() => (total === 1 ? 'Add media' : `Add ${total} media`), [total]);

  return (
    <Modal title={title} onClose={busy ? () => undefined : onClose} wide>
      <label htmlFor="up-pack">Pack</label>
      <PackSelect id="up-pack" value={pack} packs={packs.data ?? []} onChange={setPackChoice} disabled={busy || done > 0} />
      <ul className="upload-list">
        {rows.map((r) => {
          const problem = r.status === 'done' ? null : nameProblem(r);
          return (
            <li key={r.id} className={`upload-row upload-${r.status}`}>
              <img src={r.preview} alt="" className="upload-thumb" />
              <div className="upload-fields">
                <div className="upload-top">
                  <input
                    className={`mono${problem ? ' invalid' : ''}`}
                    value={r.name}
                    onChange={(e) => patch(r.id, { name: e.target.value })}
                    disabled={busy || r.status === 'done'}
                    aria-label="Name"
                    spellCheck={false}
                  />
                  <span className="muted small">{formatBytes(r.file.size)}</span>
                  <span className={`status status-${r.status}`}>
                    {r.status === 'uploading' ? 'Uploading…' : r.status === 'done' ? 'Done' : ''}
                  </span>
                </div>
                {(problem || r.error) && <div className="error small">{problem ?? r.error}</div>}
                <TermsInput value={r.terms} onChange={(terms) => patch(r.id, { terms })} disabled={busy || r.status === 'done'} />
                <input
                  value={r.description}
                  onChange={(e) => patch(r.id, { description: e.target.value })}
                  placeholder="Description"
                  maxLength={1000}
                  disabled={busy || r.status === 'done'}
                  aria-label="Description"
                />
              </div>
            </li>
          );
        })}
      </ul>

      <div className="modal-foot">
        <span className="muted small">{done > 0 ? `${done} of ${total} added` : 'Converted to WebP and published straight away'}</span>
        <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
          {done > 0 ? 'Close' : 'Cancel'}
        </button>
        <button className="btn btn-primary" disabled={!valid || busy} onClick={() => upload.mutate()}>
          {busy ? 'Uploading…' : pending.length === total ? 'Add to library' : `Add ${pending.length} remaining`}
        </button>
      </div>
    </Modal>
  );
}
