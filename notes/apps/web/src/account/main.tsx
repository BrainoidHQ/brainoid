import { api } from '../api.ts';
import { boot } from '../boot.tsx';
import { AccountApp } from './app.tsx';
import { connectServices } from './services.ts';

void boot(async () => {
  connectServices(await api.getSignInServices());
  return <AccountApp />;
});
