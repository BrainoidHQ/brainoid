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
- Writing notes is free. The only monthly fee is Brainoid Plus, for more images and recordings, and a service can leave it out ([Brainoid Plus](docs/administration.md#brainoid-plus)).
- AI is charged by use: each person has a balance, starts with a small trial, and pays only for what they used. Running it for yourself? Set a monthly limit for each person instead ([AI balances](docs/administration.md#ai-balances)).

## Getting started

You need Node.js 24 (see `.node-version` at the top of the repository), Docker, and pnpm. The tests also need `ffmpeg`, as does making minutes with a real model:

```sh
npm install --global pnpm@12.31.0
```

Run all commands at the top of the repository, not in `notes/`.

```sh
pnpm install
cp notes/.env.example notes/.env   # set ALLOWED_EMAILS and ADMIN_EMAILS to your own email address
pnpm services                      # starts the database and a stand-in for sign-in; keep it running
```

In another terminal:

```sh
pnpm db:migrate
pnpm dev                           # Notes: http://localhost:5173, Account: http://account.localhost:5173,
                                   # Drive: http://drive.localhost:5173, Admin: http://admin.localhost:5173
```

Choose "Sign in" (`ログイン`), which takes you to Brainoid Account, and sign in there with the email address you put in `notes/.env`. Leave the service (`サービス`) on Google. You then return to Notes. If your browser cannot open `account.localhost`, see [Development](docs/development.md#addresses-on-your-machine).

The [admin site](docs/administration.md#admin-site) asks for no sign-in on your machine. It acts as the first person in `ADMIN_EMAILS`, so register in Notes with that address first.

Your machine does not connect to Google or GitHub: the stand-in for sign-in accepts any address without checking it, so the server refuses to start with it when `NODE_ENV=production`. As in production, it treats addresses from GitHub as unverified, so `ALLOWED_EMAILS` and `ADMIN_EMAILS` do not apply to them. `SIGN_IN_PROVIDERS` in `.env` chooses which services appear.

### AI on your machine

A stand-in that never connects to the outside answers AI requests, so they cost nothing. Words in your question choose what it does:

| Write this in the question                  | The stand-in shows                              |
| ------------------------------------------- | ----------------------------------------------- |
| `長く` ("at length")                        | A long answer                                   |
| `失敗` ("fail")                             | A failure                                       |
| `検索` ("search")                           | An answer that searched the web                 |
| `読んで` ("read this"), together with a URL | An answer that read an article                  |
| `メール` ("email"), in agent instructions   | A warning that the agent cannot do what you ask |

An agent run by the stand-in creates one note, or fills in the empty properties of the note that was added. To try [tidying notes automatically](docs/ai.md#tidying-notes-automatically), set `AI_TIDYING=on` in `.env`. The stand-in picks a type whose name is in the text and reads properties written like `著者は宮沢賢治。` ("The author is Kenji Miyazawa."). To use the real Claude, see `AI_PROVIDER` in `.env.example`.

For a recording, the stand-in does not listen to the file. It always hears the same short conversation and writes the same minutes. Images and recordings are kept in `FILES_DIR`.

## Commands

| Command                       | What it does                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `pnpm lint`, `pnpm typecheck` | Check formatting, code quality, and types                                                  |
| `pnpm format`                 | Fix formatting                                                                             |
| `pnpm test`                   | Test simultaneous editing, Markdown conversion, the API with a real database, sync, and AI |
| `pnpm build && pnpm test:e2e` | Test the production build in two people's browsers                                         |

Before the first `pnpm test:e2e`, install the browser with `pnpm --filter @brainoid/e2e exec playwright install chromium`.

## Project structure

| Path                | Contents                                                                              |
| ------------------- | ------------------------------------------------------------------------------------- |
| `apps/api`          | The API, sync, AI, and admin servers. Also serves the web app and runs scheduled jobs |
| `apps/web`          | The web app. Its build also includes the pages of Account, Drive, and Admin           |
| `packages/contract` | Types and validation shared by the API and the web app                                |
| `packages/document` | The structure of a note's text, shared by the browser, sync, and AI                   |
| `e2e`               | End-to-end tests in a browser                                                         |
| `infra`             | Google Cloud infrastructure and deployment scripts                                    |

The server and the web app also use directories next to `notes/`: [`account`](../account/) for sign-in, connected apps, the AI balance, and the account page, [`drive`](../drive/) for images and recordings, [`admin`](../admin/) for the admin pages, and [`shared`](../shared/) for what the pages of every product have in common. [Boundaries between products](../CONTRIBUTING.md#boundaries-between-products) explains what may use what.

GitHub reads its settings only from the top of the repository, so the workflows and Dependabot settings are in `.github/workflows/notes-*.yml` and `.github/dependabot.yml`.

## Documentation

| Document                                              | Read it to                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Notes](docs/notes.md)                                | Learn how writing, types, properties, links, import and export, and mentions behave                            |
| [AI and agents](docs/ai.md)                           | Learn what AI and agents can do, what they are prevented from doing, and how to change the model               |
| [Other AI apps](docs/outside-ai.md)                   | Let Claude, ChatGPT, and other apps read notes, and learn how that is kept safe                                |
| [Administration](docs/administration.md)              | Run the service: the admin site, public pages, terms, sign-in, account deletion, AI balances, and usage limits |
| [When something goes wrong](docs/incidents.md)        | Respond to an alert, an attack, or lost data                                                                   |
| [Architecture](docs/architecture.md)                  | Understand how text is saved, synced, and searched, and how people stay signed in                              |
| [Development](docs/development.md)                    | Upgrade the editor, change the document format, or change the database schema                                  |
| [Setting up Google Cloud](docs/setup-google-cloud.md) | Deploy your own instance and fix common problems                                                               |

## Deployment

Brainoid Notes runs on Google Cloud. [Setting up Google Cloud](docs/setup-google-cloud.md) covers the first setup. There are three environments, and the same version moves through them in order.

| Environment | Purpose                                       | When it changes                                                |
| ----------- | --------------------------------------------- | -------------------------------------------------------------- |
| `dev`       | Developers try a change right away            | Automatically, when a change to the code reaches `main`        |
| `staging`   | Try the same version calmly before production | When you run `notes-promote.yml` by hand                       |
| `prod`      | Everyday use                                  | When you run `notes-promote.yml` again, after trying `staging` |

Promotion takes the version that is running in the previous environment. You can release the version you tried even if `main` has moved on in the meantime. While few people use the service, you can skip `staging` and promote from `dev` to `prod`.

## Contributing

See [CONTRIBUTING.md](../CONTRIBUTING.md), and report vulnerabilities as described in [SECURITY.md](../SECURITY.md).

## License

[AGPL-3.0](../LICENSE)
