import {
  isTypeRelation,
  type NoteFacts,
  noteKey,
  noteTitleSchema,
  PROPERTIES_MAX,
  PROPERTY_URL_MAX,
  PROPERTY_VALUE_MAX,
  PROPERTY_VALUES_MAX,
  type PropertyDefinition,
} from '@brainoid/notes-contract';
import type * as Y from '@y/y';
import { readImage } from './images.ts';
import { isRelationName, isUrl, linkedTitles, renameLinks } from './references.ts';

/**
 * ノートの型とプロパティ。本文には混ぜず、同じ文書の中の、別の場所に置く。
 * 同じ文書なので、同時に書いたときの合わせ方、送り損ねた分の控え、履歴は、本文と同じに働く。
 *
 * 項目も値も、名前を鍵にして1つずつ置く。2人が同時に「著者」を足しても欄は1つになり、
 * 同時に別の著者を足したら、どちらの値も残る。
 */
export const FACTS_ROOT = 'facts';
/** この画面で書いたことの目印。元に戻すときに、ほかの人の分と分ける。 */
export const FACTS_ORIGIN = { name: 'facts' };

interface StoredProperty {
  name: string;
  at: number;
}
interface StoredValue extends StoredProperty {
  text: string;
}
type Stored = { type: string } | { property: StoredProperty } | { value: StoredValue };

const TYPE = 'type';
// 名前にも値にも改行は入らないので、つなげても取り違えない。
const propertyKey = (name: string) => `property\n${noteKey(name)}`;
const valueKey = (name: string, text: string) => `value\n${noteKey(name)}\n${text}`;

export class FactsStore {
  private readonly doc: Y.Doc;
  /** 元に戻す範囲に加えるために、外からも見せる。 */
  readonly node: Y.Node;

  constructor(doc: Y.Doc) {
    this.doc = doc;
    this.node = doc.get(FACTS_ROOT);
  }

  read(): NoteFacts {
    const { type, properties } = this.load();
    return {
      type,
      properties: properties.slice(0, PROPERTIES_MAX).map(({ name, values }) => ({
        name,
        values: values.slice(0, PROPERTY_VALUES_MAX).map(({ text }) => text),
      })),
    };
  }

  /** ほかの人が変えたときにも呼ばれる。 */
  observe(listener: () => void): () => void {
    this.node.observe(listener);
    return () => this.node.unobserve(listener);
  }

  /** いくつかの変更を、1つにまとめる。 */
  edit(change: () => void): void {
    this.doc.transact(change, FACTS_ORIGIN);
  }

  setType(title: string | null): void {
    const type = title === null ? null : toTitle(title);
    if (type === null) this.node.deleteAttr(TYPE);
    else if (type !== this.load().type) this.put(TYPE, { type });
  }

  /** 値を足す。値がなければ、空の欄だけを作る。使えない名前と値は、何もしない。 */
  add(rawName: string, values: readonly string[] = []): void {
    const name = toName(rawName);
    if (name === null) return;
    const { properties } = this.load();
    const known = properties.find((property) => noteKey(property.name) === noteKey(name));
    if (!known) {
      this.put(propertyKey(name), { property: { name, at: next(properties) } });
    }
    let at = next(known?.values ?? []);
    for (const value of values) {
      const text = toValue(value);
      if (text === null || known?.values.some((one) => one.text === text)) continue;
      this.put(valueKey(name, text), { value: { name: known?.name ?? name, text, at: at++ } });
    }
  }

  /** 同じ場所のまま書き直す。空にしたら消す。 */
  changeValue(name: string, before: string, after: string): void {
    const property = this.find(name);
    const old = property?.values.find(({ text }) => text === before);
    const text = toValue(after);
    if (!property || !old || text === before) return;
    this.node.deleteAttr(valueKey(name, before));
    if (text === null || property.values.some((one) => one.text === text)) return;
    this.put(valueKey(name, text), { value: { name: property.name, text, at: old.at } });
  }

  removeValue(name: string, value: string): void {
    const property = this.find(name);
    if (!property?.values.some(({ text }) => text === value)) return;
    this.node.deleteAttr(valueKey(name, value));
  }

  removeProperty(name: string): void {
    const property = this.find(name);
    if (!property) return;
    this.node.deleteAttr(propertyKey(name));
    for (const { text } of property.values) this.node.deleteAttr(valueKey(name, text));
  }

  /** いまの中身に関わらず、渡したとおりにする。 */
  replace(facts: NoteFacts): void {
    for (const { name } of this.load().properties) this.removeProperty(name);
    this.setType(facts.type);
    this.merge(facts);
  }

  /** 足りない分だけを足す。型がすでにあれば、変えない。 */
  merge({ type, properties }: NoteFacts): void {
    if (this.load().type === null) this.setType(type);
    for (const { name, values } of properties) this.add(name, values);
  }

  /** 改名したノートへのリンクと、そのノートの名前を使ったプロパティを、新しい名前にする。 */
  rename(oldKey: string, newTitle: string): void {
    const { type, properties } = this.load();
    if (type !== null && noteKey(type) === oldKey) this.setType(newTitle);
    for (const { name, values } of properties) {
      for (const { text } of values)
        this.changeValue(name, text, renameLinks(text, oldKey, newTitle));
      if (noteKey(name) === oldKey) this.renameProperty(name, newTitle);
    }
  }

  private renameProperty(before: string, after: string): void {
    const property = this.find(before);
    const name = toName(after);
    if (!property || name === null) return;
    const isNew = !this.find(name) || noteKey(name) === noteKey(before);
    this.removeProperty(before);
    // 新しい名前の欄がもうあれば、そこに値を足す。
    if (isNew) this.put(propertyKey(name), { property: { name, at: property.at } });
    this.add(
      name,
      property.values.map(({ text }) => text),
    );
  }

  private put(key: string, stored: Stored): void {
    this.node.setAttr(key, stored);
  }

  private find(name: string) {
    return this.load().properties.find((property) => noteKey(property.name) === noteKey(name));
  }

  /**
   * ほかの画面から届くものなので、形を確かめながら読む。
   * 欄を消すのと同時に、ほかの人が値を足していたら、値のために欄を残す。
   */
  private load() {
    let type: string | null = null;
    const found = new Map<string, StoredProperty & { values: StoredValue[] }>();
    const values: StoredValue[] = [];
    this.node.forEachAttr((stored: unknown, key: unknown) => {
      if (!isRecord(stored)) return;
      if (key === TYPE) type = toTitle(stored.type);
      const { property, value } = stored;
      if (isPlaced(property) && key === propertyKey(property.name)) {
        found.set(noteKey(property.name), { ...property, values: [] });
      }
      if (isPlaced(value) && 'text' in value && typeof value.text === 'string') {
        const { name, at, text } = value;
        if (key === valueKey(name, text) && toValue(text) === text) values.push({ name, at, text });
      }
    });
    for (const value of values) {
      const key = noteKey(value.name);
      const property = found.get(key) ?? { name: value.name, at: value.at, values: [] };
      property.values.push(value);
      found.set(key, property);
    }
    const properties = [...found.values()].toSorted(
      (a, b) => a.at - b.at || compare(noteKey(a.name), noteKey(b.name)),
    );
    for (const property of properties) {
      property.values.sort((a, b) => a.at - b.at || compare(a.text, b.text));
    }
    return { type, properties };
  }
}

/** 値が入っているか、型があるか。 */
export const hasFacts = ({ type, properties }: NoteFacts): boolean =>
  type !== null || properties.length > 0;

/** クラスのノートの欄を、プロパティの定義として読む。 */
export const definitionsOf = ({ properties }: NoteFacts): PropertyDefinition[] =>
  properties.map(({ name, values }) => {
    const value = values.join('、');
    return { name, value, target: linkedTitles(value)[0] ?? null };
  });

const next = (placed: readonly { at: number }[]) =>
  placed.reduce((last, { at }) => Math.max(last, at), 0) + 1;

/** どの画面でも同じ順になるように、言語の設定によらない比べ方をする。 */
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isPlaced = (value: unknown): value is StoredProperty =>
  isRecord(value) &&
  typeof value.name === 'string' &&
  toName(value.name) === value.name &&
  Number.isFinite(value.at);

const toTitle = (value: unknown): string | null => noteTitleSchema.safeParse(value).data ?? null;

/** プロパティの名前。型と同じ名前は、型の欄と紛らわしいので使えない。 */
export function toName(value: string): string | null {
  const name = value.replace(/\s+/gu, ' ').trim();
  return isRelationName(name) && !isTypeRelation(name) ? name : null;
}

function toValue(value: string): string | null {
  const text = value.replace(/\s+/gu, ' ').trim();
  return text && isShortEnough(text) ? text : null;
}

/** 欄に収まる長さか。長い文は、本文に書いてもらう。 */
export const isShortEnough = (value: string): boolean =>
  value.length <= PROPERTY_VALUE_MAX ||
  (value.length <= PROPERTY_URL_MAX && (readImage(value) !== null || isUrl(value)));
