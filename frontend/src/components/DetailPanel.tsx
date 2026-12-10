import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { MediaItem } from '../api/types';
import { formatBytes, formatDuration } from '../lib/format';
import { usePacks } from '../lib/usePacks';
import { useToast } from '../toast';
import { PackSelect } from './PackSelect';
import { TermsInput } from './TermsInput';

const sameTerms = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

export function DetailPanel({
  item,
  canEdit,
  onClose,
}: {
  item: MediaItem;
  canEdit: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [terms, setTerms] = useState(item.terms);
  const [description, setDescription] = useState(item.description);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const packs = usePacks();

  // Re-sync the form when a different item is selected or the server copy changes.
  useEffect(() => {
    setTerms(item.terms);
    setDescription(item.description);
    setConfirmDelete(false);
  }, [item.guid, item.updatedAt]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['search'] });
  const fail = (err: Error) => toast.show('error', err.message);

  const save = useMutation({
    mutationFn: () => api.updateMedia(item.guid, { terms, description }),
    onSuccess: () => {
      toast.show('success', 'Saved');
      return refresh();
    },
    onError: fail,
  });
  const replace = useMutation({
    mutationFn: (file: File) => api.replaceFile(item.guid, file),
    onSuccess: () => {
      toast.show('success', 'Image replaced');
      return refresh();
    },
    onError: fail,
  });
  const movePack = useMutation({
    mutationFn: (pack: string) => api.updateMedia(item.guid, { pack }),
    onSuccess: () => {
      toast.show('success', 'Moved to another pack');
      return refresh();
    },
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteMedia(item.guid),
    onSuccess: async () => {
      toast.show('success', `Deleted ${item.name}`);
      onClose();
      await qc.invalidateQueries();
    },
    onError: fail,
  });

  const dirty = description !== item.description || !sameTerms(terms, item.terms);
  const copy = (text: string, what: string) =>
    navigator.clipboard?.writeText(text).then(
      () => toast.show('info', `${what} copied`),
      () => toast.show('error', 'Could not copy'),
    );

  return (
    <aside className="panel" aria-label="Media details">
      <div className="panel-head">
        <h2 title={item.name}>{item.name}</h2>
        <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close details">
          ×
        </button>
      </div>

      <div className="preview">
        <img src={item.media.url} alt={item.description || item.name} />
      </div>

      <dl className="facts">
        <dt>Size</dt>
        <dd>
          {item.media.width}×{item.media.height} · {formatBytes(item.media.bytes)}
        </dd>
        <dt>Frames</dt>
        <dd>
          {item.media.frames} · {formatDuration(item.media.durationMs)}
        </dd>
        <dt>ID</dt>
        <dd className="mono">{item.guid}</dd>
      </dl>

      <label htmlFor="pack-move">Pack</label>
      <PackSelect
        id="pack-move"
        value={item.pack}
        packs={packs.data ?? []}
        onChange={(pack) => pack !== item.pack && movePack.mutate(pack)}
        disabled={!canEdit || movePack.isPending}
      />

      <div className="row">
        <button className="btn" onClick={() => copy(item.media.url, 'URL')}>
          Copy URL
        </button>
        <button className="btn" onClick={() => copy(item.guid, 'ID')}>
          Copy ID
        </button>
      </div>

      <label>Search terms</label>
      <TermsInput value={terms} onChange={setTerms} disabled={!canEdit} />

      <label htmlFor="desc">Description</label>
      <textarea
        id="desc"
        rows={3}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        readOnly={!canEdit}
        maxLength={1000}
        placeholder={canEdit ? 'What is happening in this reaction?' : ''}
      />

      {canEdit && (
        <>
          <div className="row">
            <button className="btn btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : 'Save changes'}
            </button>
            <button
              className="btn"
              disabled={replace.isPending}
              onClick={() => fileInput.current?.click()}
            >
              {replace.isPending ? 'Uploading…' : 'Replace image'}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="image/gif,image/webp,image/png,image/jpeg"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) replace.mutate(f);
              }}
            />
          </div>
          <div className="danger-zone">
            {confirmDelete ? (
              <>
                <span>Delete this permanently?</span>
                <button className="btn btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
                  Delete
                </button>
                <button className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button className="btn btn-ghost btn-danger-text" onClick={() => setConfirmDelete(true)}>
                Delete…
              </button>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
