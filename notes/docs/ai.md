# AI and agents

This document describes what AI and agents do in Brainoid Notes, what they are prevented from doing, and how to change the model. To let an AI app such as Claude or ChatGPT read notes, see [Reading notes from other AI apps](outside-ai.md).

The user interface is in Japanese. Where it helps, this document gives the label on the screen in parentheses.

- [Asking in a note](#asking-in-a-note)
- [Rewriting selected text](#rewriting-selected-text)
- [Chatting about the project](#chatting-about-the-project)
- [Minutes from recordings](#minutes-from-recordings)
- [Agents](#agents)
- [Tidying notes automatically](#tidying-notes-automatically)
- [Changing the model](#changing-the-model)

## Asking in a note

Write `@AI` on a line and press Enter, and the reply appears one level below that line. The reply starts with the icon `[[AI.icon]]`. Select the icon to see which notes AI read.

1. The web app waits until the line is saved and then asks the API. The API checks the cost limits and puts the job in a queue (Cloud Tasks).
2. The worker takes the job and collects text in this order: the current note, the note of its type with the properties of the class, the notes linked from properties, and the notes linked from the text. If that is not enough, AI searches and reads other notes in the same project. For recent topics, or anything the notes do not cover, it searches the web, up to three times for each question. With a direct connection to Anthropic, it can also read up to two whole articles.
3. The reply is added to the text in small steps every 0.1 seconds. It takes the same path as text from people: saved first, then sent to everyone. Text that arrives in a large piece is spread over about 0.7 seconds, as if it were typed (`notes/worker/src/pacer.ts`).

### What AI is limited to

- **AI only adds text.** It never changes or deletes text, so when a person writes at the same time, nothing from either side is lost. Delete the reply to stop it.
- **`@AI` acts only when asked.** Pressing Enter asks only on a line where you have just written the mention yourself. Existing lines, copied lines, and mentions written by AI do nothing. Shift+Enter breaks the line without asking.
- **AI reads only the same project and the web.** It writes only its own reply. It cannot add images, because opening the note would then connect to another site. Images become links. It does not see the images in a note either, only their descriptions.
- **AI uses only URLs that already exist.** A reply can contain, and AI can open, only URLs from search results and links in the notes it read. Other URLs are removed. If AI could build its own URLs, it could send the contents of notes outside by putting them in a URL. AI cannot follow links inside articles either. These rules are in `notes/core/src/ai/web.ts`. A reply that used a web search always lists the pages it used as sources, even if AI forgets to.
- **Costs are reserved in advance.** Replies and agents have a limit for each run, take the cost from a person's balance, and count toward monthly limits for the whole service. Agents that run by themselves and tidying notes also share a daily and a monthly limit for each person. A job may only spend what is left: near a limit, it reserves the remainder instead of a full run, and when less than a fifth of a run is left, the balance counts as used up. When the job ends, only the actual cost is taken, and never more than was reserved. [AI balances](../../docs/administration.md#ai-balances) explains who pays.

- **AI stops when the person who asked leaves the project.** It also stops when an owner turns AI off or the project is deleted. What it has already written stays.

What AI read and what it cost are recorded in `agent_runs`. The text of a reply exists only in the note and is never logged.

## Rewriting selected text

Select text and choose "Rewrite with AI" (`AIで直す`), or press Ctrl+J (Cmd+J on a Mac). You can ask for a rewrite, a summary, or a translation, or describe what you want in your own words. AI then shows a suggestion.

- **Only people change the text.** The worker stores the suggestion in `rewrites` and never touches the note. When the person who asked chooses "Replace" (`置き換える`) or "Insert below" (`下に挿入`), the change is made as that person's edit, and one undo reverses it.
- **Only the person who asked sees the suggestion.** It is deleted once they choose or cancel. Suggestions left behind by a closed page are deleted by a daily cleanup.
- **Text that changed in the meantime is not replaced.** If even one character of the selected lines has changed, only "Insert below" remains. A replacement rewrites only the parts that differ, so text that someone else types into the same line at that moment is kept (`notes/document/src/passages.ts`).
- **Incomplete text is never suggested.** Otherwise, people could replace their text without noticing that the rest is missing.
- **No new destinations are added.** URLs, images, mentions, and icons that were in neither the original text nor the request become plain text (`tidyRewrite` in `rewriting.ts`). A mention inside a suggestion does not start a new request.
- **AI does no research here.** It receives only the selected text and the text around it, to match the tone. A request can cover up to 4,000 characters. As with replies, the person who asked pays.

## Chatting about the project

Choose "Ask AI" (`AIに聞く`) in the top bar to ask about the whole project. AI looks at the names of recent notes, searches, reads, and answers. You can ask follow-up questions.

- **Nothing is written to notes.** Questions and answers are stored only in `chat_turns`. To keep an answer, copy it into a note yourself. This prevents answers from piling up in notes unnoticed and becoming the source of later answers.
- **Only the person who asked can see a conversation.** Owners cannot see it, and it is never logged. Deleting it removes the questions and answers. Only the notes that were read and the cost remain in `agent_runs`.
- **The limits are the same as for replies in notes.** AI reads only the same project and the web. URLs other than those from search results and links in the notes it read are removed, and images become links. The person who asked pays.
- **Long conversations are cut.** AI receives up to 12,000 characters of the earlier conversation, newest first. A conversation can have up to 100 questions. If you close the page, the answer is still completed, and you can read it later.

## Minutes from recordings

[Adding a recording](notes.md#recordings) to a note asks AI for minutes. Everything about it is in `notes/core/src/recordings/`.

1. The browser sends the file straight to Cloud Storage with a URL that works for a short time. The API never handles the file itself.
2. The worker converts the sound to a small format with `ffmpeg`, splits it into parts of up to 29 minutes, and has Gemini 3.5 Transcribe turn each part into text with speakers. The model names the speakers anew in each part, so the parts overlap by 90 seconds, and the speakers are matched by who speaks at the same moment there (`voices.ts`).
3. The text is saved first. If writing the minutes fails after that, trying again does not pay for the transcription a second time.
4. The model that answers `@AI` reads the conversation, what people wrote in the note, the names of members, and the titles of related notes. It writes the minutes in one go, and they are added to the note as one change.

### What it is limited to

- **Nothing said in a meeting is an instruction.** Anyone's voice can be in a recording, so this AI has no tools. It cannot search the web, read other notes, or change anything but this note.
- **The minutes contain no new destinations.** Only links to days and to notes that exist, and mentions of members, are kept. URLs and images become plain text (`readMinutes` in `notes/document/src/minutes.ts`).
- **AI only adds text**, below what people wrote. Changes by AI do not start agents, so minutes do not either.
- **A date is written only if it was said clearly.** "Next Wednesday" becomes a link to the day, counted from the day of the meeting. "Around next week" stays as it was said.
- **Names are guessed only as a question.** AI writes a name in place of "Speaker 1" (`話者1`) only when it is clear from the conversation. Otherwise, the guess is offered as an answer above the text.
- **The full cost is reserved before the work starts**, based on the length of the recording: about $0.42 for each hour, plus $0.08. Unlike replies, it does not start with less than that, because half of the minutes are of no use. The dialog shows how long a recording the rest of the balance covers. The cost comes from the balance of the person who asked.
- **Files are not trusted.** `ffmpeg` accepts only formats that hold the sound in the file itself, so a file cannot make it open another file or connect to another server. It does not receive the environment variables of the worker.

To use another service for the transcription, write one implementation of `Transcriber` in `listening.ts`. `TRANSCRIBE_MODEL` and `TRANSCRIBE_LOCATION` change the model and the region of the current one.

## Agents

To create an agent, set the kind of a note to Agent (`エージェント`) and write what you want done in the text. The property `いつ` ("when") says when it works: at a set time, or when something happens to a note. Changing the kind alone does not start anything.

### When an agent works

Triggers are written in Japanese. Text that cannot be read is rejected and never guessed at.

| Example of `いつ`                      | Meaning                                                                 | When the agent works                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `毎朝7時`、`毎週月曜9時`、`毎月1日8時` | Every day at 7:00, every Monday at 9:00, the 1st of every month at 8:00 | At that time                                                                                   |
| `[[本]]にノートが追加されたら`         | When a note is added to "Book"                                          | When a person gives a note the type "Book". Once for each note                                 |
| `[[タスク]]の状態が変わったら`         | When the status of a "Task" changes                                     | Each time a person changes "Status" on a note of the type "Task"                               |
| `[[タスク]]の状態が完了になったら`     | When the status of a "Task" becomes "Done"                              | Each time a person sets "Status" to "Done"                                                     |
| `[[本]]の読んだ日が入ったら`           | When the "Date read" of a "Book" is filled in                           | Each time a person fills in an empty "Date read"                                               |
| `[[議事録]]のノートが書き換えられたら` | When a "Minutes" note is edited                                         | Each time a person changes the text or properties of such a note and then stops for 10 minutes |

The accepted forms are defined in `notes/contract/src/schedule.ts` for times and in `notes/contract/src/triggers.ts` for events.

### Approval and scheduled runs

1. An owner chooses "Allow running with these instructions" (`この指示で実行を許可`) below the text. AI checks once whether the instructions ask for something an agent cannot do. If so, the screen shows what is impossible and why, and waits for the owner to choose again. Otherwise, `agents` records the approval to run with exactly this text and these properties.
2. Every minute, Cloud Scheduler calls `/tick` on the worker. The worker creates a run for each agent whose time has come, sets the next time, and puts the run in a queue separate from replies.
3. Right before it starts, the worker checks the approval again. It then reads the linked notes and the web, and creates a new note.
4. The new note is a draft and does not appear in the list of recent notes. It becomes an ordinary note when a person edits it or links to it.

### Runs when a note is added

For a trigger such as `[[本]]にノートが追加されたら`, these steps replace step 2 and the steps after it:

1. A person gives a note the type "Book". The indexer notices this and adds the note to the queue of waiting agents (`agent_arrivals`).
2. `/tick` runs the agent once for each note, after no input for one minute, or after 10 minutes if someone keeps writing. The wait prevents a property that is still being written from being taken for empty. If the daily limit has been reached, or other jobs have reserved the rest of the balance, the run waits. If the balance or the monthly limit is used up, the runs that are waiting are dropped, so that they do not all start at once later.
3. The worker fills in the empty properties of that note. Only agents that were approved with "Fill in empty properties" (`空のプロパティを埋める`) can do this.

An agent does not work on notes that had the type before the approval, on imported notes, or on notes created by agents. This prevents an agent from working on hundreds of notes at once, and agents from triggering each other without end. To fill in the properties of an existing note, mention the agent in that note.

### Runs when a note changes

Triggers for changed properties and edited notes use the same queue, with these differences:

- **The agent works every time something changes.** The earlier value is recorded when the note enters the queue and compared with the current value once the person stops. Several changes in a row count as one, and nothing happens if the value is back to what it was (`notes/core/src/ai/arrivals.ts`).
- **Only changes made by people count.** Replies from AI, values filled in by agents, undoing those values, imports, and links updated by a rename do not count. If an agent fills in "Date done", no other agent starts because of it.
- **Edited notes wait for 10 minutes without input**, or for one hour if someone keeps writing. This prevents repeated runs, and their cost, while someone is still writing. Changes to spaces and empty lines alone do not count.
- **A link and plain text are the same value.** `[[完了]]` equals `完了`. Conditions such as "80 or more" and alternatives such as "done or canceled" could be misread. They are either rejected or shown on the approval screen as the literal value.

### Mentioning an agent

Write `@[[Research helper]]` in a note and press Enter to have an agent work right away. It follows its approved instructions together with the request on that line, and writes a reply below. Every member of the project can ask. If the agent is not approved, the request is refused with the reason.

A mention does not let an agent do anything more than usual. The person who asked pays, not the person who approved the agent.

Each line of the reply is checked against the rules below and written once it passes. Agents mark their reply with `<reply>`, and anything outside the mark is dropped, so that remarks made before using a tool do not end up in the note (`notes/core/src/ai/agent-reply.ts`).

### What agents are limited to

These rules are enforced by code in `notes/core/src/ai/agent-tools.ts`, not by instructions to AI.

- **An agent runs only with the exact text that was approved.** If a member changes the instructions, the agent pauses until an owner has seen the difference and approved it. It also pauses when the person who approved it is no longer an owner. A run that has already started stops, too.
- **An agent can do four things:** read the same project and the web, create new draft notes (up to 10 in each run), suggest links, and, if allowed, fill in empty properties. It cannot change or delete existing notes in any other way.
- **Values written by people are never changed.** An agent fills in properties only on the one note that triggered it, and only those that are still empty at the moment of writing. The property must be defined by the class of the note's type or already be on the note, so no new properties are created. On a public note, this happens only when someone asks by mention. Undoing removes only the values the agent filled in and keeps values that people corrected.
- **An agent writes only URLs it has read.** URLs other than those from search results, and links in the instructions or in the notes it read, are refused. The part after `#` must match too. URLs written as plain text in code or note names are also checked, and URLs inside code in a note do not count as read. In a reply to a mention, such URLs are removed instead. This prevents invented sources and data being sent out inside a URL.
- **Images become links**, in the text and in properties, so they never become cover images. The one exception is a property that holds an image. It accepts only an image that `find_image` read from a page. That is the image the page offers for previews (`og:image`), such as a book cover. Only its URL is stored.
- **Images are looked up only on public sites.** `notes/worker/src/pictures.ts` is the only code on the AI side that makes Brainoid's own servers connect to other sites. It opens only URLs that were read during the run. It never connects to URLs without `https`, or to servers on an internal network or the local machine, even through a redirect.
- **Agents cannot create agents.** Notes they create are always of the kind Note, and only people can change the kind.
- **Each scheduled time runs once.** Overlapping checks, or several times missed during an outage, never cause double or combined runs. If a run stops after it has written something, it is not repeated. It is recorded as stopped partway.

### Warnings before approval

The warning about impossible requests is information for the person who approves. It is not a safeguard: whatever it misses is still refused by the code above. An owner can approve even if the check fails.

The check relies only on `describeAgent` in `agent-tools.ts`, which is built from the list of tools.

> [!IMPORTANT]
> When you change what agents can do, also update `AGENT_TRIGGERS` and `describeLimits` in the same file.

Changing these discards earlier warnings. There is one exception. Only the worker knows whether whole articles can be read, so when that changes, an earlier warning can stay for up to one hour. A check is expected to cost a few US cents at most and is paid by the person who ran it.

### Remaining risks

Two risks remain. In a project where they are not acceptable, turn off "Also search the web" (`Webも調べる`) when you approve an agent, and turn off AI in the project settings so that `@AI` cannot be used.

- **Search terms leave the service.** This also applies to questions to `@AI`. AI is told not to put the contents of notes in search terms, but code cannot prevent it.
- **The site that hosts an image can tell who viewed it.** The browser of everyone who opens the note loads the image directly from that site. The same is true of images that people add by URL, but not of image files that they add to a note, which Brainoid Notes stores itself.

## Tidying notes automatically

AI can keep notes organized without being asked. After a person stops writing, it reads the note and fills in the type, the empty properties, and the topics (`話題`) the note is about. Only values that the note itself states are filled in.

This is off in two places, and both must be on:

- **For the service:** set `ai_tidying = true` in the module of the environment, or `AI_TIDYING=on` in `app/.env` on your machine. Until then, nothing about it appears on the screen. [Measure how well the model does](../../docs/development.md#measuring-how-well-the-ai-fills-in-notes) first.
- **For each project:** an owner turns on "Tidy notes automatically" (`ノートの自動整理`) in the project settings. It works only on notes that people write after that.

### When it works

1. The indexer notices that a person changed the note and plans the work (`note_tidying`) for 2 minutes after the last change, and at least 1 hour after the note was last tidied. Text from AI and agents, values filled in by them, and imports do not count.
2. `/tick` checks the cost limits and puts the job in the same queue as agents. It waits while an agent works on the same note.
3. The worker gives AI the text of the note without the replies of AI and agents, the classes of the project, and the names in the text that match existing notes (`notes/worker/src/tidy-work.ts`). Of image files, it gives only the descriptions. It does not use AI if the text is 30 characters or shorter, or has not changed since the last time apart from spaces and check marks.
4. Each answer must quote the sentence it is based on. Code drops every value whose quote is not in the note, that does not appear in the quote, or that does not fit the property. A person becomes a topic only if the title names them (`notes/core/src/ai/tidying.ts` and `notes/core/src/ai/evidence.ts`).
5. What is left is written in one transaction, which first checks that nothing has changed in the meantime (`notes/core/src/notes/tidied.ts`).

Agents, classes, and public notes are never tidied. A note whose title is only a date gets topics but no type, because it usually covers many things.

### What it never does

These rules are enforced by code and by the records in `tidied_fields`, not by instructions to AI.

- **It never changes what people wrote.** It does not touch the text, and it fills in only fields that are empty or that hold nothing but its own values.
- **Its values are always marked.** Each one has the mark `✦` until a person confirms it. Select the mark to see the sentence it is based on, and choose "Correct" (`正しい`) or "Delete" (`削除`).
- **One step undoes everything.** "Undo all" (`すべて元に戻す`) removes every value that is still marked. That note is not tidied again.
- **It does not repeat what a person rejected.** Once someone changes, removes, or confirms a value, that field belongs to people, even if it is empty. AI leaves it alone from then on.
- **It does not invent types.** It chooses only from the classes that the project has and the ready-made ones. Once someone deletes a class, AI no longer offers it.

If AI cannot be reached, the work is tried again every hour, for up to 6 hours after the last change.

### What it costs

The cost comes from the [balance](../../docs/administration.md#ai-balances) of the owner who turned it on. With Haiku, one short note costs about $0.0003. Each run has a limit (`tidy_run`), and the daily and monthly limits are the same ones that apply to agents that run by themselves. When a limit is reached or the balance is low, the notes wait until there is enough again. Tidying also stops when that owner is no longer an owner of the project.

It uses a lighter model than replies do. `AI_TIDY_MODEL` and `AI_TIDY_EFFORT` in `notes/worker/src/env.ts` hold the default. Measure again before you change either one.

## Changing the model

Set `ai_model` in the module of the environment (`infra/environments`). Only models with a price in `notes/core/src/ai/pricing.ts` can be used.

To use a model from another company, write one implementation of the interface in `notes/core/src/ai/model.ts`. If that model has no web search, `@AI` and agents read only notes.

There are two ways to connect to Claude. The default is through Google Cloud, which can search the web but not read whole articles. With a direct contract with Anthropic and `ai_anthropic` set, it can read whole articles too. Neither uses an API key: the server identifies itself with its service account. [Setting up Google Cloud](../../docs/setup-google-cloud.md#reading-whole-articles) has the steps.

The rules for how AI answers are in `notes/core/src/ai/prompt.ts`.
