import type { Terms } from '@brainoid/shared-contract';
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

/** 文書を開かなくても読める要点。同意のボタンや、同意を兼ねるボタンの近くに、必ず置く。 */
export function TermsPoints({ terms }: { terms: Terms }) {
  if (!terms.points.length) return null;
  return (
    <ul className="points">
      {terms.points.map((point) => (
        <li key={point}>{point}</li>
      ))}
    </ul>
  );
}

/** 登録の入口にもなるボタンの近くに置く。文書を決めていないサーバーでは、何も出さない。 */
export function AgreementNote({ action }: { action: string }) {
  const terms = getTerms();
  if (!terms) return null;
  return (
    <div className="aside">
      <p>
        {action}と、
        <TermsLinks terms={terms} />
        に同意したことになります。
      </p>
      <TermsPoints terms={terms} />
    </div>
  );
}
