import { expect, type Page } from '@playwright/test';
import { body } from './tools.ts';

/** 端末の画像を用意して、ノートやDriveに入れる。 */

/** 撮影した場所として、画像に入れておく文字。 */
export const PLACE = 'GPS 35.6812N 139.7671E';

export interface Picture {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** ブラウザーで描いた画像。撮影した場所の情報も付ける。 */
export async function draw(page: Page, name: string, color: string, side = 2400): Promise<Picture> {
  const encoded = await page.evaluate(
    async ([color, side]) => {
      const canvas = document.createElement('canvas');
      canvas.width = side;
      canvas.height = side / 2;
      const context = canvas.getContext('2d');
      if (!context) throw new Error();
      context.fillStyle = color;
      context.fillRect(0, 0, side, side / 2);
      context.fillStyle = '#fff';
      context.font = `${side / 12}px sans-serif`;
      context.fillText('Brainoid', side / 12, side / 4);
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1] ?? '';
    },
    [color, side] as const,
  );
  const jpeg = Buffer.from(encoded, 'base64');
  const exif = Buffer.from(`Exif\0\0${PLACE}`);
  const head = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
  const buffer = Buffer.concat([jpeg.subarray(0, 2), head, exif, jpeg.subarray(2)]);
  return { name, mimeType: 'image/jpeg', buffer };
}

/** 画像を、貼り付けるか、落とす。withTextなら、同じものの文字も付ける。 */
export async function give(
  page: Page,
  how: 'paste' | 'drop',
  pictures: Picture[],
  { text = '', onto = '.text' } = {},
): Promise<void> {
  const files = pictures.map(({ name, mimeType, buffer }) => ({
    name,
    type: mimeType,
    content: buffer.toString('base64'),
  }));
  await page.evaluate(
    ([how, files, text, onto]) => {
      const data = new DataTransfer();
      for (const { name, type, content } of files) {
        const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
        data.items.add(new File([bytes], name, { type }));
      }
      if (text) data.setData('text/plain', text);
      const target = document.querySelector(onto);
      const box = target?.getBoundingClientRect() ?? new DOMRect();
      const options = { bubbles: true, cancelable: true };
      target?.dispatchEvent(
        how === 'paste'
          ? new ClipboardEvent('paste', { ...options, clipboardData: data })
          : new DragEvent('drop', {
              ...options,
              dataTransfer: data,
              clientX: box.left + 2,
              clientY: box.top + 10,
            }),
      );
    },
    [how, files, text, onto] as const,
  );
}

export const figures = (page: Page) => body(page).locator('.ref-image img');
/** 入れた画像の、本文での書き方。 */
export const IMAGE = String.raw`!\[\]\(/files/[0-9a-f-]{36}\)`;
/** 送り終えて、見えている。 */
export async function expectShown(page: Page, count: number): Promise<void> {
  await expect(figures(page)).toHaveCount(count);
  await expect(page.locator('.image-state')).toHaveCount(0);
  for (const figure of await figures(page).all()) {
    await figure.scrollIntoViewIfNeeded();
    await expect
      .poll(() => figure.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(1600);
  }
}
/** openで開く選ぶ画面で、画像を選ぶ。 */
export const choose = async (page: Page, open: () => Promise<void>, pictures: Picture[]) => {
  const choosing = page.waitForEvent('filechooser');
  await open();
  await (await choosing).setFiles(pictures);
};
