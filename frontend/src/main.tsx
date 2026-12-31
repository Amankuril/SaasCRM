import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { AuthProvider } from './auth/AuthContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ConfirmHost } from './components/confirm';
import { announce, ToastProvider } from './components/feedback';
import { ApiError } from './lib/api';
import { BrandingProvider, applyStoredBranding } from './lib/branding';
import { LanguageGate, loadLanguage } from './lib/i18n';
import { startPwa } from './lib/pwa';
import { applyStoredTheme } from './lib/theme';
import './index.css';

applyStoredTheme();
applyStoredBranding();
startPwa();

/** `meta: { done: 'Saved' }` on a mutation shows that message when it succeeds; a function gets the mutation's variables. */
const mutationCache = new MutationCache({
  onSuccess: (_data, variables, _context, mutation) => {
    const done = mutation.meta?.done;
    if (done) announce(typeof done === 'function' ? done(variables as never) : done);
  },
});

const queryClient = new QueryClient({
  mutationCache,
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      // Do not hammer the API on permission/not-found errors.
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    },
  },
});

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: { done?: string | ((variables: never) => string) };
  }
}

void loadLanguage().then(() =>
 createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrandingProvider>
      <BrowserRouter>
        <AuthProvider>
          <ToastProvider>
            <ErrorBoundary>
              <LanguageGate>
                <App />
              </LanguageGate>
              <ConfirmHost />
            </ErrorBoundary>
          </ToastProvider>
        </AuthProvider>
      </BrowserRouter>
      </BrandingProvider>
    </QueryClientProvider>
  </StrictMode>,
));
