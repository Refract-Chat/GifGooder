import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { ApiError, api } from '../api/client';
import type { SubmissionInfo } from '../api/types';
import { PackSelect } from '../components/PackSelect';
import { TermsInput } from '../components/TermsInput';
import { formatBytes } from '../lib/format';

type Phase = 'form' | 'sending' | 'done';

const ACCEPT = 'image/gif,image/webp,image/png,image/jpeg';

/** The public face of the site: anyone can suggest a GIF. It goes to a review queue, never straight to the library. */
export default function SubmitPage() {
  const [info, setInfo] = useState<SubmissionInfo | null>(null);
  const [infoFailed, setInfoFailed] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [pack, setPack] = useState('');
  const [terms, setTerms] = useState<string[]>([]);
  const [description, setDescription] = useState('');
  const [phase, setPhase] = useState<Phase>('form');
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = 'Submit a GIF · gifgooder';
    api.submissionInfo().then(setInfo, () => setInfoFailed(true));
  }, []);

  // Show the chosen image from a local object URL; it never leaves the browser until submitted.
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const choose = (f: File | undefined) => {
    if (!f) return;
    setError(null);
    if (!f.type.startsWith('image/')) return setError('That file is not an image. Choose a GIF, WebP, PNG or JPEG.');
    if (info && f.size > info.maxBytes) return setError(`That file is ${formatBytes(f.size)}; the limit is ${formatBytes(info.maxBytes)}.`);
    setFile(f);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    choose(e.dataTransfer.files[0]);
  };

  const reset = () => {
    setFile(null);
    setTitle('');
    setPack('');
    setTerms([]);
    setDescription('');
    setError(null);
    setPhase('form');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setPhase('sending');
    setError(null);
    try {
      await api.submit({ name: title, description, terms, pack }, file);
      setPhase('done');
    } catch (err) {
      setPhase('form');
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    }
  };

  if (infoFailed) {
    return (
      <Shell>
        <p className="error">Can't reach the server right now. Please try again in a moment.</p>
      </Shell>
    );
  }
  if (!info) return <Shell>{null}</Shell>;
  if (!info.enabled) {
    return (
      <Shell>
        <p className="muted">Submissions are closed at the moment. Please check back later.</p>
      </Shell>
    );
  }

  if (phase === 'done') {
    return (
      <Shell>
        <div className="public-done">
          <h2>Thanks, it's in!</h2>
          <p className="muted">
            Your GIF was sent for review. It will show up in the library once someone approves it, so it won't appear straight away.
          </p>
          <button className="btn btn-primary" onClick={reset}>
            Submit another
          </button>
        </div>
      </Shell>
    );
  }

  const busy = phase === 'sending';
  return (
    <Shell>
      <form onSubmit={submit} className="public-form">
        <div
          className={`dropzone${over ? ' dropzone-over' : ''}${file ? ' dropzone-filled' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          {file && preview ? (
            <>
              <img src={preview} alt="Preview of your upload" className="dropzone-preview" />
              <div className="dropzone-file">
                <span className="mono">{file.name}</span>
                <span className="muted small">{formatBytes(file.size)}</span>
                <button type="button" className="btn btn-ghost" onClick={() => picker.current?.click()} disabled={busy}>
                  Choose a different file
                </button>
              </div>
            </>
          ) : (
            <button type="button" className="dropzone-empty" onClick={() => picker.current?.click()}>
              <strong>Drop a GIF here</strong>
              <span className="muted">or click to choose one (GIF, WebP, PNG or JPEG, up to {formatBytes(info.maxBytes)})</span>
            </button>
          )}
          <input
            ref={picker}
            type="file"
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              choose(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>

        <label htmlFor="title">
          Title <span className="optional">optional</span>
        </label>
        <input
          id="title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Surprised Pikachu"
          maxLength={100}
          disabled={busy}
          autoComplete="off"
        />

        {info.packs.length > 0 && (
          <>
            <label htmlFor="pack">
              Pack <span className="optional">optional</span>
            </label>
            <PackSelect id="pack" value={pack} packs={info.packs} onChange={setPack} disabled={busy} allLabel="Let the reviewer decide" />
          </>
        )}

        <label>
          Search terms <span className="optional">optional</span>
        </label>
        <TermsInput value={terms} onChange={setTerms} disabled={busy} placeholder="e.g. shocked, surprised" />

        <label htmlFor="what">
          What's happening? <span className="optional">optional</span>
        </label>
        <textarea
          id="what"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={1000}
          disabled={busy}
          placeholder="A short description of the reaction"
        />

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary public-submit" disabled={!file || busy}>
          {busy ? 'Sending…' : 'Submit for review'}
        </button>
        <p className="muted small">Submissions are reviewed before they appear. Don't upload anything you don't have the right to share.</p>
      </form>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="public">
      <div className="public-card">
        <h1>Submit a GIF</h1>
        <p className="muted public-lede">Suggest a reaction GIF for the library.</p>
        {children}
      </div>
    </main>
  );
}
