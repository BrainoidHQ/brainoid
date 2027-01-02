import { render } from '@brainoid/shared-web/boot.tsx';
import { prepareContact } from '@brainoid/shared-web/contact.ts';
import { preparePlus } from '@brainoid/shared-web/plus.ts';
import { prepareUrls } from '@brainoid/shared-web/urls.ts';
import { adminApi } from './api.ts';
import { AdminApp } from './app.tsx';

// だれが使っているかは、この画面が届く前に、管理画面の入口で確かめてある。Brainoidのログインは使わない。
void render(async () => {
  const config = await adminApi.config();
  prepareUrls(config.urls);
  prepareContact(config.contactEmail);
  preparePlus(config);
  return <AdminApp usesBalance={config.usesBalance} />;
});
