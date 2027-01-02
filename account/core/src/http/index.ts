/** APIに来た相手を確かめる。どの製品のアドレスに、だれが、どの画面から来たか。 */

export { type AppEnv, createEntrance, type Entrance } from './entrance.ts';
export { HttpLimits } from './limiting.ts';
export { isOwnPage } from './places.ts';
