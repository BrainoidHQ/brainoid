# Notes

This document describes how notes behave: writing, types and properties, links, import and export, and mentions.

The user interface is in Japanese. Where it helps, this document gives the label on the screen in parentheses.

- [Writing](#writing)
- [Kinds, types, and properties](#kinds-types-and-properties)
- [Lists and cover images](#lists-and-cover-images)
- [Names and links](#names-and-links)
- [Days](#days)
- [Tasks](#tasks)
- [Images](#images)
- [Recordings](#recordings)
- [Import](#import)
- [Export](#export)
- [Mentions](#mentions)

## Writing

- **Line styles.** Change the style of a line in any of three ways: type a symbol at the start of the line, choose from the menu that opens with `/`, or select text and use the buttons that appear.
- **Text styles.** Select text and use the buttons. A typed `**` stays as it is. Markdown symbols are read when you paste Markdown, and written when you export.
- **Images.** Paste an image, drop it on the note, or choose Image (`画像`) from the `/` menu or the menu of the note. On a phone, this opens the photo library. See [Images](#images).
- **Tables.** The first row is the header. Tab moves to the next cell and adds a row after the last one. Enter moves down, and leaves the table from an empty last row. To add, remove, or align rows and columns, use the `⋯` button beside the row, or type `/` in a cell. A cell holds one line of text, with links and text styles. Cells copied from a spreadsheet are pasted as a table.
- **Code blocks.** Code is colored by its language. Point at a block to choose the language or copy the code. The colors are not saved in the note, and a block in a language that Brainoid Notes does not know stays in one color.

| Type at the start of a line     | Result                                                                 |
| ------------------------------- | ---------------------------------------------------------------------- |
| `-` and a space                 | Bulleted list                                                          |
| `1.` and a space                | Numbered list. The numbers follow the order of the lines               |
| `[]` and a space                | Checklist. Click the box, or press Ctrl+Enter on the line, to check it |
| `>` and a space                 | Quote                                                                  |
| `#`, `##`, or `###` and a space | Heading                                                                |
| ` ``` ` and Enter               | Code block. You can add the language, as in ` ```ts `                  |
| `\| Item \| Price \|` and Enter | Table                                                                  |
| `---` and Enter                 | Divider                                                                |

### History

Open "History" (`履歴`) in the menu of a note to read its earlier versions and to restore one. Edits within 10 minutes form one version. Restoring adds a new version, so nothing is lost by trying.

- **Earlier versions are kept for 30 days.** The page of the history says how long they are kept. The current text stays as long as the note does.
- **With [Brainoid Plus](../../docs/administration.md#brainoid-plus), they are kept for one year,** in all notes of the projects that the person owns. Every member can use them. Versions that were already deleted do not come back.
- **When Brainoid Plus ends, versions older than 30 days stay for 30 more days** and are then deleted.

## Kinds, types, and properties

- A **kind** is the role of a note in the app: Note (`ノート`), Agent (`エージェント`), or Class (`クラス`). Choose it from the menu below the title. New notes start as Note.
- A **type** says what the note is about. Give a note one type with any name you like, such as "Book". The note then appears in the list on the note named "Book".
- A **property** is a field such as "Author" or "Date read". It holds any number of values, and each value is a link or plain text. Properties are stored apart from the text, so the same property never appears twice on a note.

In projects where it is turned on, AI fills in the type and the properties after you stop writing. Its values have the mark `✦`, and you can undo them in one step. See [Tidying notes automatically](ai.md#tidying-notes-automatically).

### Classes

Set the kind of the note that names a type to Class to choose which properties its notes show and what each one holds, such as a person, a date, or an image. These properties also become the columns of the list.

Some classes are ready to use. They appear under "Add a type" (`型を付ける`) with the properties they bring:

| Class                   | Properties                                                        |
| ----------------------- | ----------------------------------------------------------------- |
| Book (`本`)             | Author (a person), Date read, Rating (a number), Cover (an image) |
| Person (`人物`)         | Affiliation (an organization), Job title, Photo (an image)        |
| Web article (`Web記事`) | URL, Author (a person), Date published                            |
| Meeting (`会議`)        | Date held, Participants (people), Place                           |

- A ready-made class becomes a note the first time someone chooses it. Until then, nothing is added to the project. The note is an ordinary class: change its properties, rename it, or delete it.
- A class is no longer offered once the project has a note with its name, or uses the name as a type. Existing notes are never changed. To start from the same properties in a note of your own named "Book", set its kind to Class and choose the button that adds them.

The rest applies to every class:

- If a property such as "Cover" is set to hold an image, a URL in it is shown as an image. In a property without a setting, only URLs that are recognizable as images are shown that way.
- The settings of a class help people write and never reject anything. A property can stay empty or hold something else. Classes do not inherit from each other.

### Writing properties in the text

Type `Author:: [[Jane Austen]]` in the text and press Enter, and it moves to the properties. Full-width colons (`：：`) work too. `type:: [[Book]]` and `型:: Book` set the type.

Only ordinary lines without indentation move. These stay in the text:

- Lines inside lists, quotes, and headings
- Lines that were broken with Shift+Enter
- Lines without a value
- Pasted lines

## Lists and cover images

The list of all notes and the lists on types such as "Book" can be shown as a grid (`グリッド`) or as rows (`リスト`). They start as a grid of cover images and titles. A list that is grouped, for example by author, is laid out group by group. The browser remembers the choice for each list.

The cover image is the first of these that exists (`notes/core/src/notes/covers.ts`):

1. The image in the property that comes first in the class
2. An image in another property
3. The first image in the text

A note without any image shows the beginning of its text.

## Names and links

Types and property names are ordinary notes. Open the note "Author" to see a list for each author. Renaming a note also changes its name in properties. Links are looked up by name, so opening "Jane Austen" shows its list even if nobody has created that note.

## Days

A note whose title is a date, such as `2027年1月5日`, is the note of that day. It is an ordinary note that everyone in the project shares, and it is created when someone starts writing in it.

- **Today.** The link under the project name (`今日`) opens the note of today. The day changes at midnight on the device.
- **Writing a date.** Choose Date (`日付`) from the `/` menu, or type a word such as `明日` (tomorrow) after `[[`. Both write a link to the day, such as `[[2027年1月5日]]`. A date written as plain text is not a link, so it is never read as a date.
- **Renaming.** Links to a day keep pointing to the day, even if its note is renamed.

## Tasks

Every open line of a checklist is a task. Open the note named `やること` (tasks) from the link under the project name to see the tasks of the whole project below its text. They are copies: checking a box there checks the line in the note where it was written. A checked line stays in the list, crossed out, until you leave the page, so you can undo a slip.

| Group                    | Tasks                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| Until today (`今日まで`) | Tasks with a link to today or to an earlier day                                            |
| Coming up (`これから`)   | Tasks with a link to a later day, the nearest first                                        |
| No date (`日付なし`)     | The other tasks, grouped by note. Five lines of each note are shown until you ask for more |

- The note of today also lists the tasks until today, and the note of any other day lists the tasks of that day. If a line links to several days, the earliest one counts.
- A task that mentions only other members, as in `@username`, is hidden until you choose to see it (`ほかの人の分も見る`).
- Checklists in notes of the kind Agent or Class are instructions and examples, so they are not collected. Neither are provisional notes written by an agent.
- Public pages never show collected tasks.

## Saving web pages

The save screen at `/save` turns the web page you are reading into a note of the type "Web article" (`Web記事`). The note gets the title of the page, its address in the property `URL`, and, if you write one, a comment (`ひとこと`) as its text. The article itself is not copied, and the server never visits the page.

Open `/save` without an address to see how to reach it from the share button of a phone and from a bookmark on a computer. The list of projects links to it. An iPhone needs a shortcut in the Shortcuts app, because Safari does not let web apps appear in the share sheet. On Android, Chrome adds Brainoid Notes to the share sheet once it is installed on the home screen (`app/pages/public/manifest.webmanifest`).

| Parameter | Contents                                                                                       |
| --------- | ---------------------------------------------------------------------------------------------- |
| `url`     | The address of the page                                                                        |
| `title`   | The title of the page. If it is missing, the person types one                                  |
| `text`    | Shared text. It is searched for an address if `url` has none, and the rest becomes the comment |

- **Nothing is saved until the person presses Save (`保存`).** Otherwise, a link on another site could create notes. Someone who is not signed in signs in first and continues with the same page.
- **A page is saved once per project.** If a note already has the address, the screen shows that note and only adds the comment to it. Small differences do not matter: `www.`, `http`, the place after `#`, and parameters that only count visits, such as `utm_source`, which are also left out when saving.
- If another note has the title, the name of the site is added: `Title（example.com）`. `[` and `]` become `（` and `）`, because titles cannot contain them.
- The project chosen last time is selected again in the same browser. The first time, a person with several projects chooses one.
- To have AI fill in the author and the date, write an agent with the trigger [`[[Web記事]]にノートが追加されたら`](ai.md#runs-when-a-note-is-added).
- The address and the title are part of the URL of the save screen, so they appear in access logs.

## Images

An image appears in the note at once, and for the other members as soon as it has been sent. Keep the page open until then. If the connection breaks, the note shows where the image belongs, and you can send it again from the message above the text.

- **JPEG, PNG, GIF, WebP, AVIF, and HEIC files of up to 200 MB can be added.** The browser has to be able to open the file. Most browsers on a PC cannot open HEIC, the format of iPhone photos. On an iPhone, photos become JPEG when you choose them.
- **The note shows a smaller copy**, 1,600 pixels on the long side. Click it to open it in [Brainoid Drive](../../drive/README.md), where you can also get the original, which is kept unchanged. The browser makes the copy before it sends anything, and the copy does not contain the location or other details that a camera stores in a photo.
- **Every member can see the image and download the original**, including its location. Readers of a [public page](../../docs/administration.md#public-pages) see only the smaller copy.
- **A property that holds an image accepts files too**, such as the cover of a book.
- **An image belongs to the project.** To use it again in another note of the project, copy it there, or copy it from Drive. In another project, the copied text does not show the image.
- **Removing an image from a note does not delete the file**, because the history and other notes may still show it. Open the image in Drive and choose "Move to trash" (`ごみ箱に入れる`). The person who added it and the owners of the project can do so.

Images on other sites can be added by their `https` URL. Nothing is copied: the browser of each reader loads them from that site. If the URL is recognizable as an image, for example because it ends in `.jpg`, pasting it is enough. The first undo turns the image back into a link. For any other URL, enter it under Image (`画像`) in the `/` menu.

### Storage

Each person can keep 1 GB of images and recordings, in all projects together. [Brainoid Drive](../../drive/README.md) shows how much of it is used, and lists the files with the notes that show them. Open it with "Open Drive" (`Driveを開く`) above the list of projects.

- **[Brainoid Plus](../../docs/administration.md#brainoid-plus) gives 30 GB,** if the service offers it. Drive shows how to get it next to the space that is used.
- **When the space is full, nothing new can be added.** What is already there stays, and everything else keeps working.
- **Images in the trash still take up space.** They can be restored for 30 days and are then deleted. To make room at once, empty the trash, which cannot be undone.
- **When someone leaves a project or deletes their account**, the files they added stay in the project and count toward the space of an owner.

## Recordings

Choose "Minutes from a recording" (`録音から議事録`) under the project name, in the `/` menu, or in the menu of a note, and pick an audio or video file, such as a voice memo or a recording saved by a meeting app. [AI writes the minutes](ai.md#minutes-from-recordings) below what is already in the note. From the project page, it starts a new note named after the time of the meeting.

- **A file can be up to 200 MB and 4 hours long.** With [Brainoid Plus](../../docs/administration.md#brainoid-plus), it can be up to 2 GB. You can keep writing while it is being sent, but keep the page open until it has arrived. After that, the minutes are finished even if you close the page.
- **Next steps are tasks.** They are ordinary checklist lines, so they appear under [Tasks](#tasks) and, if they have a date, in the note of that day. What someone outside the project promised becomes a line without a box.
- **Questions appear above the text** when AI could not tell when something is due, who was speaking, or what to call the meeting. There are at most three. The minutes work without answers.
- **The conversation stays out of the text.** Open it with "Original conversation" (`元の会話`) to read it, to listen from any point, and to name the speakers. It is not searched and not exported.
- **Every member can read the conversation and listen to the recording.** They are never shown on a public page, even if the note is public.
- **A recording stays until someone deletes it.** The person who added it and the owners of the project can delete the sound alone, or the sound and the conversation. It is gone at once and cannot be restored. The minutes stay. A recording is also deleted for good together with its note or its project.

Tell everyone in the meeting that you are recording and that the recording will be turned into text. Some countries and companies require consent.

## Import

You can import Markdown files and JSON exports from other note-taking tools, up to 200 MB at a time.

- To import notes together with their images, choose the zip file of an export, or the Markdown files and the images at once. Images that no note uses are not added.
- Properties are read from the YAML between the `---` lines at the top of a file, and from lines such as `Author:: …` in the text. Anything that cannot be read stays in the text.
- `Name:: value` inside a list or a quote is copied to the properties and also stays in the text.
- If a file names two types, the first becomes the type and the other stays in the text.
- If the person reaches the [daily limit on writing](../../docs/administration.md#usage-limits) partway, the import stops there and keeps what it has imported. Importing the same file the next day continues, because notes that already exist are skipped.

## Export

Exported files follow version 0.3 of the [Open Knowledge Format (OKF)](https://github.com/open-knowledge-format/open-knowledge-format). They are Markdown with YAML front matter, so people, AI, and other tools can read them as they are. Save a single note with "Save as Markdown" (`Markdownで保存`), or export the whole project as a zip file from the project settings.

`notes/document/src/note-file.ts` defines the format, and `file-links.ts` in the same directory defines the links.

| Written to the file | Contents                                                                                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`              | The type of the note, or the name of its kind if it has no type                                                                                                                                                                                      |
| `title`             | The title. It is not repeated in the text                                                                                                                                                                                                            |
| `x-brainoid-kind`   | The kind: `note`, `agent`, or `class`                                                                                                                                                                                                                |
| Properties          | Their names and values, unchanged. Links in values stay as `[[Jane Austen]]`                                                                                                                                                                         |
| `status: draft`     | Only on drafts created by an agent                                                                                                                                                                                                                   |
| `generated`         | When the current contents were written, and by whom: `human:<username>` for a person, the model name for AI, or `process:brainoid-notes-import` if the note is unchanged since import. If a person and AI wrote one after the other, it names the AI |
| `index.md`          | The OKF version, and a list of all notes by `type`. Only in the zip file                                                                                                                                                                             |

- **Links in the text become links to files.** OKF does not read `[[ ]]` as a link, so `[[Jane Austen]]` becomes `[Jane Austen](Jane%20Austen.md)`. Links to other projects and icons of people have no file to point to, so they stay as text.
- **Properties that contain links are repeated after the text**, under the heading `# プロパティ`, because OKF tools do not follow links in the front matter.
- **Names that OKF defines are not used for properties.** A property named `status` is written as `x-brainoid-status`. `tags`, and a `description` with a single value, mean the same in OKF and are written unchanged.
- **Images are saved next to the notes**, as the original files in the folder `files` of the zip file, and the text links to them. Images in the trash are left out, and so are recordings. A single note that is saved as Markdown links to the images on the service instead, and only members can open those links.
- **Importing an exported file restores the note.** Import reverses all of the above and does not turn `index.md` into a note. Two things are not restored: the draft mark, and who wrote the note.

### Moving to a newer version of OKF

OKF has not reached version 1.0, so the format can still change. To move to a newer version:

1. Update `OKF_VERSION` and the list of names that OKF defines (`DEFINED`).
2. Export a project, unpack the zip file, and check it with `skills/okf-generate/scripts/validate.py` from the OKF repository.

## Mentions

Type `@` to see AI, the agents, and the members of the project. The choice is written into the text as follows.

| Mention | Text in the note       | What it does                                                                       |
| ------- | ---------------------- | ---------------------------------------------------------------------------------- |
| AI      | `@AI`                  | Shown as a filled label. Press Enter to ask                                        |
| Agent   | `@[[Research helper]]` | Shown as a filled label. Press Enter to ask, or select it to open the agent's note |
| Member  | `@username`            | Shown in color and bold. Nobody is notified                                        |

### Agent names

Agent names can contain spaces, so they are written in the same brackets as links. The brackets are added when you choose an agent from the list, or when you type `@`, the full name, and a space. The mention is also a link: renaming the agent updates the text, and the notes that asked the agent appear under the backlinks (`このノートへのリンク`) of its note.

### Usernames

- A mention written with an earlier username is shown with the current one.
- The first username is a temporary one that starts with `user-`. It is never made from a person's real name.
- Names that could be mistaken for the people who run the service, such as `admin`, cannot be used (`account/core/src/people/usernames.ts`).
- A username that starts with an ASCII letter or digit can contain only ASCII letters, digits, `-`, and `_`. This makes the end of the name clear when Japanese text follows without a space, as in `@taroさん`. Put a space after a Japanese username.
- Names of people who do not exist, email addresses, and `@` inside code are plain text.
