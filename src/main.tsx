import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './app/App';
import { SessionProvider } from './app/session';
import { Toaster } from './components/ui';
import { applyTheme } from './lib/theme';
import './styles/index.css';

// CSP(script-src 'self')로 인라인 스크립트를 쓸 수 없으므로 첫 렌더 전에 여기서 테마를 적용한다
applyTheme();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 15_000 } },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <App />
        <Toaster />
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
