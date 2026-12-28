let url = '';

/** 同期サーバーのURLは、起動したときにサーバーから受け取る。 */
export function syncWith(value: string): void {
  url = value;
}
export const syncUrl = () => url;
