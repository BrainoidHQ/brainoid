import { boot } from '@brainoid/shared-web/boot.tsx';
import { DriveApp } from './app.tsx';
import './styles.css';

void boot((config) => <DriveApp mayAdd={config.images} />);
