import { plusBenefits } from '@brainoid/shared-contract';
import { getPlus } from '../plus.ts';

/** Brainoid Plusで増えるもの。アカウントの画面にも、クーポンの説明にも、同じものを出す。 */
export function PlusBenefits() {
  const plus = getPlus();
  return (
    plus && (
      <ul className="points">
        {plusBenefits(plus).map((benefit) => (
          <li key={benefit}>{benefit}</li>
        ))}
      </ul>
    )
  );
}
