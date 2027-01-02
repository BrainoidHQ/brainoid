import {
  isActiveReply,
  type Member,
  noteKey,
  type Reply,
  readDayTitle,
} from '@brainoid/notes-contract';
import {
  $isReferenceNode,
  addresseeOf,
  fileIdOf,
  imageSource,
  mention,
  type ReferenceTarget,
  replyIdOf,
} from '@brainoid/notes-document';
import { AI_NAME, isAiName } from '@brainoid/shared-contract';
import {
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  BLUR_COMMAND,
  COMMAND_PRIORITY_LOW,
  FOCUS_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  mergeRegister,
  type NodeKey,
} from 'lexical';
import { readImage, reportBroken, type Shown, watchImage } from '../images/images.ts';
import { linkPath } from '../links.ts';
import { BROKEN_IMAGE, describeImage } from '../parts/picture.tsx';
import { watchReferences } from './watch-references.ts';

interface ReferenceViewOptions {
  slug: string;
  navigate(path: string): void;
  /** 渡したタイトルのうち、開くと何かがあるものを返す。 */
  findExisting(titles: string[]): Promise<string[]>;
  onAiUsed(): void;
  onReply(replyId: string, element: HTMLElement): void;
}

const CHECK_DELAY_MS = 300;

/** 本文の中のリンク、メンション、アイコン、画像の見た目と、押したときの動き。本文の文字には触らない。 */
export class ReferenceView {
  private readonly editor: LexicalEditor;
  private readonly root: HTMLElement;
  private readonly options: ReferenceViewOptions;
  private readonly keys = new Set<NodeKey>();
  private readonly exists = new Map<string, boolean>();
  private readonly unchecked = new Map<string, string>();
  private checkTimer: ReturnType<typeof setTimeout> | undefined;
  /** いまの名前でも、前の名前でも引ける。 */
  private people = new Map<string, Member>();
  private agents = new Set<string>();
  private replies = new Map<string, Reply>();
  private editing = new Set<NodeKey>();
  /** 見せている、入れた画像。状態が変わったら、描き直す。 */
  private readonly images = new Map<NodeKey, { id: string; stop: () => void }>();
  private readonly remove: () => void;

  constructor(editor: LexicalEditor, root: HTMLElement, options: ReferenceViewOptions) {
    this.editor = editor;
    this.root = root;
    this.options = options;
    const refresh = () => {
      this.markEditing();
      return false;
    };
    this.remove = mergeRegister(
      watchReferences(editor, (key, change) => {
        if (change === 'destroyed') {
          this.keys.delete(key);
          this.watchImage(key, null);
        } else {
          this.keys.add(key);
          this.decorate(key);
        }
      }),
      editor.registerUpdateListener(() => this.markEditing()),
      editor.registerCommand(FOCUS_COMMAND, refresh, COMMAND_PRIORITY_LOW),
      editor.registerCommand(BLUR_COMMAND, refresh, COMMAND_PRIORITY_LOW),
    );
    root.addEventListener('mousedown', this.keepCaret);
    root.addEventListener('click', this.follow);
    root.addEventListener('auxclick', this.follow);
  }

  dispose(): void {
    clearTimeout(this.checkTimer);
    this.remove();
    for (const key of this.images.keys()) this.watchImage(key, null);
    this.root.removeEventListener('mousedown', this.keepCaret);
    this.root.removeEventListener('click', this.follow);
    this.root.removeEventListener('auxclick', this.follow);
  }

  setMembers(members: readonly Member[]): void {
    this.people = new Map(
      members.flatMap((member) => member.usernames.map((name) => [noteKey(name), member])),
    );
    for (const key of this.keys) this.decorate(key);
  }

  isPerson(name: string): boolean {
    return isAiName(name) || this.people.has(noteKey(name));
  }

  setAgents(titles: readonly string[]): void {
    this.agents = new Set(titles.map(noteKey));
    for (const key of this.keys) this.decorate(key);
  }

  setReplies(replies: readonly Reply[]): void {
    this.replies = new Map(replies.map((reply) => [reply.id, reply]));
    for (const key of this.keys) {
      if (this.editor.getElementByKey(key)?.dataset.reply !== undefined) this.decorate(key);
    }
  }

  /** カーソルのあるリンクを開く。 */
  openAtCaret(newTab: boolean): boolean {
    const [key] = this.editing;
    const element = key ? this.editor.getElementByKey(key) : null;
    if (element?.dataset.reply) {
      this.options.onReply(element.dataset.reply, element);
      return true;
    }
    const href = element?.dataset.href;
    if (!href) return false;
    this.go(href, newTab);
    return true;
  }

  private decorate(key: NodeKey): void {
    const element = this.editor.getElementByKey(key);
    if (!element) return;
    const { target, refId } = this.editor.getEditorState().read(() => {
      const node = $getNodeByKey(key);
      return $isReferenceNode(node)
        ? { target: node.getTarget(), refId: node.getRefId() }
        : { target: null, refId: '' };
    });
    if (target?.kind === 'icon' && isAiName(target.name)) {
      this.decorateReply(element, replyIdOf(refId));
      return;
    }
    delete element.dataset.reply;
    this.decorateMention(element, target);
    const imageId = target?.kind === 'image' ? fileIdOf(target.url) : null;
    this.watchImage(key, imageId);
    const image = imageId ? readImage(this.options.slug, imageId) : null;
    element.dataset.href = target && (!image || isOpenable(image)) ? this.hrefOf(target) : '';
    applyHref(element);
    if (image && imageId && target?.kind === 'image') {
      showStoredImage(element.firstElementChild as HTMLElement, image, target.alt, (url) =>
        reportBroken(this.options.slug, imageId, url),
      );
      return;
    }
    if (target?.kind === 'note') {
      element.classList.toggle('missing', this.exists.get(noteKey(target.title)) === false);
      this.checkLater(target.title);
    }
    if (target?.kind !== 'mention') {
      showFigure(element.firstElementChild as HTMLElement, target, this.people);
    }
  }

  private watchImage(key: NodeKey, id: string | null): void {
    const before = this.images.get(key);
    if (before?.id === id || (!before && id === null)) return;
    before?.stop();
    this.images.delete(key);
    if (id === null) return;
    const stop = watchImage(this.options.slug, id, () => this.decorate(key));
    this.images.set(key, { id, stop });
  }

  /** AIやエージェントに頼んだ行は、あとで見てもすぐわかるように、強い印にする。人なら色だけ。いない名前には、何もしない。 */
  private decorateMention(element: HTMLElement, target: ReferenceTarget | null): void {
    const to = addresseeOf(target);
    const isRequest = to !== null && (to.agent === null || this.agents.has(noteKey(to.agent)));
    if (isRequest) this.options.onAiUsed();
    element.classList.toggle('to-ai', isRequest);
    if (target?.kind !== 'mention') return;
    const person = isRequest ? undefined : this.people.get(noteKey(target.name));
    element.classList.toggle('to-person', person !== undefined);
    // 名前を変えた人は、いまの名前で見せる。本文の文字は、書いたときのまま。
    const [current = target.name] = person?.usernames ?? [];
    const isRenamed = noteKey(current) !== noteKey(target.name);
    element.classList.toggle('renamed', isRenamed);
    const figure = element.firstElementChild as HTMLElement;
    figure.textContent = isRenamed ? mention(current) : '';
    delete figure.dataset.shown;
    element.title = isRenamed ? `以前の名前は${mention(target.name)}` : (person?.displayName ?? '');
  }

  /** AIのアイコン。返事のものなら、何ノートを読んだかも添える。押すと、ノートは開かずに説明が出る。 */
  private decorateReply(element: HTMLElement, replyId: string | null): void {
    this.options.onAiUsed();
    const reply = this.replies.get(replyId ?? '');
    if (replyId) element.dataset.reply = replyId;
    else delete element.dataset.reply;
    element.dataset.href = '';
    applyHref(element);
    element.classList.toggle('writing', reply !== undefined && isActiveReply(reply));
    showAiFigure(element.firstElementChild as HTMLElement, reply?.reads.length ?? 0);
  }

  private hrefOf(target: ReferenceTarget): string {
    switch (target.kind) {
      case 'note':
        return linkPath(this.options.slug, target.title);
      case 'icon':
        return linkPath(this.options.slug, target.name);
      case 'mention':
        return '';
      case 'url':
      case 'image':
        return target.url;
    }
  }

  // ---- 開いても何もないリンク ----

  private checkLater(title: string): void {
    // 日付のノートは、書くまでないのがふつう。書き間違いのようには見せない。
    if (readDayTitle(title)) return;
    const key = noteKey(title);
    if (title.startsWith('/') || this.exists.has(key) || this.unchecked.has(key)) return;
    this.unchecked.set(key, title);
    this.checkTimer ??= setTimeout(() => void this.check(), CHECK_DELAY_MS);
  }

  private async check(): Promise<void> {
    this.checkTimer = undefined;
    const asked = [...this.unchecked].slice(0, 500);
    for (const [key] of asked) this.unchecked.delete(key);
    try {
      const found = await this.options.findExisting(asked.map(([, title]) => title));
      const keys = new Set(found.map(noteKey));
      for (const [key] of asked) this.exists.set(key, keys.has(key));
      for (const key of this.keys) this.decorate(key);
    } catch {
      // わからない間は、ふつうのリンクとして見せておく。
    }
  }

  // ---- カーソルが中にあるリンク ----

  private markEditing(): void {
    const hasFocus = this.root.ownerDocument.activeElement === this.root;
    const next = hasFocus
      ? this.editor.getEditorState().read($referencesAtSelection)
      : new Set<NodeKey>();
    for (const key of new Set([...this.editing, ...next])) {
      const element = this.editor.getElementByKey(key);
      if (!element) continue;
      element.classList.toggle('editing', next.has(key));
      applyHref(element);
    }
    this.editing = next;
  }

  // ---- 押す ----

  /** 編集中でないリンクを押したら、カーソルを動かさずに、そのまま開く。 */
  private readonly keepCaret = (event: MouseEvent) => {
    if (closedLink(event) || replyIcon(event)) event.preventDefault();
  };

  private readonly follow = (event: MouseEvent) => {
    const icon = replyIcon(event);
    if (icon && event.button === 0) {
      event.preventDefault();
      this.options.onReply(icon.dataset.reply ?? '', icon);
      return;
    }
    const link = closedLink(event);
    if (!link || event.button > 1) return;
    event.preventDefault();
    this.go(link.getAttribute('href') ?? '', event.button === 1 || event.metaKey || event.ctrlKey);
  };

  private go(href: string, newTab: boolean): void {
    if (href.startsWith('/') && !newTab) this.options.navigate(href);
    else window.open(href, '_blank', 'noopener,noreferrer');
  }
}

/**
 * 編集中のリンクからは、hrefを外しておく。Chromeは、リンクの終わりで打った文字を
 * リンクの外に置こうとするので、付けたままだと、続きの文字が本文に入らない。
 */
function applyHref(element: HTMLElement): void {
  const { href } = element.dataset;
  if (href && !element.classList.contains('editing')) element.setAttribute('href', href);
  else element.removeAttribute('href');
}

function closedLink(event: MouseEvent): HTMLElement | null {
  const link = event.target instanceof Element ? event.target.closest<HTMLElement>('a.ref') : null;
  return link?.hasAttribute('href') && !link.classList.contains('editing') ? link : null;
}

const replyIcon = (event: MouseEvent): HTMLElement | null =>
  event.target instanceof Element
    ? event.target.closest<HTMLElement>('a.ref[data-reply]:not(.editing)')
    : null;

function $referencesAtSelection(): Set<NodeKey> {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return new Set();
  const keys = [selection.anchor, selection.focus].flatMap((point) => {
    let node: LexicalNode | null = point.getNode();
    while (node && !$isReferenceNode(node)) node = node.getParent();
    return node ? [node.getKey()] : [];
  });
  return new Set(keys);
}

/** アイコンと画像。同じものを作り直して、ちらつかせない。 */
function showFigure(
  figure: HTMLElement,
  target: ReferenceTarget | null,
  people: ReadonlyMap<string, Member>,
): void {
  const member = target?.kind === 'icon' ? people.get(noteKey(target.name)) : undefined;
  const source = target?.kind === 'image' ? target.url : member?.photoUrl;
  const label = target?.kind === 'image' ? target.alt : target?.kind === 'icon' ? target.name : '';
  const shown = `${target?.kind} ${source ?? ''} ${label}`;
  if (figure.dataset.shown === shown) return;
  figure.dataset.shown = shown;
  figure.replaceChildren();
  // 貼ったばかりの画像は、カーソルが触れたままでも見せる。打っている途中のURLは、読みに行かない。
  figure.classList.toggle('kept', target?.kind === 'image' && imageSource(target.url) !== null);
  if (target?.kind !== 'icon' && target?.kind !== 'image') return;

  const document = figure.ownerDocument;
  if (source) {
    const image = document.createElement('img');
    image.src = source;
    image.alt = label;
    image.referrerPolicy = 'no-referrer';
    if (target.kind === 'icon') image.className = 'avatar';
    else {
      image.loading = 'lazy';
      image.addEventListener('error', () => image.replaceWith(BROKEN_IMAGE));
    }
    figure.append(image);
  } else {
    const letter = document.createElement('span');
    letter.className = 'avatar';
    letter.textContent = [...label][0]?.toUpperCase() ?? '';
    figure.append(letter);
  }
  figure.title = label;
}

/** ファイルの画面に、見せるものがあるか。送っている途中のものや、ないものは、押しても何も起きない。 */
const isOpenable = ({ state }: Shown): boolean => ['ready', 'trashed', 'broken'].includes(state);

/** 入れた画像。送っている間も、手元の画像を見せながら、どこまで送ったかを添える。 */
function showStoredImage(
  figure: HTMLElement,
  shown: Shown,
  alt: string,
  onBroken: (url: string) => void,
): void {
  const url = 'url' in shown ? shown.url : null;
  const key = `stored ${url ?? ''} ${alt}`;
  const document = figure.ownerDocument;
  if (figure.dataset.shown !== key) {
    figure.dataset.shown = key;
    figure.classList.add('kept');
    figure.title = alt;
    figure.replaceChildren();
    if (url) {
      const image = document.createElement('img');
      image.src = url;
      image.alt = alt || '画像';
      image.loading = 'lazy';
      image.addEventListener('error', () => onBroken(url));
      figure.append(image);
    }
  }
  const message = describeImage(shown);
  let label = figure.querySelector('.image-state');
  if (message === null) label?.remove();
  else {
    if (!label) {
      label = document.createElement('span');
      label.className = 'image-state';
      figure.append(label);
    }
    label.textContent = message;
  }
}

function showAiFigure(figure: HTMLElement, reads: number): void {
  const shown = `ai ${reads}`;
  if (figure.dataset.shown === shown) return;
  figure.dataset.shown = shown;
  const document = figure.ownerDocument;
  const face = document.createElement('span');
  face.className = 'avatar ai';
  face.textContent = AI_NAME;
  figure.replaceChildren(face);
  figure.title = reads ? '読んだノートを見る' : AI_NAME;
  if (!reads) return;
  const label = document.createElement('span');
  label.className = 'reads';
  label.textContent = `参考${reads}件`;
  figure.append(label);
}
