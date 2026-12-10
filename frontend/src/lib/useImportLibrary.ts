import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { api } from '../api/client';
import { useToast } from '../toast';

/** Merge a library zip into this instance and report what happened. */
export function useImportLibrary() {
  const qc = useQueryClient();
  const toast = useToast();

  return useCallback(
    async (file: File, opts: { overwrite: boolean } = { overwrite: false }) => {
      const progress = toast.show('info', `Importing ${file.name}…`, { sticky: true });
      try {
        const r = await api.importLibrary(file, opts.overwrite);
        const parts = [`${r.imported} added`];
        if (r.packsCreated) parts.push(`${r.packsCreated} new pack${r.packsCreated === 1 ? '' : 's'}`);
        if (r.replaced) parts.push(`${r.replaced} replaced`);
        if (r.skipped.length) parts.push(`${r.skipped.length} skipped (name already exists in its pack)`);
        toast.show(r.skipped.length ? 'info' : 'success', `Imported: ${parts.join(', ')}`);
        await qc.invalidateQueries();
        return r;
      } catch (err) {
        toast.show('error', `Import failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      } finally {
        toast.dismiss(progress);
      }
    },
    [qc, toast],
  );
}
