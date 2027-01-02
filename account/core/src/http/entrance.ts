import type { Pausable } from '@brainoid/account-contract';
import type { Database, PublicEnv } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import type { MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AddressEnv, Administration, ProviderEnv } from '../env.ts';
import { PauseBoard } from '../guard/pauses.ts';
import type { Login } from '../index.ts';
import type { Limits } from '../limits/limits.ts';
import type { StopWork } from '../people/people.ts';
import { findUser, type User } from '../people/users.ts';
import { HttpLimits } from './limiting.ts';
import { createPlaces, type Places } from './places.ts';

/** どの製品のAPIにも渡す、だれが、どのアドレスから呼んだかの確かめ方。 */

export type AppEnv = {
  Bindings: { incoming?: { socket: { remoteAddress?: string } } };
  Variables: { identity: Login; user: User };
};

export interface Entrance {
  places: Places;
  limited: HttpLimits;
  /** ログインだけを確かめる。招待を受ける前の人も通る。 */
  authenticated: MiddlewareHandler<AppEnv>;
  /** ログインしている、登録済みの人だけを通す。 */
  members: readonly [MiddlewareHandler<AppEnv>, MiddlewareHandler<AppEnv>];
  /** 運営する人が止めている間は、断る。 */
  unlessPaused(what: Pausable): MiddlewareHandler;
}

export interface EntranceDependencies {
  db: Database;
  env: AddressEnv & ProviderEnv & Administration & Pick<PublicEnv, 'CLIENT_IP_HEADER'>;
  limits: Limits;
  stopWork: StopWork;
  /** 止めているかを確かめ直すまでの時間。試験で差し替える。 */
  pausesFreshMs?: number | undefined;
}

export function createEntrance({
  db,
  env,
  limits,
  stopWork,
  pausesFreshMs,
}: EntranceDependencies): Entrance {
  const places = createPlaces(env);
  const limited = new HttpLimits(db, limits, env, stopWork);
  const board = new PauseBoard(db, pausesFreshMs);

  const authenticated = createMiddleware<AppEnv>(async (c, next) => {
    try {
      c.set('identity', await places.identify(db, c));
    } catch (error) {
      limited.countStranger(c);
      throw error;
    }
    await limited.inTurn(c, next);
  });

  const registered = createMiddleware<AppEnv>(async (c, next) => {
    const user = await findUser(db, c.get('identity'));
    if (!user) throw new AppError('invite_required', '現在は、招待された方だけが利用できます');
    c.set('user', user);
    await next();
  });

  return {
    places,
    limited,
    authenticated,
    members: [authenticated, registered],
    unlessPaused: (what) =>
      createMiddleware(async (_c, next) => {
        await board.require(what);
        await next();
      }),
  };
}
