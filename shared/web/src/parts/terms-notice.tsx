import type { Terms } from '@brainoid/shared-contract';
import { useState } from 'react';
import { getNextTerms } from '../terms.ts';
import { accountUrl } from '../urls.ts';
import { formatDay } from './format.ts';
import { TermsLinks } from './terms-links.tsx';

const STORED = 'brainoid-terms-notice';

/** 規約が変わる前の知らせ。どの画面でも上に出し、閉じたら、アカウントの画面にだけ残す。 */
export function TermsNotice() {
  const next = getNextTerms();
  const [isClosed, setIsClosed] = useState(() => next?.version === readClosed());
  if (!next || isClosed) return null;

  function close(version: string) {
    setIsClosed(true);
    try {
      localStorage.setItem(STORED, version);
    } catch {
      // 次に開いたときに、もう一度出るだけ。
    }
  }
  return (
    <aside className="notice calm" aria-label="規約の変更">
      <NextTerms terms={next} />
      <button type="button" onClick={() => close(next.version)}>
        閉じる
      </button>
    </aside>
  );
}

function readClosed(): string | null {
  try {
    return localStorage.getItem(STORED);
  } catch {
    return null;
  }
}

/** いつ、何が変わり、同意しないときはどうできるか。 */
export function NextTerms({ terms }: { terms: Terms }) {
  return (
    <div>
      <p>
        {formatDay(terms.version)}から、
        <TermsLinks terms={terms} />
        が変わります。同意しないときは、それまでに、
        <a href={accountUrl()}>アカウントの画面</a>から退会できます。
      </p>
      <p>変わること：{terms.changes}</p>
    </div>
  );
}
