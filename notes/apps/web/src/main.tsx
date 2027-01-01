import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { prepareAi } from './ai.ts';
import { ApiError, api, isBriefWait } from './api.ts';
import { App } from './app.tsx';
import { AuthProvider, connectAuth } from './auth.tsx';
import { prepareContact } from './contact.ts';
import { prepareImages } from './images/available.ts';
import { Notice } from './parts/notice.tsx';
import { Rescue } from './parts/rescue.tsx';
import { prepareSignup } from './signup.ts';
import { syncWith } from './sync/url.ts';
import { prepareTerms } from './terms.ts';
import './styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('#rootがありません');
const root = createRoot(container);

/** 使っている途中で利用を止められたら、登録を確かめ直し、理由を見せる画面に切り替える（app.tsx）。 */
function recheckSession(error: unknown) {
  if (error instanceof ApiError && error.code === 'account_disabled') {
    void queries.invalidateQueries({ queryKey: ['session'] });
  }
}

const queries = new QueryClient({
  queryCache: new QueryCache({
    // 登録の確認そのものが断られたときは、もう画面に出ている。
    onError: (error, { queryKey }) => queryKey[0] !== 'session' && recheckSession(error),
  }),
  mutationCache: new MutationCache({ onError: recheckSession }),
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
  const {
    auth: config,
    syncUrl,
    ai,
    recordings,
    usesBalance,
    images,
    tidying,
    inviteOnly,
    contactEmail,
    ...terms
  } = await api.config();
  const auth = connectAuth(config);
  syncWith(syncUrl);
  prepareAi({ ai, recordings, usesBalance, tidying });
  prepareImages(images, recordings);
  prepareSignup(inviteOnly);
  prepareContact(contactEmail);
  prepareTerms(terms);
  root.render(
    <StrictMode>
      <Rescue frame={(notice) => <main className="page">{notice}</main>}>
        <QueryClientProvider client={queries}>
          <AuthProvider
            auth={auth}
            isLocal={config.emulatorUrl !== null}
            providers={config.providers}
          >
            <BrowserRouter>
              <App />
            </BrowserRouter>
          </AuthProvider>
        </QueryClientProvider>
      </Rescue>
    </StrictMode>,
  );
} catch (error) {
  root.render(
    <main className="page">
      <Notice error={error} onRetry={() => location.reload()} />
    </main>,
  );
}
