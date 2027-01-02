# Development

This document covers changes that need extra care. To run the app and its tests, see the [README](../README.md#getting-started). Run commands at the top of the repository. All paths are from there too.

- [Addresses on your machine](#addresses-on-your-machine)
- [AI on your machine](#ai-on-your-machine)
- [Upgrading Lexical and Yjs](#upgrading-lexical-and-yjs)
- [Changing the document format](#changing-the-document-format)
- [Changing the database schema](#changing-the-database-schema)
- [Changing the command menu, the guide, and the ready-made classes](#changing-the-command-menu-the-guide-and-the-ready-made-classes)
- [Trying card payments](#trying-card-payments)
- [Measuring how well the AI fills in notes](#measuring-how-well-the-ai-fills-in-notes)

## Addresses on your machine

Notes runs at `http://localhost:5173`, Account at `http://account.localhost:5173`, Drive at `http://drive.localhost:5173`, and Admin at `http://admin.localhost:5173`. All of them come from the same development server, which passes API requests from Admin to the [admin server](architecture.md#the-admin-server) and the others to the API. Chrome, Edge, and Firefox send every name under `localhost` to your own machine. If your browser cannot open `account.localhost`, add this line to `/etc/hosts`:

```
127.0.0.1 account.localhost drive.localhost admin.localhost
```

Open Notes at `localhost`, not at `127.0.0.1`. The server answers only at the addresses in `NOTES_URL`, `ACCOUNT_URL`, and `DRIVE_URL`, and at any other address it sends you to Notes.

Pages of Account are in `account/web`, pages of Drive in `drive/web`, pages of Admin in `admin/web`, and what all of them use is in `shared/web`. Only pages of Account load Firebase. `app/pages` builds the pages of every product, because they are sent from one image.

## AI on your machine

A stand-in that never connects to the outside answers AI requests, so they cost nothing. Words in your question choose what it does:

| Write this in the question                  | The stand-in shows                              |
| ------------------------------------------- | ----------------------------------------------- |
| `長く` ("at length")                        | A long answer                                   |
| `失敗` ("fail")                             | A failure                                       |
| `検索` ("search")                           | An answer that searched the web                 |
| `読んで` ("read this"), together with a URL | An answer that read an article                  |
| `メール` ("email"), in agent instructions   | A warning that the agent cannot do what you ask |

An agent run by the stand-in creates one note, or fills in the empty properties of the note that was added. To try [tidying notes automatically](../notes/docs/ai.md#tidying-notes-automatically), set `AI_TIDYING=on` in `app/.env`. The stand-in picks a type whose name is in the text and reads properties written like `著者は宮沢賢治。` ("The author is Kenji Miyazawa."). To use the real Claude, see `AI_PROVIDER` in `app/.env.example`.

For a recording, the stand-in does not listen to the file. It always hears the same short conversation and writes the same minutes. Images and recordings are kept in `FILES_DIR`.

## Upgrading Lexical and Yjs

`@lexical/y` and `@y/y` are experimental releases. Always pin their versions as a set, and run these tests before you upgrade:

```sh
CONVERGENCE_RUNS=1000 pnpm --filter @brainoid/notes-document test
pnpm --filter @brainoid/app-test test
pnpm build && pnpm test:e2e
```

> [!IMPORTANT]
> Do not upgrade if even one character is lost.

If the new version changes `LAYOUT_VERSION` in `@lexical/y`, also follow the next section.

## Changing the document format

Every saved document carries a format number, `DOCUMENT_FORMAT` in `notes/contract/src/sync.ts`. Follow these steps when you change any of the following:

- The nodes or fields of the text (`notes/document/src/nodes.ts`)
- How types and properties are stored (`notes/document/src/facts.ts`)
- The format that `@lexical/y` writes

1. With the version before the change, create a document that contains links, bold text, a type, and properties. Also create an update written by a page that had this document open. Put both in `notes/document/test/`. The current ones are `layout-3.json` for format 0 and `format-1.json` for format 1.
2. Increase `DOCUMENT_FORMAT` by one.
3. If you changed nodes, fields, or how types and properties are stored, add the conversion from the previous number to `MIGRATIONS` in `notes/document/src/server.ts`. `@lexical/y` converts its own format.
4. In `notes/document/test/format.test.ts`, check that the document from step 1 keeps all of its text and properties, and that an update that was not sent yet still applies.

### What happens when you deploy it

- **Notes** are converted one at a time, the next time someone opens or writes to them. The conversion only adds one update and never rewrites earlier ones, so conversions must never be deleted.
- **Open pages** of the old version ask people to reload once the new version is available. Changes that were not sent yet stay in the browser and are sent after the reload.
- **Old servers** neither read nor write converted notes.

> [!WARNING]
> If you roll back to the previous version, notes that were already converted cannot be opened until you deploy the new version again.

History keeps earlier versions as Markdown with the values of types and properties, so it stays readable after a format change.

## Changing the database schema

1. Edit `schema.ts` in the `core` of the product that owns the table. Only that product reads and writes it. Others call the functions in `index.ts` of that `core`, and `pnpm lint` fails if they import the table.
2. Run `pnpm db:generate` to create a migration in `app/migrations`. All products share one database, so their migrations are in one place and run in one order. Read the migration before you commit it.

Migrations run while the previous version of the API is still serving requests. To remove or rename a column, first release a version that no longer uses it, and change the column in the version after that.

## Changing the command menu, the guide, and the ready-made classes

- The menu that opens with `/` is in `notes/web/src/editor/command-menu.tsx`.
- The guide note that every new project starts with is in `notes/core/src/projects/guide.ts`.
- The classes that are ready to use, such as "Book", are in `notes/contract/src/preset-classes.ts`. A change applies only to classes that are added afterwards. The table in [Notes](../notes/docs/notes.md#classes) lists them too.
- The languages that code blocks can be colored in are registered in `notes/web/src/parts/highlighter.ts`. The names to choose from are in `code-tokens.ts` in the same directory.

## Trying card payments

The tests never talk to Stripe. They use a stand-in that behaves like it (`app/test/stripe-stand-in.ts`). When you change what the code asks of Stripe, change the stand-in to match, and try the real thing in a sandbox too.

1. [Accept card payments](setup-google-cloud.md#accept-card-payments) in `dev` first. This creates the products and the portal in your sandbox.
2. In the same sandbox, create another service key for your machine. In `app/.env`, write it as `STRIPE_SECRET_KEY`, and the `portal` of `dev` as `STRIPE_PORTAL`.
3. Forward messages with the [Stripe CLI](https://docs.stripe.com/stripe-cli), and write the `whsec_...` that it prints as `STRIPE_WEBHOOK_SECRET`:

   ```sh
   stripe listen --events v1.customer.subscription.created,v1.customer.subscription.updated,v1.customer.subscription.deleted,v1.checkout.session.completed \
     --forward-to http://account.localhost:5173/api/account/payments/events
   ```

## Measuring how well the AI fills in notes

`notes/core/src/ai/tidying.ts` reads a note and picks a type, property values, and topics from it. Ordinary tests replace the AI with a stand-in, so they cannot tell whether the answers are right. To measure that with a real model, run the 66 sample notes in `notes/worker/eval/tidying/samples.ts`. One run with Haiku costs about $0.03.

```sh
gcloud auth application-default login
AI_PROVIDER=google-cloud AI_PROJECT_ID=<project-id> pnpm --filter @brainoid/notes-worker eval:tidying --model claude-haiku-5-5
```

If your Google Cloud project has no quota for Claude, connect to Anthropic instead. Sign in to the Claude Console with `ant auth login` ([Claude documentation](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)), leave out the two `AI_` variables, and add `--via anthropic`.

Use the same model and effort as `AI_TIDY_MODEL` and `AI_TIDY_EFFORT` in `notes/worker/src/env.ts`. The answers differ a little each time, so add `--times 3` to read every sample three times. The result lists every wrong or missing value, then the share of filled values that are right. Keep this share at 95% or higher. Measure again before you change the model, the amount of thinking (`--effort`), or the instructions. When you improve the instructions, look only at the mistakes in `SAMPLES`. `CHECKS` holds notes that the instructions were never adjusted to, so its share shows how well they work on new notes. When you find a mistake in real use, add a made-up note with the same problem to `SAMPLES`. Never add a real note, because this repository is public.
