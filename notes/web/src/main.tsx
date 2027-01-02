import { boot } from '@brainoid/shared-web/boot.tsx';
import { prepareNoteAi } from './ai.ts';
import { App } from './app.tsx';
import { prepareImages } from './images/available.ts';
import { forgetSigningIn } from './signing-in.ts';
import { prepareSignup } from './signup.ts';
import { syncWith } from './sync/url.ts';
import './styles.css';

// Notesの画面でログインしていた版が、ブラウザに残した通行証。もう使わないので消す。
indexedDB.deleteDatabase('firebaseLocalStorageDb');

void boot((config, person) => {
  if (person) forgetSigningIn();
  syncWith(config.syncUrl);
  prepareImages(config.images, config.recordings);
  prepareNoteAi(config);
  prepareSignup(config.inviteOnly);
  return <App />;
});
