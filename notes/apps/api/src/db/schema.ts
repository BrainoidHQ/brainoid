import {
  type AgentPermission,
  AUDIO_PROBLEMS,
  DOCUMENT_FORMAT,
  type ImpossiblePart,
  type MinutesQuestion,
  NOTE_KINDS,
  type NoteChange,
  type NoteFacts,
  type NoteProperty,
  PAUSABLE,
  REPLY_PROBLEMS,
  REPLY_STATUSES,
  type RewriteRequest,
  ROLES,
  type TidiedField,
  type Transcript,
} from '@brainoid/contract';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';

const bytes = customType<{ data: Uint8Array<ArrayBuffer>; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  fromDriver: (value) => new Uint8Array(value),
});
const sequence = () => bigint({ mode: 'number' });
/** 本文の形式の番号。書いたサーバーの番号が入る。 */
const documentFormat = () =>
  smallint()
    .notNull()
    .$defaultFn(() => DOCUMENT_FORMAT);

const id = () =>
  uuid()
    .primaryKey()
    .$defaultFn(() => uuidv7());
const time = () => timestamp({ withTimezone: true, mode: 'date' });
const createdAt = () => time().notNull().defaultNow();

export const memberRole = pgEnum('member_role', ROLES);
export const noteKind = pgEnum('note_kind', NOTE_KINDS);
export const runStatus = pgEnum('run_status', REPLY_STATUSES);
export const runProblem = pgEnum('run_problem', REPLY_PROBLEMS);
export const suggestionStatus = pgEnum('suggestion_status', ['open', 'accepted', 'declined']);

export const users = pgTable('users', {
  id: id(),
  /** Identity Platformが発行する、変わらない利用者番号。 */
  authUid: text().notNull().unique('users_auth_uid_unique'),
  /** 本人のものと確かめられたものだけ。GitHubなどで登録した人は、空のことがある。 */
  email: text(),
  displayName: text().notNull(),
  photoUrl: text(),
  createdAt: createdAt(),
  /** 入っていれば、運営する人が利用を止めている（auth/people.ts）。 */
  disabledAt: time(),
  /** 止めた理由。止められた本人に見せる。 */
  disabledReason: text(),
  /** 自動で止めたとき（guard/suspending.ts）に、元に戻る時刻。運営する人が止めたなら空で、自動では戻らない。 */
  disabledUntil: time(),
});

/** 利用規約とプライバシーポリシーに、いつ、どの版で同意したか（auth/terms.ts）。 */
export const agreements = pgTable(
  'agreements',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    version: date().notNull(),
    agreedAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.version] })],
);

export const projects = pgTable(
  'projects',
  {
    id: id(),
    /** 今のURLの名前。重ならないことは、前の名前と一緒に、project_slugsが守る。 */
    slug: text().notNull(),
    name: text().notNull(),
    aiEnabled: boolean().notNull().default(true),
    /** 所有者でない参加者も、外部のAIにつないでよいか。ほかの人が書いた文章も、外へ送られる。 */
    membersConnect: boolean().notNull().default(false),
    /** 書いたノートを自動で整えるなら、オンにした所有者。費用は、この人から引く。 */
    tidyBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** 作った人。所有者は、あとから替われる。退会していれば空。 */
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** 入っていれば削除済み。猶予が過ぎるとpurgeジョブが行ごと消す。 */
    deletedAt: time(),
  },
  (table) => [
    index('projects_deleted_at_idx').on(table.deletedAt).where(sql`${table.deletedAt} is not null`),
  ],
);

/**
 * プロジェクトのURLの名前。今の名前も、前の名前も入る。前の名前は、ほかのプロジェクトには渡さない。
 * 人に渡したURLや、ブックマークから、名前を変えたあとも同じプロジェクトに着くようにするため。
 */
export const projectSlugs = pgTable(
  'project_slugs',
  {
    slug: text().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 公開中のノートがある間に使っていた、前の名前か。参加していない人は、この名前からも今のURLへ移れる。 */
    isPublic: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    index('project_slugs_project_id_idx').on(table.projectId),
    check('project_slugs_format', sql`${table.slug} ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'`),
  ],
);

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: memberRole().notNull(),
    joinedAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index('project_members_user_id_idx').on(table.userId),
  ],
);

/**
 * 外部のアプリに見せるプロジェクト。つながりそのものは、Accountにある（@brainoid/accountのconnections）。
 * プロジェクトから抜けるか、外されると、一緒に消える。また参加しても、もう一度許可するまでは見えない。
 */
export const connectedProjects = pgTable(
  'connected_projects',
  {
    connectionId: uuid().notNull(),
    projectId: uuid().notNull(),
    /** 許可した人。 */
    userId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.projectId] }),
    index('connected_projects_member_idx').on(table.projectId, table.userId),
    foreignKey({
      name: 'connected_projects_member_fk',
      columns: [table.projectId, table.userId],
      foreignColumns: [projectMembers.projectId, projectMembers.userId],
    }).onDelete('cascade'),
  ],
);

export const projectInvites = pgTable(
  'project_invites',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** トークンそのものは残さない。データベースが漏れても招待は使えない。 */
    tokenHash: text().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: time().notNull(),
    revokedAt: time(),
    useCount: integer().notNull().default(0),
  },
  (table) => [
    uniqueIndex('project_invites_token_hash_idx').on(table.tokenHash),
    index('project_invites_project_id_idx').on(table.projectId),
  ],
);

/**
 * ユーザー名と、使っている人。サービス全体で重ならない。名前を変えても前の名前は残し、
 * ほかの人には渡さない。書き終えた本文の `[[名前.icon]]` に、同じ人の顔が出続けるようにするため。
 */
export const usernames = pgTable(
  'usernames',
  {
    nameKey: text().primaryKey(),
    name: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    chosenAt: createdAt(),
  },
  (table) => [index('usernames_user_id_idx').on(table.userId, table.chosenAt)],
);

/**
 * 退会した人が使っていたユーザー名。共同のノートに残る `@名前` に、ほかの人がなりすませないようにする。
 * 本名かもしれないので、名前もだれのものだったかも残さず、ハッシュだけを残す。
 */
export const retiredUsernames = pgTable('retired_usernames', {
  nameHash: text().primaryKey(),
  retiredAt: createdAt(),
});

/**
 * 運営する人が、ノートの一般公開を止めた記録。あとで説明できるように、ノートが消えても残す。
 * 消えたノートの中身は残さないように、タイトルが入るURLは、stopped_urlsに分ける。
 */
export const publicationStops = pgTable('publication_stops', {
  id: id(),
  reason: text().notNull(),
  stoppedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  liftedAt: time(),
});

/** 運営する人が、いま止めている機能（guard/pauses.ts）。元に戻すと、行が消える。 */
export const pauses = pgTable('pauses', {
  what: text({ enum: PAUSABLE }).primaryKey(),
  pausedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});

export const notes = pgTable(
  'notes',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    titleKey: text().notNull(),
    kind: noteKind().notNull().default('note'),
    /** 一覧に出す、本文の書き出し。本文から作る写し。 */
    excerpt: text().notNull().default(''),
    /** 本文の最初の画像。カバー画像になるプロパティがないときに使う。本文から作る写し。 */
    image: text(),
    /** いまの本文の形式。新しいサーバーが移したあとは、古いサーバーからは書き込めない。 */
    format: documentFormat(),
    /** 最後に保存した更新の通し番号。更新はこの行を押さえて、1つずつ順に足す。 */
    lastSeq: sequence().notNull().default(0),
    /** この番号までを、excerpt、image、links、note_snapshotsに反映した。 */
    indexedSeq: sequence().notNull().default(0),
    /** 「仮」のノートか。エージェントが作ったノートは、人が編集するか、リンクするまでは「仮」になる。 */
    isProvisional: boolean().notNull().default(false),
    /** 作った人か、取り込んだ人。エージェントが作ったか、その人が退会していれば空。 */
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** エージェントが作ったのなら、そのときの agent_runs の番号。通常のノートになっても残す。 */
    createdRunId: uuid(),
    /** ほかの道具か、書き出したファイルから取り込んだ。createdAt は、もとの道具で作られた日時のことがある。 */
    isImported: boolean().notNull().default(false),
    /** 入っていれば、ログインしていない人も読める。 */
    publishedAt: time(),
    /** 入っていれば、運営する人が一般公開を止めている。 */
    publicationStopId: uuid().references(() => publicationStops.id),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    deletedAt: time(),
  },
  (table) => [
    uniqueIndex('notes_title_key_idx')
      .on(table.projectId, table.titleKey)
      .where(sql`${table.deletedAt} is null`),
    index('notes_recent_idx')
      .on(table.projectId, table.updatedAt.desc(), table.id.desc())
      .where(sql`${table.deletedAt} is null`),
    index('notes_provisional_idx')
      .on(table.projectId, table.updatedAt.desc())
      .where(sql`${table.isProvisional} and ${table.deletedAt} is null`),
    index('notes_published_idx')
      .on(table.projectId, table.publishedAt.desc(), table.id.desc())
      .where(sql`${table.publishedAt} is not null and ${table.deletedAt} is null`),
    index('notes_deleted_at_idx').on(table.deletedAt).where(sql`${table.deletedAt} is not null`),
    index('notes_unindexed_idx')
      .on(table.updatedAt)
      .where(sql`${table.lastSeq} > ${table.indexedSeq}`),
  ],
);

const noteId = () =>
  uuid()
    .notNull()
    .references(() => notes.id, { onDelete: 'cascade' });

/** 一般公開を止めたときの、ノートのURL。ノートが完全に消えると、一緒に消える。 */
export const stoppedUrls = pgTable(
  'stopped_urls',
  {
    stopId: uuid()
      .primaryKey()
      .references(() => publicationStops.id, { onDelete: 'cascade' }),
    noteId: noteId(),
    slug: text().notNull(),
    title: text().notNull(),
  },
  (table) => [index('stopped_urls_note_id_idx').on(table.noteId)],
);

/** 改名する前のタイトル。古い名前のリンクやURLから、今のノートに着くため。 */
export const noteAliases = pgTable(
  'note_aliases',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    aliasKey: text().notNull(),
    noteId: noteId(),
    /** 一般公開している間に使っていた名前か。参加していない人は、この名前からも今のURLへ移れる。 */
    isPublic: boolean().notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.aliasKey] }),
    index('note_aliases_note_id_idx').on(table.noteId),
  ],
);

/** 本文の更新の記録。足すだけで、書き換えない。これが本文の唯一の正。 */
export const noteUpdates = pgTable(
  'note_updates',
  {
    noteId: noteId(),
    seq: sequence().notNull(),
    update: bytes().notNull(),
    format: documentFormat(),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** AIが書いた分なら、そのときの agent_runs の番号。 */
    runId: uuid(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.seq] }),
    index('note_updates_created_at_idx').on(table.createdAt),
  ],
);

/**
 * 1人が1日に書いた量（limits/writing.ts）。上限に使うのはその日の分だけ。
 * 運営する人が、多く書いている人を見分けられるように、30日残す。退会した人の分は、1日1回の片付けで消す。
 * その日の分だけは、登録し直したときに数えるので、だれのものかわからない番号に替えて、次の日まで残す。
 * 利用者の表とはつながない。書き込むたびに利用者の行を押さえると、退会と待ち合って止まることがある。
 */
export const dailyWriting = pgTable(
  'daily_writing',
  {
    userId: uuid().notNull(),
    /** 日本時間の日付。 */
    day: date().notNull(),
    bytes: bigint({ mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.day] })],
);

/** 上限に届いた人を断った時間（limits/refusals.ts）。1分の間に何度断っても、1と数える。30日残す。 */
export const dailyRefusals = pgTable(
  'daily_refusals',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 日本時間の日付。 */
    day: date().notNull(),
    minutes: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.day] })],
);

/** ある番号までの更新をまとめた本文。早く開くためと、履歴のため。 */
export const noteSnapshots = pgTable(
  'note_snapshots',
  {
    id: id(),
    noteId: noteId(),
    seq: sequence().notNull(),
    /** いまの本文を早く開くためだけに使う。前の版は、下の2つから読む。形式が変わっても読めるように。 */
    state: bytes().notNull(),
    facts: json().$type<NoteFacts>().notNull(),
    markdown: text().notNull(),
    userIds: uuid().array().notNull(),
    /** AIが書いた分を含む。 */
    withAi: boolean().notNull().default(false),
    /** この版に入る最初の編集の時刻。10分以内の編集は、同じ版にまとめる。 */
    startedAt: createdAt(),
    savedAt: createdAt(),
  },
  (table) => [uniqueIndex('note_snapshots_note_id_seq_idx').on(table.noteId, table.seq)],
);

/** 型、プロパティ、本文から読み取ったリンク。行き先は名前で持つので、まだないノートも指せる。 */
export const links = pgTable(
  'links',
  {
    sourceId: noteId(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    targetKey: text().notNull(),
    /** プロパティの名前。型なら「型」、本文の中のリンクなら空。 */
    relationKey: text().notNull().default(''),
    /** 書かれているままの表記。ノートがまだなくても、見出しに使える。 */
    targetTitle: text().notNull().default(''),
    relationName: text().notNull().default(''),
    /** 欄から本文の終わりまでに、出てくる順。 */
    position: integer().notNull().default(0),
    /**
     * クラスのノートの、著者の欄にある「[[人物]]」。著者には人物が入るという決まりであって、
     * このノートの著者が人物なのではない。一覧では、ただのリンクとして数える。
     */
    isDefinition: boolean().notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.sourceId, table.targetKey, table.relationKey] }),
    index('links_target_idx').on(table.projectId, table.targetKey),
    index('links_relation_idx')
      .on(table.projectId, table.relationKey, table.targetKey)
      .where(sql`${table.relationKey} <> ''`),
  ],
);

/** 欄と本文にある、入れた画像の写し。番号はdrive/coreのもので、外部キーは付けない。 */
export const noteFiles = pgTable(
  'note_files',
  {
    noteId: noteId(),
    fileId: uuid().notNull(),
    /** 画像として見せているか。リンクだけなら、ノートを一般公開しても見せない。 */
    isShown: boolean().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.fileId] }),
    index('note_files_file_idx').on(table.fileId),
  ],
);

/** 終わっていないチェックリストの行の写し。「やること」と、日付のノートに集めて見せる。 */
export const noteTasks = pgTable(
  'note_tasks',
  {
    noteId: noteId(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 本文の中での、行の順。 */
    position: integer().notNull(),
    /** 行を指す印（notes/tasks.ts）。 */
    mark: text().notNull(),
    text: text().notNull(),
    day: date(),
    /** 行に書いてある `@名前` の、比べるための形。 */
    mentions: text().array().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.position] }),
    index('note_tasks_project_idx').on(table.projectId, table.day),
  ],
);

/**
 * プロパティの欄の写し。リンクでない値も入る。型は入れない。
 * クラスのノートの分は、プロパティの定義になる。
 */
export const noteProperties = pgTable(
  'note_properties',
  {
    noteId: noteId(),
    nameKey: text().notNull(),
    name: text().notNull(),
    values: text().array().notNull(),
    position: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.noteId, table.nameKey] })],
);

/**
 * 検索のための写し。日本語は単語で区切れないので、2文字ずつに分けて探す。
 * 拡張機能を使わないので、手元のPostgreSQLでもCloud SQLでも同じに動く。
 */
/** ノートを自動で整える予定と、前に整えたときのこと。 */
export const noteTidying = pgTable(
  'note_tidying',
  {
    noteId: noteId().primaryKey(),
    /** 人が書いて、手が止まるのを待っている。この時刻を過ぎたら、整える。 */
    dueAt: time(),
    /** 最後にAIに読ませた日時と、そのときの文章の印。同じ文章は、もう一度読ませない。 */
    tidiedAt: time(),
    textHash: text(),
    /** 人が元に戻した。もう自動では整えない。 */
    isStopped: boolean().notNull().default(false),
  },
  (table) => [index('note_tidying_due_idx').on(table.dueAt).where(sql`${table.dueAt} is not null`)],
);

/** AIが値を入れた欄と、人が決めた欄。型も、「型」という名前の欄として持つ。 */
export const tidiedFields = pgTable(
  'tidied_fields',
  {
    noteId: noteId(),
    nameKey: text().notNull(),
    name: text().notNull(),
    /** AIが入れたままの値と、よりどころにした文。人が直すか、確かめると、ここから外れる。 */
    values: jsonb().$type<TidiedField['values']>().notNull().default([]),
    /** 人が直したか、消したか、確かめた。空のままでも、AIはもう触らない。 */
    isDecided: boolean().notNull().default(false),
    /** AIが作った欄。入れた値がなくなれば、欄ごと消す。 */
    isAdded: boolean().notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.noteId, table.nameKey] })],
);

/** 人が消したクラスの名前。AIは、同じ名前のクラスを二度と作らない。 */
export const droppedClasses = pgTable(
  'dropped_classes',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    titleKey: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.titleKey] })],
);

export const noteSearch = pgTable(
  'note_search',
  {
    noteId: noteId().primaryKey(),
    /** この番号までの本文を反映した。 */
    seq: sequence().notNull(),
    /** 見せるための、記号を外した本文。 */
    body: text().notNull(),
    /** 探すための、タイトルと本文。全角と半角、大文字と小文字の違いをなくしてある。 */
    folded: text().notNull(),
    /** foldedに出てくる1文字と2文字。プロジェクトごとに違う数にして、混ざらないようにする。 */
    grams: integer().array().notNull(),
    /** この番号までの本文から、やることを集めた。表を足す前からあるノートは-1で、一度だけ集め直す。 */
    tasksSeq: sequence().notNull().default(-1),
  },
  (table) => [index('note_search_grams_idx').using('gin', table.grams)],
);

/**
 * AIが1回働いた記録。本文は書き写さず、何を読み、いくらかかったかだけを残す。
 * 費用をだれの残高から引いたかは、Account（account/core）が、同じ番号で記録する。プロジェクトを消すと、この行は消える。
 */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 働いたノート。チャットの答えなら空。 */
    noteId: uuid().references(() => notes.id, { onDelete: 'cascade' }),
    /** 働いたエージェントのノート。AIが返事をした記録なら空。 */
    agentId: uuid().references(() => notes.id, { onDelete: 'set null' }),
    /** 頼んだ人。 */
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** 費用を引かれる人。自動で働いたエージェントなら承認した人、自動で整えたならオンにした人、ほかは頼んだ人。 */
    payerId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** エージェントとして働いたなら、承認した人。この人が所有者でなくなれば、途中でも止める。 */
    approvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** 頼んだ行にある、メンションの印。頼まれずに、予定の時刻に働いたのなら空。 */
    question: text().notNull(),
    /**
     * 本文の行への返事でない仕事なら入る。選んだ文章を直すか（rewriting.ts）、チャットに答えるか（chatting.ts）、
     * 録音から議事録を作るか（minutes.ts）、人が書いたノートを自動で整えるか（tidy-work.ts）。直すのとチャットは、頼んだ人にだけ見せる。
     * questionは、直すときは1回ごとに違う印、チャットでは会話のID、議事録では録音のIDになる。自動で整えるときは、頼まれていないので空になる。
     */
    purpose: text({ enum: ['rewrite', 'chat', 'minutes', 'tidy'] }),
    /** 働かずに、指示だけを確かめた記録なら入る（checking.ts）。questionは、何を確かめたかの印になる。 */
    checked: jsonb().$type<AgentPermission & { impossible: ImpossiblePart[] | null }>(),
    status: runStatus().notNull().default('waiting'),
    problem: runProblem(),
    /** 読んだノート。いま開いているノートは入れない。 */
    reads: uuid().array().notNull().default([]),
    /** エージェントが作ったノート。通常のノートになったあとも残す。 */
    writes: uuid().array().notNull().default([]),
    /** エージェントが空だった欄に入れたか、自動で整えて入れた値。書いた先は、いつもnoteIdのノート。 */
    fills: jsonb().$type<NoteProperty[]>().notNull().default([]),
    /** ノートの変化で働いたなら、何が変わったか。追加されて働いたのなら空。 */
    change: jsonb().$type<NoteChange>(),
    /** 何をしたかの、エージェントによる一言。 */
    summary: text().notNull().default(''),
    /** まとめて取り消した日時。 */
    undoneAt: time(),
    model: text(),
    inputTokens: integer().notNull().default(0),
    outputTokens: integer().notNull().default(0),
    searches: integer().notNull().default(0),
    /** 100万分の1ドル単位の費用。働いている間は、1回の上限を先に取っておく。 */
    cost: bigint({ mode: 'number' }).notNull(),
    stopRequested: boolean().notNull().default(false),
    attempts: integer().notNull().default(0),
    createdAt: createdAt(),
    /** この時刻までは、受け持ったサーバーが生きているとみなす。 */
    leaseUntil: createdAt(),
    finishedAt: time(),
  },
  (table) => [
    index('agent_runs_note_idx').on(table.noteId, table.createdAt),
    index('agent_runs_agent_idx').on(table.agentId, table.createdAt),
    index('agent_runs_project_idx').on(table.projectId, table.createdAt),
    index('agent_runs_payer_idx').on(table.payerId, table.createdAt),
    index('agent_runs_created_at_idx').on(table.createdAt),
    // 同じ質問に、同時に2つの返事は書かない。
    uniqueIndex('agent_runs_active_idx')
      .on(table.noteId, table.question)
      .where(sql`${table.status} in ('waiting', 'writing')`),
  ],
);

/**
 * 選んだ文章の変更案。頼んだ人にだけ見せる。
 * その人が、本文に入れるか、やめるかを決めたら消す。残ったものも、1日で消す。
 */
export const rewrites = pgTable('rewrites', {
  runId: uuid()
    .primaryKey()
    .references(() => agentRuns.id, { onDelete: 'cascade' }),
  request: jsonb().$type<RewriteRequest>().notNull(),
  result: text().notNull().default(''),
});

/**
 * 会議の録音と、その文字起こし。消すまで残す。
 * 文字起こしは本文に入れない。雑談まで検索に出たり、ノートと一緒に一般公開されたりしないようにする。
 */
export const recordings = pgTable(
  'recordings',
  {
    id: id(),
    noteId: noteId(),
    /** 録音のファイルの、Driveでの番号。録音だけを消したあとは空。 */
    fileId: uuid().unique(),
    /** 議事録を作る、いちばん新しい仕事。ファイルを送り終えるまでは空。 */
    runId: uuid().references(() => agentRuns.id, { onDelete: 'set null' }),
    /** 録音を入れた人。 */
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    name: text().notNull(),
    seconds: integer().notNull(),
    startedAt: time().notNull(),
    transcript: jsonb().$type<Transcript>(),
    /** AIにわからなかったことのうち、まだ答えをもらっていないもの。 */
    questions: jsonb().$type<MinutesQuestion[]>().notNull().default([]),
    problem: text({ enum: AUDIO_PROBLEMS }),
    createdAt: createdAt(),
  },
  (table) => [index('recordings_note_idx').on(table.noteId, table.createdAt)],
);

/** プロジェクトのノート全体について、AIと話した会話。話した本人にだけ見せる。 */
export const chats = pgTable(
  'chats',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    updatedAt: createdAt(),
  },
  (table) => [index('chats_owner_idx').on(table.projectId, table.userId, table.updatedAt)],
);

/** 会話の中の、1つの質問と答え。どこまで進んだかと、読んだノートは、仕事の記録のほうにある。 */
export const chatTurns = pgTable(
  'chat_turns',
  {
    runId: uuid()
      .primaryKey()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    chatId: uuid()
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    question: text().notNull(),
    answer: text().notNull().default(''),
  },
  (table) => [index('chat_turns_chat_idx').on(table.chatId)],
);

/**
 * 承認されたエージェント。指示は本文に、権限はここに置く。
 * 本文を編集できる人が、AIに許すことまで変えられないようにするため。
 */
export const agents = pgTable(
  'agents',
  {
    noteId: noteId().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 承認した所有者。所有者でなくなったら、エージェントも止まる。 */
    approvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    approvedAt: createdAt(),
    /** 承認した指示の全文。いまの本文と1文字でも違えば、動かさない。 */
    approvedText: text().notNull(),
    webSearch: boolean().notNull(),
    /** きっかけになったノートと、頼まれたノートの、空のプロパティに値を入れてよいか。 */
    fillsProperties: boolean().notNull().default(false),
    /** ノートが追加されたら働くなら、その型の名前。`noteKey` で比べる。 */
    addedTypeKey: text(),
    /** ノートの変化を待つなら、その型の名前。何が変わるのを待つかは、承認した文章から読む。 */
    watchedTypeKey: text(),
    timeZone: text().notNull(),
    isStopped: boolean().notNull().default(false),
    /** 次に働く時刻。予定がないか、止めていれば空。 */
    nextRunAt: time(),
  },
  (table) => [
    index('agents_next_run_at_idx').on(table.nextRunAt).where(sql`${table.nextRunAt} is not null`),
    index('agents_added_type_idx')
      .on(table.projectId, table.addedTypeKey)
      .where(sql`${table.addedTypeKey} is not null`),
    index('agents_watched_type_idx')
      .on(table.projectId, table.watchedTypeKey)
      .where(sql`${table.watchedTypeKey} is not null`),
  ],
);

/**
 * 型が付いたか、値や本文が変わって、エージェントの番を待っているノート。
 * 始めたあとも残す。型が付いたときは、同じノートで2度は働かせない。変わったときは、変わるたびに並べ直す。
 */
export const agentArrivals = pgTable(
  'agent_arrivals',
  {
    agentId: uuid()
      .notNull()
      .references(() => agents.noteId, { onDelete: 'cascade' }),
    noteId: noteId(),
    /** 待っている欄の、変わる前の値。続けて何度変えても、最初の値を残す。 */
    before: text().array(),
    createdAt: createdAt(),
    startedAt: time(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.noteId] }),
    index('agent_arrivals_note_id_idx').on(table.noteId),
    index('agent_arrivals_waiting_idx').on(table.createdAt).where(sql`${table.startedAt} is null`),
  ],
);

/** エージェントが見つけた、つながりの提案。人が足すまで、本文にも一覧にも出ない。 */
export const linkSuggestions = pgTable(
  'link_suggestions',
  {
    id: id(),
    noteId: noteId(),
    runId: uuid()
      .notNull()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    relationKey: text().notNull(),
    relationName: text().notNull(),
    targetKey: text().notNull(),
    targetTitle: text().notNull(),
    status: suggestionStatus().notNull().default('open'),
    decidedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (table) => [
    // 断られた提案を、次の回にもう一度出さない。
    uniqueIndex('link_suggestions_once_idx').on(table.noteId, table.relationKey, table.targetKey),
    index('link_suggestions_run_idx').on(table.runId),
  ],
);
