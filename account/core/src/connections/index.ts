/** 外部のアプリ（ClaudeやChatGPTなど）に、本人が許可したつながり。何を見せるかは、製品の側が決める。 */

export {
  type Client,
  canReturnTo,
  createClientFinder,
  describeApp,
  type FindClient,
  registerClient,
  toApp,
} from './clients.ts';
export {
  allowApp,
  endAllConnections,
  endConnection,
  endConnectionOf,
  endEveryConnection,
  findConnection,
  findConnections,
  listConnections,
  type OpenConnection,
  purgeConnections,
  renewTokens,
  type Tokens,
  useConnectionCode,
} from './connections.ts';
