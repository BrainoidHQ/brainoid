import type { Person } from '@brainoid/account/contract';
import type { PublicConfig } from '@brainoid/shared-contract';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { prepareAi } from './ai.ts';
import { ApiError, isBriefWait, sessionApi } from './api.ts';
import { prepareContact } from './contact.ts';
import { prepareLogin } from './login.tsx';
import { Notice } from './parts/notice.tsx';
import { Rescue } from './parts/rescue.tsx';
import { preparePayments } from './payments.ts';
import { preparePlus } from './plus.ts';
import { prepareTerms } from './terms.ts';
import { prepareUrls } from './urls.ts';
import './styles.css';

/** 使っている途中で利用を止められたら、登録を確かめ直し、理由を見せる画面に切り替える（members.tsx）。 */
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

/** 製品の画面を始める。どの製品も、設定と、だれがログインしているかを受け取ってから、画面を出す。 */
export const boot = (
  open: (config: PublicConfig, person: Person | null) => ReactNode | Promise<ReactNode>,
): Promise<void> =>
  render(async () => {
    const [config, person] = await Promise.all([
      sessionApi.config(),
      prepareLogin(() => queries.clear()),
    ]);
    prepareUrls(config.urls);
    prepareAi(config);
    prepareContact(config.contactEmail);
    prepareTerms(config);
    preparePlus(config);
    preparePayments(config);
    return open(config, person);
  });

/** 用意ができたら、画面を出す。Brainoidのログインを使わない画面（admin/web）は、ここから始める。 */
export async function render(prepare: () => Promise<ReactNode>): Promise<void> {
  const container = document.getElementById('root');
  if (!container) throw new Error('#rootがありません');
  const root = createRoot(container);
  try {
    const app = await prepare();
    root.render(
      <StrictMode>
        <Rescue frame={(notice) => <main className="page">{notice}</main>}>
          <QueryClientProvider client={queries}>
            <BrowserRouter>{app}</BrowserRouter>
          </QueryClientProvider>
        </Rescue>
      </StrictMode>,
    );
  } catch (error) {
    root.render(
      <main className="page">
        <h1>画面を開けませんでした</h1>
        <Notice error={error} onRetry={() => location.reload()} />
      </main>,
    );
  }
}
