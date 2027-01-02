import { AppError, Suspicious } from '@brainoid/shared-server';

/** 参加していない人には、あるかどうかも教えない。 */
export const projectNotFound = () =>
  new Suspicious(
    'prowling',
    'not_found',
    'プロジェクトが見つかりません。URLが正しいか、プロジェクトに参加しているかを確認してください',
  );

export const noteNotFound = () =>
  new AppError('not_found', 'ノートが見つかりません。削除されたか、別のプロジェクトのノートです');
