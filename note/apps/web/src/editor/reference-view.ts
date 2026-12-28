import {
  AI_NAME,
  isActiveReply,
  isAiName,
  type Member,
  pageKey,
  type Reply,
} from '@brainoid/contract';
import {
  $isReferenceNode,
  imageSource,
  ReferenceNode,
  type ReferenceTarget,
  replyIdOf,
} from '@brainoid/document';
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
import { linkPath } from '../links.ts';
import { BROKEN_IMAGE } from '../parts/picture.tsx';

interface ReferenceViewOptions {
  slug: string;
  navigate(path: string): void;
  /** 渡したタイトルのうち、開くと何かがあるものを返す。 */
  findExisting(titles: string[]): Promise<string[]>;
  canAsk: boolean;
  onAiUsed(): void;
  onAiIcon(refId: string, element: HTMLElement): void;
}

const CHECK_DELAY_MS = 300;

/** 本文の中のリンク、アイコン、画像の見た目と、押したときの動き。本文の文字には触らない。 */
export class ReferenceView {
  private readonly editor: LexicalEditor;
  private readonly root: HTMLElement;
  private readonly options: ReferenceViewOptions;
  private readonly keys = new Set<NodeKey>();
  private readonly exists = new Map<string, boolean>();
  private readonly unchecked = new Map<string, string>();
  private checkTimer: ReturnType<typeof setTimeout> | undefined;
  private photos = new Map<string, Member>();
  private replies = new Map<string, Reply>();
  private editing = new Set<NodeKey>();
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
      editor.registerMutationListener(ReferenceNode, (changes) => {
        for (const [key, change] of changes) {
          if (change === 'destroyed') this.keys.delete(key);
          else {
            this.keys.add(key);
            this.decorate(key);
          }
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
    this.root.removeEventListener('mousedown', this.keepCaret);
    this.root.removeEventListener('click', this.follow);
    this.root.removeEventListener('auxclick', this.follow);
  }

  setMembers(members: readonly Member[]): void {
    this.photos = new Map(
      members.flatMap((member) => member.usernames.map((name) => [pageKey(name), member])),
    );
    for (const key of this.keys) this.decorate(key);
  }

  setReplies(replies: readonly Reply[]): void {
    this.replies = new Map(replies.map((reply) => [reply.id, reply]));
    for (const key of this.keys) {
      if (this.editor.getElementByKey(key)?.dataset.ai !== undefined) this.decorate(key);
    }
  }

  /** カーソルのあるリンクを開く。 */
  openAtCaret(newTab: boolean): boolean {
    const [key] = this.editing;
    const element = key ? this.editor.getElementByKey(key) : null;
    if (element?.dataset.ai) {
      this.options.onAiIcon(element.dataset.ai, element);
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
    if (this.options.canAsk && target?.kind === 'icon' && isAiName(target.name)) {
      this.decorateAi(element, refId);
      return;
    }
    delete element.dataset.ai;
    element.dataset.href = target ? this.hrefOf(target) : '';
    applyHref(element);
    if (target?.kind === 'page') {
      element.classList.toggle('missing', this.exists.get(pageKey(target.title)) === false);
      this.checkLater(target.title);
    }
    showFigure(element.firstElementChild as HTMLElement, target, this.photos);
  }

  /** AIのアイコン。返事のものなら、何ページを読んだかも添える。押すと、ページは開かずに説明が出る。 */
  private decorateAi(element: HTMLElement, refId: string): void {
    this.options.onAiUsed();
    const reply = this.replies.get(replyIdOf(refId) ?? '');
    element.dataset.ai = refId;
    element.dataset.href = '';
    applyHref(element);
    element.classList.toggle('writing', reply !== undefined && isActiveReply(reply));
    showAiFigure(element.firstElementChild as HTMLElement, reply?.reads.length ?? 0);
  }

  private hrefOf(target: ReferenceTarget): string {
    switch (target.kind) {
      case 'page':
        return linkPath(this.options.slug, target.title);
      case 'icon':
        return linkPath(this.options.slug, target.name);
      case 'url':
      case 'image':
        return target.url;
    }
  }

  // ---- 開いても何もないリンク ----

  private checkLater(title: string): void {
    const key = pageKey(title);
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
      const keys = new Set(found.map(pageKey));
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
    if (closedLink(event) || aiIcon(event)) event.preventDefault();
  };

  private readonly follow = (event: MouseEvent) => {
    const icon = aiIcon(event);
    if (icon && event.button === 0) {
      event.preventDefault();
      this.options.onAiIcon(icon.dataset.ai ?? '', icon);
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

const aiIcon = (event: MouseEvent): HTMLElement | null =>
  event.target instanceof Element
    ? event.target.closest<HTMLElement>('a.ref[data-ai]:not(.editing)')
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
  photos: ReadonlyMap<string, Member>,
): void {
  const member = target?.kind === 'icon' ? photos.get(pageKey(target.name)) : undefined;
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

function showAiFigure(figure: HTMLElement, reads: number): void {
  const shown = `ai ${reads}`;
  if (figure.dataset.shown === shown) return;
  figure.dataset.shown = shown;
  const document = figure.ownerDocument;
  const face = document.createElement('span');
  face.className = 'avatar ai';
  face.textContent = AI_NAME;
  figure.replaceChildren(face);
  figure.title = reads ? '読んだページを見る' : AI_NAME;
  if (!reads) return;
  const note = document.createElement('span');
  note.className = 'reads';
  note.textContent = `参考${reads}ページ`;
  figure.append(note);
}
