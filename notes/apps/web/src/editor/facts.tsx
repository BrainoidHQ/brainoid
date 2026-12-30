import {
  NO_FACTS,
  type PageClass,
  type PageFacts,
  type PageKind,
  type PropertyDefinition,
  pageKey,
  pageTitleSchema,
  parseSchedule,
  parseTrigger,
  whenAdded,
  whenChanged,
  whenEdited,
} from '@brainoid/contract';
import {
  type FactsStore,
  imageSource,
  imageText,
  linkedTitles,
  pageLink,
  readImage,
  toName,
} from '@brainoid/document';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { LexicalEditor } from 'lexical';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { connectionsKey, pagePath } from '../links.ts';
import { ChoiceField, type FieldChoice } from '../parts/choice-field.tsx';
import { ValueText } from '../parts/value-text.tsx';

/**
 * タイトルの下の、型とプロパティの欄。
 * 型のないページでは「型を付ける」だけを小さく出す。型を選ぶと、クラスのページで決めた欄が並ぶ。
 * どの欄も空のままでよく、決めたものと違うことを書いてもよい。
 */

interface FactsProps {
  slug: string;
  kind: PageKind;
  /** 編集画面ができるまではnull。 */
  facts: FactsStore | null;
  editor: LexicalEditor | null;
  /** 本文の行から移したばかりの欄。 */
  taken: string | null;
  /** 先頭に置く、種類のプルダウン。 */
  children: ReactNode;
}

export function Facts({ slug, kind, facts, editor, taken, children }: FactsProps) {
  const { type, properties } = useFacts(facts);
  const isEditable = useEditable(editor);
  const typeClass = useClass(slug, type);
  const [opened, setOpened] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);

  // 型を選んだら、そのまま最初の欄に書き始められるようにする。
  const isTypeChosen = useRef(false);
  useEffect(() => {
    if (!isTypeChosen.current || typeClass === undefined) return;
    isTypeChosen.current = false;
    if (document.activeElement !== document.body) return;
    const field = area.current?.querySelector<HTMLElement>('dd input');
    (field ?? document.querySelector<HTMLElement>('.text'))?.focus();
  }, [typeClass]);

  const definitions = [...(kind === 'agent' ? [WHEN] : []), ...(typeClass?.properties ?? [])];
  const defined = new Set(definitions.map(({ name }) => pageKey(name)));
  const valuesOf = (key: string) => properties.find(({ name }) => pageKey(name) === key)?.values;
  const rows = [
    ...definitions.map((definition) => ({
      definition,
      name: definition.name,
      values: valuesOf(pageKey(definition.name)) ?? [],
    })),
    ...properties
      .filter(({ name }) => !defined.has(pageKey(name)))
      .map((property) => ({ definition: null, ...property })),
  ];
  return (
    <div className="facts" ref={area}>
      <div className="fact-heads">
        {children}
        {/* クラスは型を決める側、エージェントは働く側なので、付いているときだけ見せる。 */}
        {facts && (kind === 'page' || type !== null) && (
          <Type
            slug={slug}
            type={type}
            isEditable={isEditable}
            onChange={(title) => {
              isTypeChosen.current = title !== null;
              facts.edit(() => facts.setType(title));
            }}
          />
        )}
      </div>
      {kind === 'class' && !rows.length && (
        <p className="fact-note">
          この型のページに出すプロパティを決めます。例：「著者」に「人物」、「読んだ日」に「日付」、「表紙」に「画像」
        </p>
      )}
      {type !== null && typeClass === null && !rows.length && (
        <p className="fact-note">
          <Link to={pagePath(slug, type)}>「{type}」のページ</Link>
          の種類を「クラス」にすると、ここに出すプロパティを決められます
        </p>
      )}
      {facts && rows.length > 0 && (
        <dl>
          {rows.map(({ definition, name, values }) => (
            <Property
              key={pageKey(name)}
              slug={slug}
              kind={kind}
              name={name}
              values={values}
              definition={definition}
              facts={facts}
              isEditable={isEditable}
              isOpened={opened === pageKey(name)}
              onClosed={() => setOpened(null)}
              isTaken={taken !== null && pageKey(taken) === pageKey(name)}
            />
          ))}
        </dl>
      )}
      {facts && isEditable && (type !== null || rows.length > 0 || kind !== 'page') && (
        <AddProperty
          slug={slug}
          known={rows.map(({ name }) => name)}
          onAdd={(name) => {
            facts.edit(() => facts.add(name));
            setOpened(pageKey(name));
          }}
        />
      )}
      <p className="unseen" role="status">
        {taken && `「${taken}」の欄に移しました`}
      </p>
    </div>
  );
}

const WHEN: PropertyDefinition = { name: 'いつ', value: '例：毎朝7時', target: null };

function useFacts(facts: FactsStore | null): PageFacts {
  const latest = useRef({ text: '', value: NO_FACTS });
  const subscribe = useCallback(
    (listener: () => void) => facts?.observe(listener) ?? (() => {}),
    [facts],
  );
  return useSyncExternalStore(subscribe, () => {
    const value = facts?.read() ?? NO_FACTS;
    const text = JSON.stringify(value);
    if (text !== latest.current.text) latest.current = { text, value };
    return latest.current.value;
  });
}

/** 本文が手元に揃うまでと、保存できなくなったあとは、欄も書けない。 */
function useEditable(editor: LexicalEditor | null): boolean {
  const subscribe = useCallback(
    (listener: () => void) => editor?.registerEditableListener(listener) ?? (() => {}),
    [editor],
  );
  return useSyncExternalStore(subscribe, () => editor?.isEditable() ?? false);
}

/** 型に選んだページがクラスなら、その定義。クラスでなければnull、まだ分からなければundefined。 */
function useClass(slug: string, type: string | null): PageClass | null | undefined {
  const found = useQuery({
    queryKey: [...connectionsKey(slug), 'class', pageKey(type ?? '')],
    queryFn: () => api.findClass(slug, type ?? ''),
    enabled: type !== null,
    staleTime: 0,
  });
  return type === null ? undefined : found.data;
}

// ---- 型 ----

interface TypeProps {
  slug: string;
  type: string | null;
  isEditable: boolean;
  onChange(title: string | null): void;
}

function Type({ slug, type, isEditable, onChange }: TypeProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const choices = usePageChoices(slug, '型', draft, (title) => title);
  const close = () => setDraft(null);

  if (type !== null) {
    return (
      <span className="fact-type">
        <span className="fact-name">型</span>
        <Link to={pagePath(slug, type)}>{type}</Link>
        {isEditable && <Remove label={`型「${type}」を外す`} onRemove={() => onChange(null)} />}
      </span>
    );
  }
  if (!isEditable) return null;
  if (draft === null) {
    return (
      <button type="button" className="quiet" onClick={() => setDraft('')}>
        型を付ける
      </button>
    );
  }
  return (
    <ChoiceField
      label="型"
      placeholder="例：本、人物"
      autoFocus
      draft={draft}
      choices={choices}
      onDraft={setDraft}
      onChoose={(title) => {
        close();
        onChange(title);
      }}
      onSkip={focusNext}
      onLeave={close}
      onCancel={close}
    />
  );
}

/** 書いている文字に合うページと、まだない名前。draftがnullなら、探さない。 */
function usePageChoices(
  slug: string,
  relation: string,
  draft: string | null,
  toValue: (title: string) => string,
): FieldChoice[] {
  const typed = (draft ?? '').trim().replace(/^\[\[|\]\]$/g, '');
  const isAsked = draft !== null && !typed.includes('[[');
  const titles = useQuery({
    queryKey: ['projects', slug, 'titles', pageKey(typed), pageKey(relation)],
    queryFn: () =>
      typed ? api.suggestTitles(slug, typed, relation) : api.suggestFitting(slug, relation),
    enabled: isAsked,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  if (!isAsked) return [];
  const names = sameFirst(titles.data ?? [], typed);
  const choices: FieldChoice[] = names.map((name) => ({ name, value: toValue(name) }));
  const title = pageTitleSchema.safeParse(typed).data;
  if (title && !names.some((name) => pageKey(name) === pageKey(title))) {
    choices.push({ name: title, value: toValue(title), note: '新しいページ' });
  }
  return choices;
}

/** 前の文字で探した結果も混じるので、いまの文字に合うものだけにする。同じ名前があれば先頭にする。 */
function sameFirst(names: readonly string[], typed: string): string[] {
  const key = pageKey(typed);
  const found = names.filter((name) => pageKey(name).includes(key));
  const isSame = (name: string) => pageKey(name) === key;
  return [...found.filter(isSame), ...found.filter((name) => !isSame(name))];
}

// ---- プロパティ ----

interface PropertyProps {
  slug: string;
  kind: PageKind;
  name: string;
  values: readonly string[];
  /** 型のクラスで決めた欄。このページだけの欄ならnull。 */
  definition: PropertyDefinition | null;
  facts: FactsStore;
  isEditable: boolean;
  /** 足したばかりの欄。すぐに書き始められるようにする。 */
  isOpened: boolean;
  onClosed(): void;
  isTaken: boolean;
}

function Property(props: PropertyProps) {
  const { slug, kind, name, values, definition, facts, isEditable } = props;
  const { isOpened, onClosed, isTaken } = props;
  /** 書き直している値。新しく足すなら空、書いていなければnull。 */
  const [editing, setEditing] = useState<string | null>(null);
  const isChanging = editing !== null && values.includes(editing);

  const field = isEditable && (editing !== null || !values.length) && (
    <ValueField
      key={editing ?? ''}
      slug={slug}
      kind={kind}
      name={name}
      definition={definition}
      before={isChanging ? editing : ''}
      autoFocus={editing !== null || isOpened}
      onPut={(text) => {
        facts.edit(() => {
          if (isChanging) facts.changeValue(name, editing, text);
          else facts.add(name, [text]);
        });
        // 続けて次の値を足せるように、入力欄を残す。
        setEditing('');
      }}
      onEraseLast={() => {
        const last = values.at(-1);
        if (last !== undefined) facts.edit(() => facts.removeValue(name, last));
      }}
      onClose={() => {
        setEditing(null);
        onClosed();
      }}
    />
  );
  return (
    <div className="fact" data-taken={isTaken || undefined}>
      <dt className="fact-name">
        <Link to={pagePath(slug, name)}>{name}</Link>
      </dt>
      <dd>
        {values.map((value) =>
          value === editing ? (
            field
          ) : (
            <Value
              key={value}
              slug={slug}
              value={value}
              isEditable={isEditable}
              onEdit={() => setEditing(value)}
              onRemove={() => facts.edit(() => facts.removeValue(name, value))}
            />
          ),
        )}
        {!isChanging && field}
        {isEditable && editing === null && values.length > 0 && (
          <button
            type="button"
            className="quiet"
            aria-label={`「${name}」に追加`}
            onClick={() => setEditing('')}
          >
            ＋
          </button>
        )}
        {isEditable && !definition && !values.length && (
          <Remove
            label={`「${name}」の欄を消す`}
            onRemove={() => facts.edit(() => facts.removeProperty(name))}
          />
        )}
      </dd>
    </div>
  );
}

interface ValueProps {
  slug: string;
  value: string;
  isEditable: boolean;
  onEdit(): void;
  onRemove(): void;
}

/** リンクは押すと開き、文字は押すと書き直せる。リンクの混じった文には、書き直すボタンを添える。 */
function Value({ slug, value, isEditable, onEdit, onRemove }: ValueProps) {
  const isLink = /^\[\[[^[\]]+\]\]$/.test(value);
  const isText = !linkedTitles(value).length && !/https?:\/\//.test(value);
  const name = readImage(value) ? '画像' : isLink ? linkedTitles(value)[0] : value;
  return (
    <span className="fact-value">
      {isText && isEditable ? (
        <button
          type="button"
          className="fact-text"
          aria-label={`「${name}」を直す`}
          onClick={onEdit}
        >
          {value}
        </button>
      ) : (
        <span>
          <ValueText slug={slug} text={value} />
        </span>
      )}
      {isEditable && !isText && !isLink && (
        <button type="button" className="quiet" aria-label={`「${name}」を直す`} onClick={onEdit}>
          直す
        </button>
      )}
      {isEditable && <Remove label={`「${name}」を消す`} onRemove={onRemove} />}
    </span>
  );
}

const Remove = ({ label, onRemove }: { label: string; onRemove: () => void }) => (
  <button type="button" className="quiet" aria-label={label} onClick={onRemove}>
    ×
  </button>
);

interface ValueFieldProps {
  slug: string;
  kind: PageKind;
  name: string;
  definition: PropertyDefinition | null;
  /** 書き直す前の値。新しく足すなら空。 */
  before: string;
  autoFocus: boolean;
  onPut(text: string): void;
  /** 何も書いていないところで、さらに消そうとした。 */
  onEraseLast(): void;
  onClose(): void;
}

function ValueField(props: ValueFieldProps) {
  const { slug, kind, name, definition, before, autoFocus, onPut, onEraseLast, onClose } = props;
  // 画像は、記号を見せずに、URLだけを直してもらう。
  const imageBefore = readImage(before);
  const original = imageBefore?.url ?? before;
  const [draft, setDraft] = useState(original);
  const [isActive, setActive] = useState(autoFocus);
  const typed = draft.trim();
  // 文字として書いた値を直すときは、文字のままにする。
  const wasText = before !== '' && !linkedTitles(before).length;
  const isText = wasText || isPlainText(kind, definition, typed);
  const isLinked = linkedTitles(typed).length > 0;
  const isWhen = definition === WHEN;
  const image = toImage(kind, definition, typed);
  // クラスのページでは、値の代わりに、何が入るかを選ぶ。候補はほかのクラスになる。
  // エージェントの「いつ」では、どのクラスのページに、何が起きたときかを選べる。
  const pages = usePageChoices(
    slug,
    kind === 'class' || isWhen ? '型' : name,
    isActive && !isLinked && !image && (typed || !isText || isWhen) ? draft : null,
    isWhen ? whenAdded : pageLink,
  );
  const watched = isWhen && isActive ? readWatched(typed, pages) : null;
  const watchedClass = useClass(slug, watched?.type ?? null);
  const title = isText || isLinked ? null : (pageTitleSchema.safeParse(typed).data ?? null);

  const own: FieldChoice[] = typed
    ? [
        {
          name: typed,
          value: image ?? typed,
          ...(isLinked ? {} : { note: image ? '画像' : '文字のまま' }),
        },
      ]
    : [];
  const fixed = fixedChoices(kind, definition, typed);
  const links = isText ? pages.map((page) => ({ note: 'リンク', ...page })) : pages;
  const choices = isWhen
    ? whenChoices(
        typed,
        own,
        pages,
        watched && watchedClass ? { ...watched, ...watchedClass } : null,
      )
    : isText
      ? [...fixed, ...own, ...links]
      : [...links, ...fixed, ...own];

  /** 書きかけのまま離れても、書いた文字をなくさない。 */
  function leave() {
    setActive(false);
    setDraft('');
    if (typed !== original) onPut(image ?? (title === null ? typed : pageLink(title)));
    onClose();
  }
  return (
    <ChoiceField
      label={before ? `${name}（${imageBefore ? '画像' : before}）` : name}
      placeholder={kind === 'class' ? '例：人物、日付' : describe(definition)}
      autoFocus={autoFocus}
      draft={draft}
      choices={choices.filter(
        ({ value }, index) => choices.findIndex((other) => other.value === value) === index,
      )}
      onDraft={setDraft}
      onChoose={(value) => {
        setDraft('');
        onPut(value);
      }}
      onSkip={focusNext}
      {...(before ? {} : { onEraseEmpty: onEraseLast })}
      onFocus={() => setActive(true)}
      onLeave={leave}
      onCancel={() => {
        setDraft(original);
        onClose();
      }}
    />
  );
}

/** 何を書く欄か。書いてある値と見間違えない言い方にする。 */
function describe(definition: PropertyDefinition | null): string | undefined {
  if (definition === WHEN) return WHEN.value;
  if (isImageField(definition)) return '画像のURLを貼り付け';
  const what = definition?.target ?? definition?.value;
  return what && `${what === '数' ? '数値' : what}を入力`;
}

const existing = (pages: readonly FieldChoice[]) => pages.filter(({ note }) => note === undefined);

/** 「いつ」に書きかけたクラスの名前と、その続き。クラスが1つしかなければ、書く前からそれにする。 */
function readWatched(typed: string, pages: readonly FieldChoice[]) {
  const [only, ...others] = existing(pages);
  if (!typed) return only && !others.length ? { type: only.name, rest: '' } : null;
  const match = typed.match(
    /^(?:\[\[(?<link>[^[\]]+)\]\]|「(?<name>[^「」]+)」|(?<bare>[^[\]「」の]+))(?<rest>の.*)?$/u,
  )?.groups;
  const type = match?.link ?? match?.name ?? match?.bare;
  return type ? { type, rest: match?.rest ?? '' } : null;
}

/** クラスの名前を書きかけたら、きっかけを先に出す。このまま読めるなら、書いたままを先に出す。 */
function whenChoices(
  typed: string,
  own: FieldChoice[],
  pages: FieldChoice[],
  watched: (PageClass & { type: string; rest: string }) | null,
): FieldChoice[] {
  const events = existing(pages).map(({ value }) => value);
  if (watched) {
    const { type, rest, properties } = watched;
    // 「タスクの状態が完了になったら」のように、かっこを付けずに書いた続きも、読める形に直して出す。
    events.unshift(`[[${type}]]${rest}`);
    const [wanted = ''] = rest.replace(/^の「?/u, '').split(/[」がを]/u);
    for (const { name } of properties) {
      if (pageKey(name).includes(pageKey(wanted))) events.push(whenChanged(type, name));
    }
    if (!wanted) events.push(whenEdited(type));
  }
  const choices = events
    .filter((value) => value !== typed && parseTrigger(value) !== null)
    .map((value) => ({ name: value.replace(/^\[\[(.+?)\]\]/u, '「$1」'), value }));
  const isReadable = parseSchedule(typed) !== null || parseTrigger(typed) !== null;
  return isReadable ? [...own, ...choices] : [...choices, ...own];
}

/** クラスのページで選べる、ページではないもの。 */
const PLAIN_KINDS = ['日付', '数', '文字', '画像'];

const isImageField = (definition: PropertyDefinition | null) => definition?.value === '画像';

/**
 * 書いたURLを、画像として入れるなら、その文字。画像の欄ではどのURLも、何を入れるか決めていない欄では、
 * 画像と分かるURLだけを画像にする。欄に初めから入っていたURLは、だれかがこの欄で入れ直すまで、画像にしない。
 */
function toImage(kind: PageKind, definition: PropertyDefinition | null, typed: string) {
  if (kind === 'class' || !(isImageField(definition) || (!definition?.value && imageSource(typed))))
    return null;
  return imageText(typed);
}

/**
 * リンクではなく、文字として書く値か。クラスでページを入れると決めた欄は、リンクにする。
 * 何も決めていなければ、数や日付やURLでない限り、リンクにする。同じ著者の本が、つながるように。
 */
function isPlainText(kind: PageKind, definition: PropertyDefinition | null, typed: string) {
  if (kind === 'class') return PLAIN_KINDS.includes(typed);
  if (definition?.target) return false;
  return Boolean(definition?.value) || /^(?:[\d０-９]|https?:)/.test(typed);
}

function fixedChoices(
  kind: PageKind,
  definition: PropertyDefinition | null,
  typed: string,
): FieldChoice[] {
  if (kind === 'class') {
    return PLAIN_KINDS.filter((name) => name.startsWith(typed)).map((name) => ({
      name,
      value: name,
      note: name === '画像' ? '表紙や顔写真' : 'リンクにしない',
    }));
  }
  if (!typed && !definition?.target && definition?.value.includes('日付')) {
    // 年月日の順に書くと、一覧で並べ替えられる。
    const today = new Date().toLocaleDateString('sv-SE');
    return [{ name: today, value: today, note: '今日' }];
  }
  return [];
}

/** 次の欄か、なければ本文に進む。キーボードだけで、上から順に書いていける。 */
function focusNext(field: HTMLInputElement) {
  const fields = [...document.querySelectorAll<HTMLElement>('.facts input, .text')];
  fields[fields.indexOf(field) + 1]?.focus();
}

interface AddPropertyProps {
  slug: string;
  known: readonly string[];
  onAdd(name: string): void;
}

/** クラスで決めた欄のほかに、このページだけの欄を足す。 */
function AddProperty({ slug, known, onAdd }: AddPropertyProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = (draft ?? '').trim();
  const names = useQuery({
    queryKey: ['projects', slug, 'properties', pageKey(typed)],
    queryFn: () => api.suggestProperties(slug, typed),
    enabled: draft !== null,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const close = () => setDraft(null);
  if (draft === null) {
    return (
      <button type="button" className="quiet" onClick={() => setDraft('')}>
        ＋ プロパティを追加
      </button>
    );
  }
  const used = new Set(known.map(pageKey));
  const found = sameFirst(names.data ?? [], typed).filter((name) => !used.has(pageKey(name)));
  const choices: FieldChoice[] = found.map((name) => ({ name, value: name }));
  const name = toName(typed);
  if (name !== null && ![...used, ...found.map(pageKey)].includes(pageKey(name))) {
    choices.push({ name, value: name, note: '新しいプロパティ' });
  }
  return (
    <ChoiceField
      label="追加するプロパティの名前"
      placeholder="例：著者、読んだ日"
      autoFocus
      draft={draft}
      choices={choices}
      onDraft={setDraft}
      onChoose={(chosen) => {
        close();
        onAdd(chosen);
      }}
      onSkip={focusNext}
      onLeave={close}
      onCancel={close}
    />
  );
}

const TAKEN_MS = 2_000;

/** 本文の行から欄に移したことを、しばらくの間だけ示す。 */
export function useTaken(): [string | null, (name: string) => void] {
  const [taken, setTaken] = useState<{ name: string } | null>(null);
  useEffect(() => {
    if (!taken) return;
    const timer = setTimeout(() => setTaken(null), TAKEN_MS);
    return () => clearTimeout(timer);
  }, [taken]);
  const show = useCallback((name: string) => setTaken({ name }), []);
  return [taken?.name ?? null, show];
}
