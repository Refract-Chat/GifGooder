import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from '../session';
import { ToastProvider } from '../toast';
import AdminApp from './AdminApp';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 15_000 } },
});

/** Everything the admin app needs, kept out of the public page's bundle. */
export default function AdminEntry() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SessionProvider>
          <AdminApp />
        </SessionProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
