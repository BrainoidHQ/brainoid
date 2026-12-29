import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { prepareAi } from './ai.ts';
import { ApiError, api, isBriefWait } from './api.ts';
import { App } from './app.tsx';
import { AuthProvider, connectAuth } from './auth.tsx';
import { prepareContact } from './contact.ts';
import { Notice } from './parts/notice.tsx';
import { syncWith } from './sync/url.ts';
import './styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('#rootがありません');
const root = createRoot(container);

const queries = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // 権限や「見つからない」は、繰り返しても変わらない。通信と障害だけやり直す。
      retry: (count, error) =>
        count < 2 &&
        (!(error instanceof ApiError) ||
          ['offline', 'internal'].includes(error.code) ||
          isBriefWait(error, 10_000)),
      retryDelay: (count, error) =>
        Math.max(1_000 * 2 ** count, error instanceof ApiError ? error.retryAfterMs : 0),
    },
  },
});

try {
  const { auth: config, syncUrl, ai, contactEmail } = await api.config();
  const auth = connectAuth(config);
  syncWith(syncUrl);
  prepareAi(ai);
  prepareContact(contactEmail);
  root.render(
    <StrictMode>
      <QueryClientProvider client={queries}>
        <AuthProvider auth={auth} isLocal={config.emulatorUrl !== null}>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
} catch (error) {
  root.render(
    <main className="page">
      <Notice error={error} onRetry={() => location.reload()} />
    </main>,
  );
}
