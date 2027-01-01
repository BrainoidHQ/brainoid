import { App } from './app.tsx';
import { boot } from './boot.tsx';
import { prepareImages } from './images/available.ts';
import { forgetSigningIn } from './signing-in.ts';
import { syncWith } from './sync/url.ts';

// Notesの画面でログインしていた版が、ブラウザに残した通行証。もう使わないので消す。
indexedDB.deleteDatabase('firebaseLocalStorageDb');

void boot(({ syncUrl, images, recordings }, person) => {
  if (person) forgetSigningIn();
  syncWith(syncUrl);
  prepareImages(images, recordings);
  return <App />;
});
