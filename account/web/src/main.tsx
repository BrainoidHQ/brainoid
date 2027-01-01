import { boot } from '@brainoid/shared-web/boot.tsx';
import { accountApi } from './api.ts';
import { AccountApp } from './app.tsx';
import { connectServices } from './services.ts';
import './styles.css';

void boot(async () => {
  connectServices(await accountApi.getSignInServices());
  return <AccountApp />;
});
