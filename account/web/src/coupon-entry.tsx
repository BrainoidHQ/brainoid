import type { FormEvent } from 'react';
import { useNavigate } from 'react-router';

/** もらったコードを打ち込むところ。中身を見せて使うのは、リンクから来たときと同じ画面（coupon.tsx）。 */
export function CouponEntry() {
  const navigate = useNavigate();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get('code'));
    // リンクを丸ごと貼る人もいる。コードは、その「#」の後ろにある。
    const code = typed.normalize('NFKC').replace(/\s/g, '').split('#').at(-1);
    navigate(`/coupon#${code}`);
  }

  return (
    <section>
      <h2>クーポン</h2>
      <form className="fields" onSubmit={submit}>
        <label>
          クーポンコード
          <input
            name="code"
            required
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-describedby="code-help"
          />
          <small id="code-help">クーポンの内容は、使う前に確認できます。</small>
        </label>
        <button type="submit">内容を確認</button>
      </form>
    </section>
  );
}
