import type { ConnectableProject } from '@brainoid/account-contract';

const REASONS = {
  ai_off: 'AIを使わない設定になっています',
  owners_only: '外部のAIと連携できるのは所有者だけです',
};

interface ProjectChoiceProps {
  projects: readonly ConnectableProject[];
  chosen: ReadonlySet<string>;
  disabled: boolean;
  onChange(chosen: Set<string>): void;
}

/** 外部のアプリに見せるプロジェクトを選ぶ。 */
export function ProjectChoice({ projects, chosen, disabled, onChange }: ProjectChoiceProps) {
  const toggle = (id: string, isOn: boolean) => {
    const next = new Set(chosen);
    if (isOn) next.add(id);
    else next.delete(id);
    onChange(next);
  };
  return (
    <fieldset className="choice">
      <legend>アクセスを許可するプロジェクト</legend>
      {projects.map(({ id, name, isShared, blocked }) => (
        <label key={id} className="check">
          <input
            type="checkbox"
            checked={chosen.has(id)}
            // 前に選んだものは、いまはつなげなくても、外せるようにしておく。
            disabled={disabled || (blocked !== null && !chosen.has(id))}
            onChange={(event) => toggle(id, event.currentTarget.checked)}
          />
          <span>
            {name}
            {blocked ? (
              <small>{REASONS[blocked]}</small>
            ) : (
              isShared && <small>ほかの参加者が書いた文章も送信されます</small>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
