import { chooseImages } from '@brainoid/drive-web/sending.ts';
import { checkImage, imagesIn } from '@brainoid/drive-web/shrink.ts';
import {
  findPresetClass,
  NO_FACTS,
  type NoteClass,
  type NoteFacts,
  type NoteKind,
  noteKey,
  noteTitleSchema,
  PRESET_CLASSES,
  type PresetClass,
  type PropertyDefinition,
  parseSchedule,
  parseTrigger,
  TYPE_NAME,
  whenAdded,
  whenChanged,
  whenEdited,
} from '@brainoid/notes-contract';
import {
  type FactsStore,
  fileIdOf,
  fileUrl,
  imageSource,
  imageText,
  linkedTitles,
  noteLink,
  readImage,
  toName,
} from '@brainoid/notes-document';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { canAddImages } from '../images/available.ts';
import { refuseImage, sendImage } from '../images/images.ts';
import { connectionsKey, notePath } from '../links.ts';
import { ChoiceField, type FieldChoice } from '../parts/choice-field.tsx';
import { ValueText } from '../parts/value-text.tsx';
import { useSteadyText } from './steady-text.ts';
import { type Tidied, TidiedMark, TidiedNote } from './tidied.tsx';

/**
 * タイトルの下の、型とプロパティの欄。
 * 型のないノートでは「型を付ける」だけを小さく出す。型を選ぶと、クラスのノートで決めた欄が並ぶ。
 * どの欄も空のままでよく、決めたものと違うことを書いてもよい。
 */

interface FactsProps {
  slug: string;
  title: string;
  kind: NoteKind;
  /** 編集画面ができるまではnull。 */
  facts: FactsStore | null;
  editor: LexicalEditor | null;
  /** 本文の行から移したばかりの欄。 */
  taken: string | null;
  /** AIが自動で入れて、まだだれも触れていない値。 */
  tidied: Tidied;
  /** 先頭に置く、種類のプルダウン。 */
  children: ReactNode;
}

export function Facts(props: FactsProps) {
  const { slug, title, kind, facts, editor, taken, tidied, children } = props;
  const { type, properties } = useFacts(facts);
  const isEditable = useEditable(editor);
  const addPreset = useAddPreset(slug);
  // 用意してあるクラスを選んだときは、できあがるまで待つ。クラスのない型だと取り違えないように。
  const typeClass = useClass(slug, addPreset.isPending ? null : type);
  const [opened, setOpened] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  useSteadyText(area);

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
  const defined = new Set(definitions.map(({ name }) => noteKey(name)));
  const valuesOf = (key: string) => properties.find(({ name }) => noteKey(name) === key)?.values;
  const rows = [
    ...definitions.map((definition) => ({
      definition,
      name: definition.name,
      values: valuesOf(noteKey(definition.name)) ?? [],
    })),
    ...properties
      .filter(({ name }) => !defined.has(noteKey(name)))
      .map((property) => ({ definition: null, ...property })),
  ];
  const isMarked =
    (type !== null && tidied.quoteOf(TYPE_NAME, type) !== null) ||
    properties.some(({ name, values }) =>
      values.some((value) => tidied.quoteOf(name, value) !== null),
    );
  /** AIが入れた値に付ける印。人が書いた値なら、何も出さない。 */
  const markOf = (name: string, value: string, erase: () => void) => {
    const quote = tidied.quoteOf(name, value);
    if (quote === null || !facts) return null;
    return (
      <TidiedMark
        value={linkedTitles(value)[0] ?? value}
        quote={quote}
        isEditable={isEditable}
        onConfirm={() => tidied.confirm(name)}
        onRemove={() => facts.edit(erase)}
      />
    );
  };
  // 自分で「本」のようなノートをクラスにしたときも、用意してあるものから始められるようにする。
  const preset = kind === 'class' && !rows.length ? findPresetClass(title) : undefined;
  return (
    <div className="facts" ref={area}>
      <div className="fact-heads">
        {children}
        {/* クラスは型を決める側、エージェントは働く側なので、付いているときだけ見せる。 */}
        {facts && (kind === 'note' || type !== null) && (
          <Type
            slug={slug}
            type={type}
            mark={type !== null && markOf(TYPE_NAME, type, () => facts.setType(null))}
            isEditable={isEditable}
            onChange={(title, isPreset) => {
              isTypeChosen.current = title !== null;
              if (title !== null && isPreset) addPreset.mutate(title);
              else addPreset.reset();
              facts.edit(() => facts.setType(title));
            }}
          />
        )}
      </div>
      {kind === 'class' && !rows.length && (
        <p className="fact-help">
          この型のノートに表示するプロパティを設定します。例：「著者」に「人物」、「読んだ日」に「日付」、「表紙」に「画像」
        </p>
      )}
      {preset && facts && isEditable && (
        <button
          type="button"
          onClick={() =>
            facts.edit(() => {
              for (const { name, value } of preset.properties) facts.add(name, [value]);
            })
          }
        >
          {preset.properties.map(({ name }) => `「${name}」`).join('')}を追加
        </button>
      )}
      {type !== null && typeClass === null && !rows.length && (
        <p className="fact-help">
          <Link to={notePath(slug, type)}>「{type}」のノート</Link>
          の種類を「クラス」にすると、ここに表示するプロパティを設定できます
        </p>
      )}
      <Notice error={addPreset.error} />
      {facts && rows.length > 0 && (
        <dl>
          {rows.map(({ definition, name, values }) => (
            <Property
              key={noteKey(name)}
              slug={slug}
              kind={kind}
              name={name}
              values={values}
              definition={definition}
              facts={facts}
              markOf={(value) => markOf(name, value, () => facts.removeValue(name, value))}
              isEditable={isEditable}
              isOpened={opened === noteKey(name)}
              onClosed={() => setOpened(null)}
              isTaken={taken !== null && noteKey(taken) === noteKey(name)}
            />
          ))}
        </dl>
      )}
      {facts && isEditable && (type !== null || rows.length > 0 || kind !== 'note') && (
        <AddProperty
          slug={slug}
          known={rows.map(({ name }) => name)}
          onAdd={(name) => {
            facts.edit(() => facts.add(name));
            setOpened(noteKey(name));
          }}
        />
      )}
      {isMarked && <TidiedNote tidied={tidied} isEditable={isEditable} />}
      <Notice error={tidied.error} />
      <p className="unseen" role="status">
        {taken && `「${taken}」の欄に移しました`}
      </p>
    </div>
  );
}

const WHEN: PropertyDefinition = { name: 'いつ', value: '例：毎朝7時', target: null };

function useFacts(facts: FactsStore | null): NoteFacts {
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

const classKey = (slug: string, title: string) => [
  ...connectionsKey(slug),
  'class',
  noteKey(title),
];

/** 型に選んだノートがクラスなら、その定義。クラスでなければnull、まだ分からなければundefined。 */
function useClass(slug: string, type: string | null): NoteClass | null | undefined {
  const found = useQuery({
    queryKey: classKey(slug, type ?? ''),
    queryFn: () => api.findClass(slug, type ?? ''),
    enabled: type !== null,
    staleTime: 0,
  });
  return type === null ? undefined : found.data;
}

/** 用意してあるクラスを、このプロジェクトのノートにする。できなくても、型は付いたままになる。 */
function useAddPreset(slug: string) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (title: string) => api.addPresetClass(slug, title),
    onSuccess: (added, title) => {
      queries.setQueryData(classKey(slug, title), added);
      void queries.invalidateQueries({ queryKey: connectionsKey(slug) });
      void queries.invalidateQueries({ queryKey: ['projects', slug, 'titles'] });
    },
  });
}

// ---- 型 ----

interface TypeProps {
  slug: string;
  type: string | null;
  mark: ReactNode;
  isEditable: boolean;
  /** isPresetは、用意してあるクラスで、まだノートになっていないかもしれないもの。 */
  onChange(title: string | null, isPreset: boolean): void;
}

function Type({ slug, type, mark, isEditable, onChange }: TypeProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const available = useQuery({
    queryKey: [...connectionsKey(slug), 'preset-classes'],
    queryFn: () => api.listPresetClasses(slug),
    enabled: draft !== null,
    staleTime: 0,
  }).data;
  const presets = PRESET_CLASSES.filter(({ title }) => available?.includes(title));
  const choices = useNoteChoices(slug, '型', draft, (title) => title, presets);
  const close = () => setDraft(null);

  if (type !== null) {
    return (
      <span className="fact-type">
        <span className="fact-name">型</span>
        <Link to={notePath(slug, type)}>{type}</Link>
        {mark}
        {isEditable && (
          <Remove label={`型「${type}」を外す`} onRemove={() => onChange(null, false)} />
        )}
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
        // まだ選べるか分からないうちに選ばれたら、サーバーに任せる。もうあるノートは変わらない。
        const preset = findPresetClass(title);
        onChange(title, preset !== undefined && (!available || presets.includes(preset)));
      }}
      onSkip={focusNext}
      onLeave={close}
      onCancel={close}
    />
  );
}

/** 書いている文字に合うノートと、用意してあるクラスと、まだない名前。draftがnullなら、探さない。 */
function useNoteChoices(
  slug: string,
  relation: string,
  draft: string | null,
  toValue: (title: string) => string,
  presets: readonly PresetClass[] = [],
): FieldChoice[] {
  const typed = (draft ?? '').trim().replace(/^\[\[|\]\]$/g, '');
  const isAsked = draft !== null && !typed.includes('[[');
  const titles = useQuery({
    queryKey: ['projects', slug, 'titles', noteKey(typed), noteKey(relation)],
    queryFn: () =>
      typed ? api.suggestTitles(slug, typed, relation) : api.suggestFitting(slug, relation),
    enabled: isAsked,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  if (!isAsked) return [];
  // どんな欄が付くかを添えて、今あるノートの後ろに並べる。狭い画面でも1行に収める。
  const hints = new Map(
    presets.map(({ title, properties: [first, second] }) => [
      title,
      `${first?.name}、${second?.name}など`,
    ]),
  );
  // 「人物」のように、リンクだけが先に書かれている名前は、用意してあるほうを出す。
  const others = (titles.data ?? []).filter((name) => {
    const preset = findPresetClass(name);
    return !preset || !presets.includes(preset);
  });
  const names = sameFirst([...others, ...hints.keys()], typed);
  const choices: FieldChoice[] = names.map((name) => {
    const hint = hints.get(name);
    return { name, value: toValue(name), ...(hint ? { hint } : {}) };
  });
  const title = noteTitleSchema.safeParse(typed).data;
  if (title && !names.some((name) => noteKey(name) === noteKey(title))) {
    choices.push({ name: title, value: toValue(title), hint: '新しいノート' });
  }
  return choices;
}

/** 前の文字で探した結果も混じるので、いまの文字に合うものだけにする。同じ名前があれば先頭にする。 */
function sameFirst(names: readonly string[], typed: string): string[] {
  const key = noteKey(typed);
  const found = names.filter((name) => noteKey(name).includes(key));
  const isSame = (name: string) => noteKey(name) === key;
  return [...found.filter(isSame), ...found.filter((name) => !isSame(name))];
}

// ---- プロパティ ----

interface PropertyProps {
  slug: string;
  kind: NoteKind;
  name: string;
  values: readonly string[];
  /** 型のクラスで決めた欄。このノートだけの欄ならnull。 */
  definition: PropertyDefinition | null;
  facts: FactsStore;
  markOf(value: string): ReactNode;
  isEditable: boolean;
  /** 足したばかりの欄。すぐに書き始められるようにする。 */
  isOpened: boolean;
  onClosed(): void;
  isTaken: boolean;
}

function Property(props: PropertyProps) {
  const { slug, kind, name, values, definition, facts, isEditable } = props;
  const { markOf, isOpened, onClosed, isTaken } = props;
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
      onImage={(file) => {
        const problem = checkImage(file);
        if (problem) {
          refuseImage(file, problem);
          return;
        }
        const id = crypto.randomUUID();
        const text = imageText(fileUrl(id)) ?? '';
        // 送り終えるのを待たずに欄に入れ、入れられなかったら外す。
        sendImage(slug, id, file, () => facts.edit(() => facts.removeValue(name, text)));
        facts.edit(() => {
          if (isChanging) facts.changeValue(name, editing, text);
          else facts.add(name, [text]);
        });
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
        <Link to={notePath(slug, name)}>{name}</Link>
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
              mark={markOf(value)}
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
            label={`「${name}」の欄を削除`}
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
  mark: ReactNode;
  isEditable: boolean;
  onEdit(): void;
  onRemove(): void;
}

/** リンクは押すと開き、文字は押すと書き直せる。リンクの混じった文には、書き直すボタンを添える。 */
function Value({ slug, value, mark, isEditable, onEdit, onRemove }: ValueProps) {
  const isLink = /^\[\[[^[\]]+\]\]$/.test(value);
  const isText = !linkedTitles(value).length && !readImage(value) && !/https?:\/\//.test(value);
  const name = readImage(value) ? '画像' : isLink ? linkedTitles(value)[0] : value;
  return (
    <span className="fact-value">
      {isText && isEditable ? (
        <button
          type="button"
          className="fact-text"
          aria-label={`「${name}」を編集`}
          onClick={onEdit}
        >
          {value}
        </button>
      ) : (
        <span>
          <ValueText slug={slug} text={value} />
        </span>
      )}
      {mark}
      {isEditable && !isText && !isLink && (
        <button type="button" className="quiet" aria-label={`「${name}」を編集`} onClick={onEdit}>
          編集
        </button>
      )}
      {isEditable && <Remove label={`「${name}」を削除`} onRemove={onRemove} />}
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
  kind: NoteKind;
  name: string;
  definition: PropertyDefinition | null;
  /** 書き直す前の値。新しく足すなら空。 */
  before: string;
  autoFocus: boolean;
  onPut(text: string): void;
  /** 端末の画像を入れる。 */
  onImage(file: File): void;
  /** 何も書いていないところで、さらに消そうとした。 */
  onEraseLast(): void;
  onClose(): void;
}

function ValueField(props: ValueFieldProps) {
  const { slug, kind, name, definition, before, autoFocus } = props;
  const { onPut, onImage, onEraseLast, onClose } = props;
  // 画像は、記号を見せずに、URLだけを直してもらう。入れた画像の番号は、読んでもわからないので見せない。
  const imageBefore = readImage(before);
  const original = imageBefore ? (fileIdOf(imageBefore.url) ? '' : imageBefore.url) : before;
  const [draft, setDraft] = useState(original);
  const [isActive, setActive] = useState(autoFocus);
  const typed = draft.trim();
  // 文字として書いた値を直すときは、文字のままにする。
  const wasText = before !== '' && !linkedTitles(before).length;
  const isText = wasText || isPlainText(kind, definition, typed);
  const isLinked = linkedTitles(typed).length > 0;
  const isWhen = definition === WHEN;
  const image = toImage(kind, definition, typed);
  // クラスのノートでは、値の代わりに、何が入るかを選ぶ。候補はほかのクラスになる。
  // エージェントの「いつ」では、どのクラスのノートに、何が起きたときかを選べる。
  const notes = useNoteChoices(
    slug,
    kind === 'class' || isWhen ? '型' : name,
    isActive && !isLinked && !image && (typed || !isText || isWhen) ? draft : null,
    isWhen ? whenAdded : noteLink,
  );
  const watched = isWhen && isActive ? readWatched(typed, notes) : null;
  const watchedClass = useClass(slug, watched?.type ?? null);
  const title = isText || isLinked ? null : (noteTitleSchema.safeParse(typed).data ?? null);

  const own: FieldChoice[] = typed
    ? [
        {
          name: typed,
          value: image ?? typed,
          ...(isLinked ? {} : { hint: image ? '画像' : '文字のまま' }),
        },
      ]
    : [];
  const fixed = fixedChoices(kind, definition, typed);
  const links = isText ? notes.map((note) => ({ hint: 'リンク', ...note })) : notes;
  const choices = isWhen
    ? whenChoices(
        typed,
        own,
        notes,
        watched && watchedClass ? { ...watched, ...watchedClass } : null,
      )
    : isText
      ? [...fixed, ...own, ...links]
      : [...links, ...fixed, ...own];

  /** 書きかけのまま離れても、書いた文字をなくさない。 */
  function leave() {
    setActive(false);
    setDraft('');
    if (typed !== original) onPut(image ?? (title === null ? typed : noteLink(title)));
    onClose();
  }
  const addImages =
    canAddImages() && takesImages(kind, definition)
      ? (files: File[]) => {
          for (const file of before ? files.slice(0, 1) : files) onImage(file);
          onClose();
        }
      : undefined;
  const field = (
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
  if (!addImages) return field;
  return (
    <span
      className="fact-image"
      onPaste={(event) => {
        const images = imagesIn(event.clipboardData);
        if (!images.length || event.clipboardData.getData('text/plain')) return;
        event.preventDefault();
        addImages(images);
      }}
    >
      {field}
      {isImageField(definition) && (
        <button
          type="button"
          className="quiet"
          // 押した拍子に欄から離れると、書きかけの値が入ってしまう。
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => chooseImages(addImages)}
        >
          画像を選ぶ
        </button>
      )}
    </span>
  );
}

/** 何を書く欄か。書いてある値と見間違えない言い方にする。 */
function describe(definition: PropertyDefinition | null): string | undefined {
  if (definition === WHEN) return WHEN.value;
  if (isImageField(definition)) return '画像のURLを貼り付け';
  const what = definition?.target ?? definition?.value;
  return what && `${what === '数' ? '数値' : what}を入力`;
}

const existing = (notes: readonly FieldChoice[]) => notes.filter(({ hint }) => hint === undefined);

/** 「いつ」に書きかけたクラスの名前と、その続き。クラスが1つしかなければ、書く前からそれにする。 */
function readWatched(typed: string, notes: readonly FieldChoice[]) {
  const [only, ...others] = existing(notes);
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
  notes: FieldChoice[],
  watched: (NoteClass & { type: string; rest: string }) | null,
): FieldChoice[] {
  const events = existing(notes).map(({ value }) => value);
  if (watched) {
    const { type, rest, properties } = watched;
    // 「タスクの状態が完了になったら」のように、かっこを付けずに書いた続きも、読める形に直して出す。
    events.unshift(`[[${type}]]${rest}`);
    const [wanted = ''] = rest.replace(/^の「?/u, '').split(/[」がを]/u);
    for (const { name } of properties) {
      if (noteKey(name).includes(noteKey(wanted))) events.push(whenChanged(type, name));
    }
    if (!wanted) events.push(whenEdited(type));
  }
  const choices = events
    .filter((value) => value !== typed && parseTrigger(value) !== null)
    .map((value) => ({ name: value.replace(/^\[\[(.+?)\]\]/u, '「$1」'), value }));
  const isReadable = parseSchedule(typed) !== null || parseTrigger(typed) !== null;
  return isReadable ? [...own, ...choices] : [...choices, ...own];
}

/** クラスのノートで選べる、ノートではないもの。 */
const PLAIN_KINDS = ['日付', '数', '文字', '画像'];

const isImageField = (definition: PropertyDefinition | null) => definition?.value === '画像';
/** 画像を貼り付けられる欄か。何を入れるか決めていない欄でもよい。 */
const takesImages = (kind: NoteKind, definition: PropertyDefinition | null) =>
  kind !== 'class' &&
  definition !== WHEN &&
  (isImageField(definition) || !(definition?.value || definition?.target));

/**
 * 書いたURLを、画像として入れるなら、その文字。画像の欄ではどのURLも、何を入れるか決めていない欄では、
 * 画像と分かるURLだけを画像にする。欄に初めから入っていたURLは、だれかがこの欄で入れ直すまで、画像にしない。
 */
function toImage(kind: NoteKind, definition: PropertyDefinition | null, typed: string) {
  if (kind === 'class' || !(isImageField(definition) || (!definition?.value && imageSource(typed))))
    return null;
  return imageText(typed);
}

/**
 * リンクではなく、文字として書く値か。クラスでノートを入れると決めた欄は、リンクにする。
 * 何も決めていなければ、数や日付やURLでない限り、リンクにする。同じ著者の本が、つながるように。
 */
function isPlainText(kind: NoteKind, definition: PropertyDefinition | null, typed: string) {
  if (kind === 'class') return PLAIN_KINDS.includes(typed);
  if (definition?.target) return false;
  return Boolean(definition?.value) || /^(?:[\d０-９]|https?:)/.test(typed);
}

function fixedChoices(
  kind: NoteKind,
  definition: PropertyDefinition | null,
  typed: string,
): FieldChoice[] {
  if (kind === 'class') {
    return PLAIN_KINDS.filter((name) => name.startsWith(typed)).map((name) => ({
      name,
      value: name,
      hint: name === '画像' ? '表紙や顔写真' : 'リンクにしない',
    }));
  }
  if (!typed && !definition?.target && definition?.value.includes('日付')) {
    // 年月日の順に書くと、一覧で並べ替えられる。
    const today = new Date().toLocaleDateString('sv-SE');
    return [{ name: today, value: today, hint: '今日' }];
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

/** クラスで決めた欄のほかに、このノートだけの欄を足す。 */
function AddProperty({ slug, known, onAdd }: AddPropertyProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = (draft ?? '').trim();
  const names = useQuery({
    queryKey: ['projects', slug, 'properties', noteKey(typed)],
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
  const used = new Set(known.map(noteKey));
  const found = sameFirst(names.data ?? [], typed).filter((name) => !used.has(noteKey(name)));
  const choices: FieldChoice[] = found.map((name) => ({ name, value: name }));
  const name = toName(typed);
  if (name !== null && ![...used, ...found.map(noteKey)].includes(noteKey(name))) {
    choices.push({ name, value: name, hint: '新しいプロパティ' });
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
