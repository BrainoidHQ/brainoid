import type { AppEnv, HttpLimits, User } from '@brainoid/account-core';
import { filesSchema, startImageSchema } from '@brainoid/drive-contract';
import { imageDrive } from '@brainoid/drive-core';
import {
  addPresetClassSchema,
  answerQuestionSchema,
  approveAgentSchema,
  askSchema,
  chatQuestionSchema,
  checkAgentSchema,
  confirmTidiedSchema,
  createNoteSchema,
  decideSuggestionSchema,
  existingTitlesSchema,
  importSchema,
  isDay,
  nameSpeakerSchema,
  type ProjectSummary,
  requestRewriteSchema,
  savePageSchema,
  startRecordingSchema,
  tickTaskSchema,
  updateNoteSchema,
} from '@brainoid/notes-contract';
import {
  addPresetClass,
  answerQuestion,
  approveAgent,
  askForReply,
  askInChat,
  changeKind,
  collectNotes,
  confirmTidied,
  createNote,
  decideSuggestion,
  deleteChat,
  deleteNote,
  dropRewrite,
  eraseRecording,
  existingTitles,
  exportNote,
  exportProject,
  findCheck,
  findClass,
  findNoteByTitle,
  findPage,
  findRelated,
  finishImage,
  getAgent,
  getAudio,
  getChat,
  getNote,
  getOrigin,
  getProject,
  getRewrite,
  getStop,
  getTranscript,
  getVersion,
  importNotes,
  indexOwnEdits,
  keepNote,
  listAgents,
  listChats,
  listDeletedNotes,
  listNotes,
  listPresetClasses,
  listProvisional,
  listPublished,
  listRecordings,
  listReplies,
  listSuggestions,
  listTasks,
  listTidied,
  listVersions,
  nameSpeaker,
  publishNote,
  type RecordingDependencies,
  readCursor,
  readVersionCursor,
  recordingAllowance,
  renameNote,
  requestCheck,
  requestMinutes,
  requestRewrite,
  restoreNote,
  restoreVersion,
  runAgentNow,
  savePage,
  searchNotes,
  startImage,
  startRecording,
  stopAgent,
  stopAnswering,
  stopMinutes,
  stopReply,
  suggestProperties,
  suggestTitles,
  tickTask,
  undoRun,
  undoTidied,
  unpublishNote,
  viewImages,
} from '@brainoid/notes-core';
import { AppError, limitBody, readId, readJson, readSkip } from '@brainoid/shared-server';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';

type NoteEnv = { Variables: AppEnv['Variables'] & { project: ProjectSummary } };
// 画面は、130万文字までに分けて送ってくる。Cloud Runが受け取れるのは32MBまで。
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

/** ノートの操作。ログインの確認は、つなぎ先のprojectsが済ませている。 */
export function noteRoutes(
  asking: RecordingDependencies,
  limited: HttpLimits,
  /** ファイルを増やす操作に付ける。 */
  takesFiles: MiddlewareHandler,
): Hono<NoteEnv> {
  const { db } = asking;
  const writing = limited.writing(db);
  // 頼むたびに記録が残り、費用を数える間は、ほかの人が頼むのも待たせる。
  const asksAi = limited.changing(5);
  // 改名すると、このノートへのリンクを、ほかのノートの中でも書き換える。
  const renames = limited.changing(5);
  const large = limitBody(MAX_IMPORT_BYTES);
  // 読むのに時間がかかるものに付ける。その間に外された人には、読めたものを渡さない。
  const rechecking = createMiddleware<NoteEnv>(async (c, next) => {
    await next();
    if (!c.error) await getProject(db, c.get('user').id, c.get('project').slug);
  });
  // 自分の書いたものが、必ず入っているようにする。働かせすぎの人の分は、同期サーバーの反映を待ってもらう。
  const fresh = createMiddleware<NoteEnv>(async (c, next) => {
    if (!limited.isTired(c.get('identity').uid)) {
      await indexOwnEdits(db, c.get('project').id, c.get('user').id);
    }
    await rechecking(c, next);
  });
  const routes = new Hono<NoteEnv>();
  routes.use(async (c, next) => {
    c.set('project', await getProject(db, c.get('user').id, c.req.param('slug') ?? ''));
    await next();
  });

  return routes
    .get('/notes', async (c) => {
      const cursor = readCursor(c.req.query('after'));
      return c.json(await listNotes(db, c.get('project'), cursor));
    })
    .post('/notes', limited.changing(1), writing, async (c) => {
      const { title, kind } = await readJson(c, createNoteSchema);
      return c.json(await createNote(db, c.get('project'), c.get('user').id, title, kind), 201);
    })
    .get('/note-by-title', async (c) =>
      c.json(await findNoteByTitle(db, c.get('project'), c.req.query('title') ?? '')),
    )
    .get('/class', fresh, async (c) => {
      const project = c.get('project');
      return c.json(await findClass(db, project, c.req.query('title') ?? ''));
    })
    .get('/preset-classes', fresh, async (c) =>
      c.json(await listPresetClasses(db, c.get('project'))),
    )
    .post('/preset-classes', limited.changing(1), writing, async (c) => {
      const { title } = await readJson(c, addPresetClassSchema);
      return c.json(await addPresetClass(db, c.get('project'), c.get('user').id, title));
    })
    .get('/properties', async (c) =>
      c.json(await suggestProperties(db, c.get('project'), (c.req.query('q') ?? '').slice(0, 200))),
    )
    .get('/titles', async (c) =>
      c.json(
        await suggestTitles(
          db,
          c.get('project'),
          c.req.query('q') ?? '',
          c.req.query('relation') ?? '',
          c.req.query('fitting') !== undefined,
        ),
      ),
    )
    .get('/related', fresh, async (c) => {
      const project = c.get('project');
      const isAll = c.req.query('all') === '1';
      return c.json(await findRelated(db, project, c.req.query('title') ?? '', isAll));
    })
    .get('/collection', fresh, async (c) => {
      const project = c.get('project');
      const by = c.req.query('by') ?? '';
      return c.json(await collectNotes(db, project, c.req.query('title') ?? '', by));
    })
    .get('/tasks', fresh, async (c) => {
      const from = c.req.query('from');
      return c.json(
        await listTasks(db, c.get('project'), c.get('user').id, {
          on: readDay(c, 'on'),
          until: readDay(c, 'until'),
          from: from === undefined ? from : readId(from),
          isAll: c.req.query('all') === '1',
        }),
      );
    })
    .post('/tasks/tick', limited.changing(1), writing, async (c) => {
      const ticked = await readJson(c, tickTaskSchema);
      await tickTask(db, c.get('project'), c.get('user').id, ticked);
      return c.body(null, 204);
    })
    .get('/pages', fresh, async (c) =>
      c.json(await findPage(db, c.get('project'), c.req.query('url') ?? '')),
    )
    .post('/pages', limited.changing(2), writing, fresh, async (c) => {
      const page = await readJson(c, savePageSchema);
      return c.json(await savePage(db, c.get('project'), c.get('user').id, page));
    })
    .get('/search', fresh, async (c) => {
      const project = c.get('project');
      return c.json(await searchNotes(db, project, c.req.query('q') ?? '', readSkip(c)));
    })
    .post('/titles/existing', async (c) => {
      const { titles, from } = await readJson(c, existingTitlesSchema);
      return c.json(await existingTitles(db, c.get('project'), titles, from));
    })
    .get('/deleted-notes', async (c) => c.json(await listDeletedNotes(db, c.get('project'))))
    .post('/import', limited.reading, writing, limited.importing, large, async (c) => {
      const { notes } = await readJson(c, importSchema);
      const user = c.get('user');
      // 1つずつは小さくても、まとめると、1日に書ける量を大きく超えることがある。
      const requireRoom = () => limited.requireRoom(db, user);
      return c.json(await importNotes(db, c.get('project'), user.id, notes, requireRoom));
    })
    .get('/export', limited.changing(30), async (c) => {
      const leave = limited.startExport(c.get('identity').uid);
      const zip = await exportProject(asking, c.get('project'), c.get('user').id, leave);
      return c.body(zip, 200, { 'Content-Type': 'application/zip' });
    })
    .get('/notes/:noteId', async (c) =>
      c.json(await getNote(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .patch('/notes/:noteId', renames, async (c) => {
      const { title, kind } = await readJson(c, updateNoteSchema);
      const project = c.get('project');
      const userId = c.get('user').id;
      const noteId = readId(c.req.param('noteId'));
      if (title !== undefined) await renameNote(db, project, userId, noteId, title);
      if (kind !== undefined) await changeKind(db, project, userId, noteId, kind);
      return c.json(await getNote(db, project, noteId));
    })
    .delete('/notes/:noteId', async (c) => {
      await deleteNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId')));
      return c.body(null, 204);
    })
    .post('/notes/:noteId/restore', async (c) =>
      c.json(
        await restoreNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .get('/published-notes', async (c) => c.json(await listPublished(db, c.get('project'))))
    .get('/notes/:noteId/publication-stop', async (c) =>
      c.json(await getStop(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .put('/notes/:noteId/publication', limited.changing(1), async (c) =>
      c.json(
        await publishNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .delete('/notes/:noteId/publication', async (c) =>
      c.json(
        await unpublishNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .get('/notes/:noteId/markdown', limited.reading, async (c) =>
      c.text(
        await exportNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .get('/chats', async (c) => c.json(await listChats(db, c.get('project'), c.get('user').id)))
    .post('/chats', asksAi, async (c) => {
      const { question } = await readJson(c, chatQuestionSchema);
      return c.json(await askInChat(asking, c.get('project'), c.get('user').id, question), 202);
    })
    .get('/chats/:chatId', async (c) => {
      const chatId = readId(c.req.param('chatId'));
      return c.json(await getChat(db, c.get('project'), c.get('user').id, chatId));
    })
    .post('/chats/:chatId', asksAi, async (c) => {
      const { question } = await readJson(c, chatQuestionSchema);
      const chatId = readId(c.req.param('chatId'));
      const userId = c.get('user').id;
      return c.json(await askInChat(asking, c.get('project'), userId, question, chatId), 202);
    })
    .post('/chats/:chatId/stop', async (c) => {
      const chatId = readId(c.req.param('chatId'));
      await stopAnswering(db, c.get('project'), c.get('user').id, chatId);
      return c.body(null, 204);
    })
    .delete('/chats/:chatId', async (c) => {
      const chatId = readId(c.req.param('chatId'));
      await deleteChat(db, c.get('project'), c.get('user').id, chatId);
      return c.body(null, 204);
    })
    .get('/agents', async (c) => c.json(await listAgents(db, c.get('project'))))
    .get('/notes/:noteId/replies', async (c) =>
      c.json(
        await listReplies(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .post('/notes/:noteId/replies', asksAi, async (c) => {
      const { question } = await readJson(c, askSchema);
      const noteId = readId(c.req.param('noteId'));
      const userId = c.get('user').id;
      return c.json(await askForReply(asking, c.get('project'), userId, noteId, question), 202);
    })
    .post('/notes/:noteId/replies/:replyId/stop', async (c) => {
      const noteId = readId(c.req.param('noteId'));
      await stopReply(
        db,
        c.get('project'),
        c.get('user').id,
        noteId,
        readId(c.req.param('replyId')),
      );
      return c.body(null, 204);
    })
    .post('/notes/:noteId/rewrites', asksAi, async (c) => {
      const input = await readJson(c, requestRewriteSchema);
      const noteId = readId(c.req.param('noteId'));
      const userId = c.get('user').id;
      return c.json(await requestRewrite(asking, c.get('project'), userId, noteId, input), 202);
    })
    .get('/notes/:noteId/rewrites/:rewriteId', async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const rewriteId = readId(c.req.param('rewriteId'));
      const userId = c.get('user').id;
      return c.json(await getRewrite(db, c.get('project'), userId, noteId, rewriteId));
    })
    .delete('/notes/:noteId/rewrites/:rewriteId', async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const rewriteId = readId(c.req.param('rewriteId'));
      await dropRewrite(db, c.get('project'), c.get('user').id, noteId, rewriteId);
      return c.body(null, 204);
    })
    .post('/images', takesFiles, limited.changing(1), async (c) => {
      const input = await readJson(c, startImageSchema);
      const drive = imageDrive(asking);
      return c.json(await startImage(db, drive, c.get('project'), c.get('user').id, input), 201);
    })
    .post('/images/view', async (c) => {
      const { ids } = await readJson(c, filesSchema);
      return c.json(await viewImages(db, imageDrive(asking), c.get('project'), ids));
    })
    .post('/images/:fileId/finish', async (c) => {
      const fileId = readId(c.req.param('fileId'));
      await finishImage(db, imageDrive(asking), c.get('project'), c.get('user').id, fileId);
      return c.body(null, 204);
    })
    .get('/recording-allowance', async (c) =>
      c.json(await recordingAllowance(asking, c.get('user').id)),
    )
    .get('/notes/:noteId/recordings', async (c) => {
      const noteId = readId(c.req.param('noteId'));
      return c.json(await listRecordings(db, c.get('project'), c.get('user').id, noteId));
    })
    .post('/notes/:noteId/recordings', takesFiles, asksAi, async (c) => {
      const input = await readJson(c, startRecordingSchema);
      const noteId = readId(c.req.param('noteId'));
      const userId = c.get('user').id;
      return c.json(await startRecording(asking, c.get('project'), userId, noteId, input), 201);
    })
    .post('/notes/:noteId/recordings/:recordingId/minutes', asksAi, writing, async (c) => {
      const { project, userId, noteId, recordingId } = recordingAt(c);
      return c.json(await requestMinutes(asking, project, userId, noteId, recordingId), 202);
    })
    .post('/notes/:noteId/recordings/:recordingId/stop', async (c) => {
      const { project, userId, noteId, recordingId } = recordingAt(c);
      await stopMinutes(db, project, userId, noteId, recordingId);
      return c.body(null, 204);
    })
    .get('/notes/:noteId/recordings/:recordingId/transcript', limited.reading, async (c) => {
      const { project, noteId, recordingId } = recordingAt(c);
      return c.json(await getTranscript(db, project, noteId, recordingId));
    })
    .get('/notes/:noteId/recordings/:recordingId/audio', async (c) => {
      const { project, noteId, recordingId } = recordingAt(c);
      return c.json(await getAudio(asking, project, noteId, recordingId));
    })
    .post(
      '/notes/:noteId/recordings/:recordingId/questions/:questionId',
      limited.changing(1),
      writing,
      async (c) => {
        const { answer } = await readJson(c, answerQuestionSchema);
        await answerQuestion(db, recordingAt(c), readId(c.req.param('questionId')), answer);
        return c.body(null, 204);
      },
    )
    .put(
      '/notes/:noteId/recordings/:recordingId/speakers/:speaker',
      limited.changing(1),
      writing,
      async (c) => {
        const { name } = await readJson(c, nameSpeakerSchema);
        await nameSpeaker(db, recordingAt(c), Number(c.req.param('speaker')), name);
        return c.body(null, 204);
      },
    )
    .delete('/notes/:noteId/recordings/:recordingId', async (c) => {
      const { project, userId, noteId, recordingId } = recordingAt(c);
      const only = c.req.query('only') === 'audio' ? 'audio' : 'all';
      await eraseRecording(asking, project, userId, noteId, recordingId, only);
      return c.body(null, 204);
    })
    .get('/notes/:noteId/agent', async (c) =>
      c.json(await getAgent(db, asking.env, c.get('project'), readId(c.req.param('noteId')))),
    )
    .get('/notes/:noteId/agent/check', async (c) =>
      c.json(await findCheck(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .post('/notes/:noteId/agent/check', asksAi, async (c) => {
      const input = await readJson(c, checkAgentSchema);
      const noteId = readId(c.req.param('noteId'));
      const userId = c.get('user').id;
      return c.json(await requestCheck(asking, c.get('project'), userId, noteId, input), 202);
    })
    .post('/notes/:noteId/agent/approve', asksAi, async (c) => {
      const input = await readJson(c, approveAgentSchema);
      const noteId = readId(c.req.param('noteId'));
      await approveAgent(asking, c.get('project'), c.get('user').id, noteId, input);
      return c.body(null, 204);
    })
    .post('/notes/:noteId/agent/stop', async (c) => {
      await stopAgent(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId')));
      return c.body(null, 204);
    })
    .post('/notes/:noteId/agent/run', asksAi, async (c) => {
      const noteId = readId(c.req.param('noteId'));
      await runAgentNow(asking, c.get('project'), c.get('user').id, noteId);
      return c.body(null, 204);
    })
    .post('/runs/:runId/undo', limited.changing(5), async (c) =>
      c.json(await undoRun(db, c.get('project'), c.get('user').id, readId(c.req.param('runId')))),
    )
    .get('/provisional-notes', async (c) => c.json(await listProvisional(db, c.get('project'))))
    .get('/notes/:noteId/origin', async (c) =>
      c.json(await getOrigin(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .post('/notes/:noteId/keep', async (c) =>
      c.json(await keepNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId')))),
    )
    .get('/notes/:noteId/tidied', async (c) =>
      c.json(await listTidied(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .post('/notes/:noteId/tidied/confirm', async (c) => {
      const { name } = await readJson(c, confirmTidiedSchema);
      const noteId = readId(c.req.param('noteId'));
      await confirmTidied(db, c.get('project'), c.get('user').id, noteId, name);
      return c.body(null, 204);
    })
    .post('/notes/:noteId/tidied/undo', limited.changing(1), async (c) => {
      await undoTidied(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId')));
      return c.body(null, 204);
    })
    .get('/notes/:noteId/suggestions', async (c) =>
      c.json(await listSuggestions(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .post('/notes/:noteId/suggestions/:suggestionId', async (c) => {
      const { accept } = await readJson(c, decideSuggestionSchema);
      const noteId = readId(c.req.param('noteId'));
      const suggestionId = readId(c.req.param('suggestionId'));
      await decideSuggestion(db, c.get('project'), c.get('user').id, noteId, suggestionId, accept);
      return c.body(null, 204);
    })
    .get('/notes/:noteId/versions', limited.reading, rechecking, async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const before = readVersionCursor(c.req.query('before'));
      return c.json(await listVersions(db, asking.env, c.get('project'), noteId, before));
    })
    .get('/notes/:noteId/versions/:versionId', limited.reading, rechecking, async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const versionId = readId(c.req.param('versionId'));
      return c.json(await getVersion(db, c.get('project'), noteId, versionId));
    })
    .post('/notes/:noteId/versions/:versionId/restore', limited.changing(5), writing, async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const versionId = readId(c.req.param('versionId'));
      await restoreVersion(db, c.get('project'), c.get('user').id, noteId, versionId);
      return c.body(null, 204);
    });
}

const recordingAt = (c: Context) => ({
  project: c.get('project') as ProjectSummary,
  userId: (c.get('user') as User).id,
  noteId: readId(c.req.param('noteId') ?? ''),
  recordingId: readId(c.req.param('recordingId') ?? ''),
});

function readDay(c: Context, name: string): string | undefined {
  const day = c.req.query(name);
  if (day !== undefined && !isDay(day)) throw new AppError('bad_request', '日付を読み取れません');
  return day;
}
