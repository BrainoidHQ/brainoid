# Brainoid Notes

A lightweight knowledge base designed so that your text is never lost, with AI writing in the same notes.

You write short notes and connect them with links. Several people can write in one note at the same time, and AI answers, rewrites, and works on tasks inside the same project.

## Features

- **Linked notes.** Connect notes with `[[links]]`. Related notes and backlinks appear by themselves, and renaming a note updates every link to it.
- **Days and tasks.** Open the note of today with one click. Open checklist lines from every note are collected in one place and, if you give them a date, in the note of that day.
- **More than plain text.** Write tables, checklists, numbered lists, and code blocks with syntax highlighting, with Markdown symbols or from a menu.
- **Writing together.** Edit the same note at the same time, online or offline. Every change is kept in the browser until the server has saved it, and you can restore a note from its history.
- **Types and properties.** Give a note a type, such as "Book", and fill in properties, such as "Author". Each type gets its own list, shown as a grid of cover images or as rows. Books, people, web articles, and meetings come with ready-made properties.
- **Images.** Paste an image, drop it on a note, or choose a photo on your phone. [Brainoid Drive](../drive/) shows all of them in one place. Each person has 1 GB for images and recordings, or 30 GB with the paid plan, Brainoid Plus.
- **Saving web pages.** Turn the page you are reading into a note from the share button of a phone or from a bookmark.
- **Minutes from recordings.** Add the recording of a meeting, and AI writes the decisions and the next steps into the note. The next steps become ordinary tasks.
- **AI in your notes.** Write `@AI` on a line to ask a question, have selected text rewritten, or chat about the whole project.
- **Agents.** Write instructions in a note, and an agent carries them out on a schedule or when a note changes. An agent runs only after an owner approves its exact instructions.
- **Public pages.** Publish single notes on the web, readable without signing in.
- **Import and export.** Import and export Markdown files, with properties in YAML front matter. JSON exports from other note-taking tools can be imported too.

## Status

Brainoid Notes is under active development.

- The user interface is in Japanese only.
- By default, people need an invitation or a coupon to sign up.
- Writing notes is free. The only monthly fee is Brainoid Plus, for more images and recordings and a longer history, and a service can leave it out ([Brainoid Plus](../docs/administration.md#brainoid-plus)).
- AI is charged by use: each person has a balance, starts with a small trial, and pays only for what they used. Running it for yourself? Set a monthly limit for each person instead ([AI balances](../docs/administration.md#ai-balances)).

## Getting started

To run it on your machine, follow [Getting started](../README.md#getting-started) for the whole repository.

## Project structure

| Path       | Contents                                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| `contract` | Types and validation shared by the server and the web app                                                |
| `core`     | Notes, projects, AI, agents, and recordings, with their tables                                           |
| `document` | The structure of a note's text, shared by the browser, sync, and AI                                      |
| `api`      | The entrance of the server for the web app, and for other AI apps (MCP)                                  |
| `sync`     | The server that people who write stay connected to                                                       |
| `worker`   | The server that writes AI answers, runs agents, and makes minutes. `eval` measures how well the AI works |
| `web`      | The web app                                                                                              |
| `test`     | Tests of the server and in a browser                                                                     |
| `infra`    | The sync and AI servers in Google Cloud                                                                  |

[Project structure](../README.md#project-structure) shows how this fits with the other products.

## Documentation

| Document                            | Read it to                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ |
| [Notes](docs/notes.md)              | Learn how writing, types, properties, links, import and export, and mentions behave              |
| [AI and agents](docs/ai.md)         | Learn what AI and agents can do, what they are prevented from doing, and how to change the model |
| [Other AI apps](docs/outside-ai.md) | Let Claude, ChatGPT, and other apps read notes, and learn how that is kept safe                  |

The guides for running and developing all products are in [`docs`](../README.md#documentation).

## License

[AGPL-3.0](../LICENSE)
