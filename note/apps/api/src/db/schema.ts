import {
  type AgentPermission,
  type ImpossiblePart,
  PAGE_KINDS,
  type PageChange,
  type PageProperty,
  REPLY_PROBLEMS,
  REPLY_STATUSES,
  type RewriteRequest,
  ROLES,
} from '@brainoid/contract';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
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

const id = () =>
  uuid()
    .primaryKey()
    .$defaultFn(() => uuidv7());
const time = () => timestamp({ withTimezone: true, mode: 'date' });
const createdAt = () => time().notNull().defaultNow();

export const memberRole = pgEnum('member_role', ROLES);
export const pageKind = pgEnum('page_kind', PAGE_KINDS);
export const runStatus = pgEnum('run_status', REPLY_STATUSES);
export const runProblem = pgEnum('run_problem', REPLY_PROBLEMS);
export const suggestionStatus = pgEnum('suggestion_status', ['open', 'accepted', 'declined']);

export const users = pgTable('users', {
  id: id(),
  /** Identity Platformが発行する、変わらない利用者番号。 */
  authUid: text().notNull().unique('users_auth_uid_unique'),
  email: text().notNull(),
  displayName: text().notNull(),
  photoUrl: text(),
  createdAt: createdAt(),
  /** 入っていれば、運営する人が利用を止めている（auth/people.ts）。 */
  disabledAt: time(),
  /** 止めた理由。止められた本人に見せる。 */
  disabledReason: text(),
});

export const projects = pgTable(
  'projects',
  {
    id: id(),
    slug: text().notNull().unique('projects_slug_unique'),
    name: text().notNull(),
    aiEnabled: boolean().notNull().default(true),
    createdAt: createdAt(),
    /** 入っていれば削除済み。猶予が過ぎるとpurgeジョブが行ごと消す。 */
    deletedAt: time(),
  },
  (table) => [
    index('projects_deleted_at_idx').on(table.deletedAt).where(sql`${table.deletedAt} is not null`),
    check('projects_slug_format', sql`${table.slug} ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'`),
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

/** AIプランを無料で使えるクーポン。運営する人が作り、リンクで渡す。招待を受けていない人の、登録の入口にもなる。 */
export const coupons = pgTable(
  'coupons',
  {
    id: id(),
    /** 招待と同じく、トークンそのものは残さない。 */
    tokenHash: text().notNull(),
    note: text().notNull(),
    /** 使い始めてから、無料で使える月数。空なら期限なし。 */
    months: integer(),
    people: integer().notNull(),
    /** 使った人が退会しても、減らさない。 */
    useCount: integer().notNull().default(0),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    expiresAt: time().notNull(),
    revokedAt: time(),
  },
  (table) => [uniqueIndex('coupons_token_hash_idx').on(table.tokenHash)],
);

/** AIプランを使える期間。続きをもらうと、前の終わりから数えた行が増える。1つも残っていなければ無料プラン。 */
export const planGrants = pgTable(
  'plan_grants',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    couponId: uuid().references(() => coupons.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** 空なら期限なし。 */
    endsAt: time(),
  },
  (table) => [
    index('plan_grants_user_id_idx').on(table.userId),
    // 同じクーポンは、1人1回だけ。
    uniqueIndex('plan_grants_once_idx').on(table.couponId, table.userId),
  ],
);

/**
 * ユーザー名と、使っている人。サービス全体で重ならない。名前を変えても前の名前は残し、
 * ほかの人には渡さない。書き終えた本文の `[[名前.icon]]` に、同じ人の顔が出続けるようにするため。
 * 退会した人の名前も、使っている人を空にして残す。ほかの人が、その人になりすませないようにするため。
 */
export const usernames = pgTable(
  'usernames',
  {
    nameKey: text().primaryKey(),
    name: text().notNull(),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    chosenAt: createdAt(),
  },
  (table) => [index('usernames_user_id_idx').on(table.userId, table.chosenAt)],
);

/**
 * 運営する人が、ページの一般公開を止めた記録。あとで説明できるように、ページが消えても残す。
 * 消えたページの中身は残さないように、タイトルもプロジェクトも書かない。
 */
export const publicationStops = pgTable('publication_stops', {
  id: id(),
  publicId: text().notNull(),
  reason: text().notNull(),
  stoppedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  liftedAt: time(),
});

export const pages = pgTable(
  'pages',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    titleKey: text().notNull(),
    kind: pageKind().notNull().default('page'),
    /**
     * 型やプロパティを、本文に「著者:: …」と書いていたころのページ。欄に移したらfalseになる。
     * 入れ替えの間に、前の版のサーバーが作ったページも移せるように、何も言わなければtrueにする。
     */
    hasOldFacts: boolean().notNull().default(true),
    /** 一覧に出す、本文の書き出し。本文から作る写し。 */
    excerpt: text().notNull().default(''),
    /** 本文の最初の画像。カバー画像になるプロパティがないときに使う。本文から作る写し。 */
    image: text(),
    /** 最後に保存した更新の通し番号。更新はこの行を押さえて、1つずつ順に足す。 */
    lastSeq: sequence().notNull().default(0),
    /** この番号までを、excerpt、image、links、page_snapshotsに反映した。 */
    indexedSeq: sequence().notNull().default(0),
    /**
     * 入っていれば「仮」のページ。作ったときの agent_runs の番号。
     * 人が編集するか、ほかのページからリンクすると、空になって通常のページになる。
     */
    provisionalRunId: uuid(),
    /** 一般公開のURLに入る番号。やめても残すので、もう一度公開すると、同じURLで読める。 */
    publicId: text().unique('pages_public_id_unique'),
    /** 入っていれば、ログインしていない人も読める。 */
    publishedAt: time(),
    /** 入っていれば、運営する人が一般公開を止めている。 */
    publicationStopId: uuid().references(() => publicationStops.id),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    deletedAt: time(),
  },
  (table) => [
    uniqueIndex('pages_title_key_idx')
      .on(table.projectId, table.titleKey)
      .where(sql`${table.deletedAt} is null`),
    index('pages_recent_idx')
      .on(table.projectId, table.updatedAt.desc(), table.id.desc())
      .where(sql`${table.deletedAt} is null`),
    index('pages_provisional_idx')
      .on(table.projectId, table.updatedAt.desc())
      .where(sql`${table.provisionalRunId} is not null and ${table.deletedAt} is null`),
    index('pages_deleted_at_idx').on(table.deletedAt).where(sql`${table.deletedAt} is not null`),
    index('pages_unindexed_idx')
      .on(table.updatedAt)
      .where(sql`${table.lastSeq} > ${table.indexedSeq}`),
  ],
);

const pageId = () =>
  uuid()
    .notNull()
    .references(() => pages.id, { onDelete: 'cascade' });

/** 改名する前のタイトル。古い名前のリンクやURLから、今のページに着くため。 */
export const pageAliases = pgTable(
  'page_aliases',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    aliasKey: text().notNull(),
    pageId: pageId(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.aliasKey] }),
    index('page_aliases_page_id_idx').on(table.pageId),
  ],
);

/** 本文の更新の記録。足すだけで、書き換えない。これが本文の唯一の正。 */
export const pageUpdates = pgTable(
  'page_updates',
  {
    pageId: pageId(),
    seq: sequence().notNull(),
    update: bytes().notNull(),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** AIが書いた分なら、そのときの agent_runs の番号。 */
    runId: uuid(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.pageId, table.seq] }),
    index('page_updates_created_at_idx').on(table.createdAt),
  ],
);

/**
 * 1人が1日に書いた量（limits/writing.ts）。上限に使うのはその日の分だけ。
 * 運営する人が、多く書いている人を見分けられるように、30日残す。退会した人の分は、1日1回の片付けで消す。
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
export const pageSnapshots = pgTable(
  'page_snapshots',
  {
    id: id(),
    pageId: pageId(),
    seq: sequence().notNull(),
    state: bytes().notNull(),
    markdown: text().notNull(),
    userIds: uuid().array().notNull(),
    /** AIが書いた分を含む。 */
    withAi: boolean().notNull().default(false),
    /** この版に入る最初の編集の時刻。10分以内の編集は、同じ版にまとめる。 */
    startedAt: createdAt(),
    savedAt: createdAt(),
  },
  (table) => [uniqueIndex('page_snapshots_page_id_seq_idx').on(table.pageId, table.seq)],
);

/** 型、プロパティ、本文から読み取ったリンク。行き先は名前で持つので、まだないページも指せる。 */
export const links = pgTable(
  'links',
  {
    sourceId: pageId(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    targetKey: text().notNull(),
    /** プロパティの名前。型なら「型」、本文の中のリンクなら空。 */
    relationKey: text().notNull().default(''),
    /** 書かれているままの表記。ページがまだなくても、見出しに使える。 */
    targetTitle: text().notNull().default(''),
    relationName: text().notNull().default(''),
    /** 欄から本文の終わりまでに、出てくる順。 */
    position: integer().notNull().default(0),
    /**
     * クラスのページの、著者の欄にある「[[人物]]」。著者には人物が入るという決まりであって、
     * このページの著者が人物なのではない。一覧では、ただのリンクとして数える。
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

/**
 * プロパティの欄の写し。リンクでない値も入る。型は入れない。
 * クラスのページの分は、プロパティの定義になる。
 */
export const pageProperties = pgTable(
  'page_properties',
  {
    pageId: pageId(),
    nameKey: text().notNull(),
    name: text().notNull(),
    values: text().array().notNull(),
    position: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.pageId, table.nameKey] })],
);

/**
 * 検索のための写し。日本語は単語で区切れないので、2文字ずつに分けて探す。
 * 拡張機能を使わないので、手元のPostgreSQLでもCloud SQLでも同じに動く。
 */
export const pageSearch = pgTable(
  'page_search',
  {
    pageId: pageId().primaryKey(),
    /** この番号までの本文を反映した。 */
    seq: sequence().notNull(),
    /** 見せるための、記号を外した本文。 */
    body: text().notNull(),
    /** 探すための、タイトルと本文。全角と半角、大文字と小文字の違いをなくしてある。 */
    folded: text().notNull(),
    /** foldedに出てくる1文字と2文字。プロジェクトごとに違う数にして、混ざらないようにする。 */
    grams: integer().array().notNull(),
  },
  (table) => [index('page_search_grams_idx').using('gin', table.grams)],
);

/**
 * AIが1回働いた記録。本文は書き写さず、何を読み、いくらかかったかだけを残す。
 * 費用の上限も、この表の合計で決まる。
 */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 働いたページ。チャットの答えなら空。 */
    pageId: uuid().references(() => pages.id, { onDelete: 'cascade' }),
    /** 働いたエージェントのページ。AIが返事をした記録なら空。 */
    agentId: uuid().references(() => pages.id, { onDelete: 'set null' }),
    /** 頼んだ人。 */
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** 費用を引かれる人。エージェントの仕事なら承認した人、ほかは頼んだ人。 */
    payerId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** 頼んだ行にある、メンションの印。頼まれずに、予定の時刻に働いたのなら空。 */
    question: text().notNull(),
    /**
     * 頼んだ人にだけ見せる仕事なら入る。選んだ文章を直すか（rewriting.ts）、チャットに答えるか（chatting.ts）。
     * questionは、直すときは1回ごとに違う印、チャットでは会話のIDになる。
     */
    purpose: text({ enum: ['rewrite', 'chat'] }),
    /** 働かずに、指示だけを確かめた記録なら入る（checking.ts）。questionは、何を確かめたかの印になる。 */
    checked: jsonb().$type<AgentPermission & { impossible: ImpossiblePart[] | null }>(),
    status: runStatus().notNull().default('waiting'),
    problem: runProblem(),
    /** 読んだページ。いま開いているページは入れない。 */
    reads: uuid().array().notNull().default([]),
    /** エージェントが作ったページ。通常のページになったあとも残す。 */
    writes: uuid().array().notNull().default([]),
    /** エージェントが、空だった欄に入れた値。書いた先は、いつもpageIdのページ。 */
    fills: jsonb().$type<PageProperty[]>().notNull().default([]),
    /** ページの変化で働いたなら、何が変わったか。追加されて働いたのなら空。 */
    change: jsonb().$type<PageChange>(),
    /** 何をしたかの、エージェントによる一言。 */
    note: text().notNull().default(''),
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
    index('agent_runs_page_idx').on(table.pageId, table.createdAt),
    index('agent_runs_agent_idx').on(table.agentId, table.createdAt),
    index('agent_runs_project_idx').on(table.projectId, table.createdAt),
    index('agent_runs_payer_idx').on(table.payerId, table.createdAt),
    index('agent_runs_created_at_idx').on(table.createdAt),
    // 同じ質問に、同時に2つの返事は書かない。
    uniqueIndex('agent_runs_active_idx')
      .on(table.pageId, table.question)
      .where(sql`${table.status} in ('waiting', 'writing')`),
  ],
);

/**
 * 退会した人が、その月に使ったAIの費用。退会して登録し直しても、使える量が元に戻らないようにする。
 * だれのものかは、登録し直したときにだけわかる。次の月になったら消す。
 */
export const withdrawnCosts = pgTable(
  'withdrawn_costs',
  {
    id: id(),
    /** ログインの番号（authUid）から作った、元に戻せない文字。 */
    payerHash: text().notNull(),
    cost: bigint({ mode: 'number' }).notNull(),
    /** もとの記録が、プロジェクトと一緒に消えたか。残っていれば、全体の合計には、そちらを数える。 */
    isErased: boolean().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('withdrawn_costs_payer_idx').on(table.payerHash)],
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

/** プロジェクトのページ全体について、AIと話した会話。話した本人にだけ見せる。 */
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

/** 会話の中の、1つの質問と答え。どこまで進んだかと、読んだページは、仕事の記録のほうにある。 */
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
    pageId: pageId().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 承認した所有者。所有者でなくなったら、エージェントも止まる。 */
    approvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    approvedAt: createdAt(),
    /** 承認した指示の全文。いまの本文と1文字でも違えば、動かさない。 */
    approvedText: text().notNull(),
    webSearch: boolean().notNull(),
    /** きっかけになったページと、頼まれたページの、空のプロパティに値を入れてよいか。 */
    fillsProperties: boolean().notNull().default(false),
    /** ページが追加されたら働くなら、その型の名前。`pageKey` で比べる。 */
    addedTypeKey: text(),
    /** ページの変化を待つなら、その型の名前。何が変わるのを待つかは、承認した文章から読む。 */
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
 * 型が付いたか、値や本文が変わって、エージェントの番を待っているページ。
 * 始めたあとも残す。型が付いたときは、同じページで2度は働かせない。変わったときは、変わるたびに並べ直す。
 */
export const agentArrivals = pgTable(
  'agent_arrivals',
  {
    agentId: uuid()
      .notNull()
      .references(() => agents.pageId, { onDelete: 'cascade' }),
    pageId: pageId(),
    /** 待っている欄の、変わる前の値。続けて何度変えても、最初の値を残す。 */
    before: text().array(),
    createdAt: createdAt(),
    startedAt: time(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.pageId] }),
    index('agent_arrivals_page_id_idx').on(table.pageId),
    index('agent_arrivals_waiting_idx').on(table.createdAt).where(sql`${table.startedAt} is null`),
  ],
);

/** エージェントが見つけた、つながりの提案。人が足すまで、本文にも一覧にも出ない。 */
export const linkSuggestions = pgTable(
  'link_suggestions',
  {
    id: id(),
    pageId: pageId(),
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
    uniqueIndex('link_suggestions_once_idx').on(table.pageId, table.relationKey, table.targetKey),
    index('link_suggestions_run_idx').on(table.runId),
  ],
);
