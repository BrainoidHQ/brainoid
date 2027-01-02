# Brainoid

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

Brainoid is a family of open source products, developed together in one repository.

| Directory             | Product                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [`notes`](notes/)     | **Brainoid Notes**: a lightweight knowledge base designed so that your text is never lost, with AI writing in the same notes |
| [`account`](account/) | **Brainoid Account**: signing in, connected apps, the AI balance, and the paid plan, for every product                       |
| [`admin`](admin/)     | **Brainoid Admin**: the pages for the people who run the service, for every product                                          |
| [`drive`](drive/)     | **Brainoid Drive**: where images and recordings are kept, and found by how they look                                         |

## Getting started

You need Node.js 24 (see `.node-version`), Docker, and pnpm. The tests also need `ffmpeg`, as does making minutes with a real model:

```sh
npm install --global pnpm@12.31.0
```

Run all commands at the top of the repository.

```sh
pnpm install
cp app/.env.example app/.env   # set ALLOWED_EMAILS and ADMIN_EMAILS to your own email address
pnpm services                  # starts the database and a stand-in for sign-in; keep it running
```

In another terminal:

```sh
pnpm db:migrate
pnpm dev                           # Notes: http://localhost:5173, Account: http://account.localhost:5173,
                                   # Drive: http://drive.localhost:5173, Admin: http://admin.localhost:5173
```

Choose "Sign in" (`ログイン`), which takes you to Brainoid Account, and sign in there with the email address you put in `app/.env`. Leave the service (`サービス`) on Google. You then return to Notes. If your browser cannot open `account.localhost`, see [Development](docs/development.md#addresses-on-your-machine).

The [admin site](docs/administration.md#admin-site) asks for no sign-in on your machine. It acts as the first person in `ADMIN_EMAILS`, so register in Notes with that address first.

Your machine does not connect to Google or GitHub: the stand-in for sign-in accepts any address without checking it, so the server refuses to start with it when `NODE_ENV=production`. As in production, it treats addresses from GitHub as unverified, so `ALLOWED_EMAILS` and `ADMIN_EMAILS` do not apply to them. `SIGN_IN_PROVIDERS` in `app/.env` chooses which services appear.

AI answers with a stand-in that costs nothing. [AI on your machine](docs/development.md#ai-on-your-machine) explains what it can do.

## Commands

| Command                       | What it does                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`, `pnpm typecheck` | Check formatting, code quality, the [boundaries between products](CONTRIBUTING.md#boundaries-between-products), and types |
| `pnpm format`                 | Fix formatting                                                                                                            |
| `pnpm test`                   | Test simultaneous editing, Markdown conversion, the API with a real database, sync, and AI                                |
| `pnpm build && pnpm test:e2e` | Test the production build in two people's browsers                                                                        |

Before the first `pnpm test:e2e`, install the browser with `pnpm --filter @brainoid/app-test exec playwright install chromium`.

## Project structure

Every product has a directory of its own, and the same kind of code has the same place in each of them.

| Directory   | Contents                                                                             |
| ----------- | ------------------------------------------------------------------------------------ |
| `contract/` | Types and validation that the server and the pages agree on                          |
| `core/`     | What the product does, with its tables. `index.ts` lists what other products may use |
| `api/`      | The entrance of the server: checks who is asking, calls `core/`, and answers         |
| `web/`      | The pages                                                                            |
| `test/`     | Tests of the server (`api/`) and in a browser (`browser/`)                           |
| `infra/`    | What only this product needs in Google Cloud                                         |

The rest belongs to all products:

| Directory           | Contents                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`app`](app/)       | Puts the products together and runs them: the servers, the build of the pages, the changes to the database, the container image, and the test tools |
| [`shared`](shared/) | What the code of several products has in common, such as buttons and error messages                                                                 |
| [`infra`](infra/)   | The Google Cloud infrastructure that all products share, and the scripts that deploy it                                                             |
| [`docs`](docs/)     | The guides for running and developing Brainoid                                                                                                      |

One server runs Notes, Account, and Drive, and looks at the address to decide which one answers. Brainoid Admin has a server of its own. Both are built from the same image. [CONTRIBUTING.md](CONTRIBUTING.md#boundaries-between-products) explains what may use what.

## Documentation

| Document                                              | Read it to                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Brainoid Notes](notes/README.md#documentation)       | Learn how notes, AI, and agents behave                                                                         |
| [Administration](docs/administration.md)              | Run the service: the admin site, public pages, terms, sign-in, account deletion, AI balances, and usage limits |
| [When something goes wrong](docs/incidents.md)        | Respond to an alert, an attack, or lost data                                                                   |
| [Architecture](docs/architecture.md)                  | Understand how text is saved, synced, and searched, and how people stay signed in                              |
| [Development](docs/development.md)                    | Upgrade the editor, change the document format, or change the database schema                                  |
| [Setting up Google Cloud](docs/setup-google-cloud.md) | Deploy your own instance and fix common problems                                                               |
| [Shared infrastructure](infra/README.md)              | Change the infrastructure, or the settings for sign-in                                                         |

## Deployment

Brainoid runs on Google Cloud. [Setting up Google Cloud](docs/setup-google-cloud.md) covers the first setup. There are three environments, and the same version moves through them in order.

| Environment | Purpose                                       | When it changes                                          |
| ----------- | --------------------------------------------- | -------------------------------------------------------- |
| `dev`       | Developers try a change right away            | Automatically, when a change to the code reaches `main`  |
| `staging`   | Try the same version calmly before production | When you run `promote.yml` by hand                       |
| `prod`      | Everyday use                                  | When you run `promote.yml` again, after trying `staging` |

Promotion takes the version that is running in the previous environment. You can release the version you tried even if `main` has moved on in the meantime. While few people use the service, you can skip `staging` and promote from `dev` to `prod`.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to propose a change, and how to add a product to this repository.

## Security

Please do not report vulnerabilities in public issues. [SECURITY.md](SECURITY.md) explains how to report them privately.

## License

Brainoid is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, you must offer its source code to the people who use it.

Copyright (C) 2026 The Brainoid Authors
