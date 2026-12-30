import type { Terms } from '@brainoid/contract';
import { getTerms } from '../terms.ts';

export function TermsLinks({ terms }: { terms: Terms }) {
  return (
    <>
      <a href={terms.url} target="_blank" rel="noreferrer">
        利用規約
      </a>
      と
      <a href={terms.privacyUrl} target="_blank" rel="noreferrer">
        プライバシーポリシー
      </a>
    </>
  );
}

/** 登録の入口にもなるボタンの近くに置く。文書を決めていないサーバーでは、何も出さない。 */
export function AgreementNote({ action }: { action: string }) {
  const terms = getTerms();
  return (
    terms && (
      <p className="aside">
        {action}と、
        <TermsLinks terms={terms} />
        に同意したことになります。
      </p>
    )
  );
}
