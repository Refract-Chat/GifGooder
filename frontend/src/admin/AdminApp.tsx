import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { DetailPanel } from '../components/DetailPanel';
import { LibraryDialog } from '../components/LibraryDialog';
import { Login } from '../components/Login';
import { MediaGrid } from '../components/MediaGrid';
import { PackSelect } from '../components/PackSelect';
import { PacksDialog } from '../components/PacksDialog';
import { ReviewView } from '../components/ReviewView';
import { UploadDialog } from '../components/UploadDialog';
import { useDebounced } from '../lib/useDebounced';
import { useFileDrop } from '../lib/useFileDrop';
import { useImportLibrary } from '../lib/useImportLibrary';
import { usePacks } from '../lib/usePacks';
import { useSession } from '../session';
import { useToast } from '../toast';

const isZip = (f: File) => /\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed';
const isImage = (f: File) => f.type.startsWith('image/');

type View = 'library' | 'review';

function Workspace() {
  const { me, isAdmin, logout } = useSession();
  const toast = useToast();
  const importLibrary = useImportLibrary();
  const picker = useRef<HTMLInputElement>(null);

  const [view, setView] = useState<View>('library');
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 250);
  // Admins see NSFW packs by default, since they're the ones who review and file things; others must opt in.
  const [packFilter, setPackFilter] = useState('');
  const [showNsfw, setShowNsfw] = useState(isAdmin);
  const packs = usePacks();
  const [selected, setSelected] = useState<string | null>(null);
  const [uploadFiles, setUploadFiles] = useState<File[] | null>(null);
  const [showLibrary, setShowLibrary] = useState(false);
  const [showPacks, setShowPacks] = useState(false);

  const search = useInfiniteQuery({
    queryKey: ['search', q, packFilter, showNsfw],
    queryFn: ({ pageParam }) =>
      api.search({ q, pos: pageParam, packs: packFilter ? [packFilter] : undefined, includeNsfw: showNsfw }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.next ? Number(last.next) : undefined),
  });
  const items = useMemo(() => search.data?.pages.flatMap((p) => p.results) ?? [], [search.data]);
  const total = search.data?.pages[0]?.total ?? 0;
  const selectedItem = items.find((i) => i.guid === selected) ?? null;

  // The queue is admin-only; poll so a new submission shows up on the tab badge without a reload.
  const pending = useQuery({ queryKey: ['submissions'], queryFn: api.submissions, enabled: isAdmin, refetchInterval: 30_000 });
  const pendingCount = pending.data?.total ?? 0;

  useEffect(() => {
    document.title = pendingCount ? `(${pendingCount}) gifgooder admin` : 'gifgooder admin';
  }, [pendingCount]);

  const dragging = useFileDrop(isAdmin, (files) => {
    const zips = files.filter(isZip);
    const images = files.filter(isImage);
    if (zips.length) void zips.reduce((p, z) => p.then(() => void importLibrary(z)), Promise.resolve());
    if (images.length && !uploadFiles) setUploadFiles(images);
    if (!zips.length && !images.length) toast.show('error', 'Drop images (GIF, WebP, PNG, JPEG) or a library .zip');
  });

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">gifgooder</span>
        {isAdmin && (
          <nav className="tabs" aria-label="Sections">
            <button className={`tab${view === 'library' ? ' tab-active' : ''}`} onClick={() => setView('library')}>
              Library
            </button>
            <button className={`tab${view === 'review' ? ' tab-active' : ''}`} onClick={() => setView('review')}>
              Review
              {pendingCount > 0 && <span className="count-badge">{pendingCount}</span>}
            </button>
          </nav>
        )}
        {view === 'library' && (
          <>
            <input
              className="search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name, term or description…"
              aria-label="Search"
            />
            <PackSelect id="pack-filter" value={packFilter} packs={packs.data ?? []} onChange={setPackFilter} allLabel="All packs" />
            <label className="nsfw-toggle">
              <input type="checkbox" checked={showNsfw} onChange={(e) => setShowNsfw(e.target.checked)} /> NSFW
            </label>
          </>
        )}
        <span className="spacer" />
        {isAdmin && (
          <>
            <button className="btn btn-primary" onClick={() => picker.current?.click()}>
              Add media
            </button>
            <button className="btn" onClick={() => setShowPacks(true)}>
              Packs
            </button>
            <button className="btn" onClick={() => setShowLibrary(true)}>
              Import / export
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              accept="image/gif,image/webp,image/png,image/jpeg"
              hidden
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (files.length) setUploadFiles(files);
              }}
            />
          </>
        )}
        <span className="who" title={`token ${me?.jti}`}>
          {me?.sub} <span className="role">{me?.role}</span>
        </span>
        <button className="btn btn-ghost" onClick={logout}>
          Sign out
        </button>
      </header>

      {view === 'review' && isAdmin ? (
        <ReviewView items={pending.data?.submissions ?? []} loading={pending.isPending} />
      ) : (
        <div className={`content${selectedItem ? ' with-panel' : ''}`}>
          <main className="results">
            {search.isError ? (
              <div className="empty">
                <p className="error">{search.error.message}</p>
                <button className="btn" onClick={() => search.refetch()}>
                  Retry
                </button>
              </div>
            ) : search.isPending ? (
              <div className="empty muted">Loading…</div>
            ) : items.length === 0 ? (
              <div className="empty">
                {q ? (
                  <p className="muted">Nothing matches that.</p>
                ) : (
                  <>
                    <h2>The library is empty</h2>
                    <p className="muted">
                      {isAdmin
                        ? 'Drop GIFs here to add them, drop a library .zip to import one, or approve what people have submitted.'
                        : 'An admin needs to add some media first.'}
                    </p>
                  </>
                )}
              </div>
            ) : (
              <>
                <p className="count muted small">
                  {total} item{total === 1 ? '' : 's'}
                  {q ? ` matching “${q}”` : ''}
                </p>
                <MediaGrid items={items} selectedGuid={selected} onSelect={(g) => setSelected(g === selected ? null : g)} />
                {search.hasNextPage && (
                  <div className="more">
                    <button className="btn" onClick={() => search.fetchNextPage()} disabled={search.isFetchingNextPage}>
                      {search.isFetchingNextPage ? 'Loading…' : 'Load more'}
                    </button>
                  </div>
                )}
              </>
            )}
          </main>

          {selectedItem && (
            <DetailPanel key={selectedItem.guid} item={selectedItem} canEdit={isAdmin} onClose={() => setSelected(null)} />
          )}
        </div>
      )}

      {dragging && (
        <div className="drop-overlay" aria-hidden>
          <div>
            <strong>Drop to add</strong>
            <span>GIF, WebP, PNG or JPEG images, or a library .zip to import</span>
          </div>
        </div>
      )}

      {uploadFiles && <UploadDialog files={uploadFiles} onClose={() => setUploadFiles(null)} />}
      {showLibrary && <LibraryDialog total={total} onClose={() => setShowLibrary(false)} />}
      {showPacks && <PacksDialog onClose={() => setShowPacks(false)} />}
    </div>
  );
}

export default function AdminApp() {
  const { status } = useSession();
  if (status === 'checking') return <div className="splash muted">Loading…</div>;
  if (status === 'anonymous') return <Login />;
  return <Workspace />;
}
