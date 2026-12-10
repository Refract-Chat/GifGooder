import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "../api/client";
import { saveBlob } from "../lib/format";
import { useImportLibrary } from "../lib/useImportLibrary";
import { useToast } from "../toast";
import { Modal } from "./Modal";

/** Move the whole library between instances as a zip. */
export function LibraryDialog({ total, onClose }: { total: number; onClose: () => void }) {
  const toast = useToast();
  const importLibrary = useImportLibrary();
  const fileInput = useRef<HTMLInputElement>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [importing, setImporting] = useState(false);

  const exportLibrary = useMutation({
    mutationFn: async () => {
      saveBlob(await api.exportLibrary(), `gifgooder-library-${new Date().toISOString().slice(0, 10)}.zip`);
    },
    onError: (err) => toast.show("error", err.message),
  });

  return (
    <Modal title="Import and export" onClose={onClose}>
      <p className="muted">
        The whole library (every approved item with its metadata) moves between instances as one zip. Items waiting for review are not
        included.
      </p>

      <h3>Export</h3>
      <p className="small muted">
        {total} item{total === 1 ? "" : "s"} in the library.
      </p>
      <button className="btn btn-primary" onClick={() => exportLibrary.mutate()} disabled={exportLibrary.isPending || total === 0}>
        {exportLibrary.isPending ? "Preparing…" : "Download library (.zip)"}
      </button>

      <h3>Import</h3>
      <p className="small muted">
        Adds everything in the zip to this library, creating any packs it doesn't have yet. Items whose name already exists in their pack
        are skipped, unless you choose to replace them. Nothing is ever deleted by an import.
      </p>
      <label className="check">
        <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} disabled={importing} />
        Replace existing items with the same name
      </label>
      <div className="row">
        <button className="btn" disabled={importing} onClick={() => fileInput.current?.click()}>
          {importing ? "Importing…" : "Choose a zip to import…"}
        </button>
      </div>
      <p className="small muted">You can also drop a library zip anywhere on the page (existing names are skipped).</p>
      <input
        ref={fileInput}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          setImporting(true);
          await importLibrary(f, { overwrite });
          setImporting(false);
        }}
      />
    </Modal>
  );
}
