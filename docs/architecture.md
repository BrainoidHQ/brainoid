# Architecture

This document explains how Brainoid Notes saves, syncs, and searches text, how people stay signed in, and how the server checks who may change what. Paths that start with `account/` or `drive/` are from the top of the repository. All others are in `notes/`.

## How text is saved

1. The web app stores each change in the browser (IndexedDB) and then sends it to the sync server. If the page closes before the change is stored, the change goes to localStorage and is restored the next time the page opens.
2. If the writer is still a member of the project, the sync server saves the update in the database. Once it is saved, the server replies to the sender and sends the update to everyone else, in the order of its sequence number.
3. When the reply arrives, the web app deletes its stored copy. If no reply arrives, it reconnects and sends the update again. Receiving the same update twice does not duplicate anything.
4. About two seconds after the last change, the server rebuilds what is derived from the text and properties: the excerpt and image in the list, links, properties, the search index, history, and Markdown.

Wherever this stops, the text survives in step 1 or step 2. The results of step 4 are copies that can be rebuilt from the text at any time. If step 4 fails, a check that runs every minute catches up.

## Sync servers

You can run any number of sync servers side by side. They talk to each other through `LISTEN` and `NOTIFY` in PostgreSQL. Only `apps/api/src/bus.ts` knows about this.

An open page keeps receiving text, so the sync server also stops pages that may no longer read it:

- **A removed or suspended person is disconnected at once.** The server that made the change notifies every sync server, and each one checks its open pages again. While that check runs, no text is sent.
- **While these notifications are interrupted, access is checked before each delivery.** After reconnecting, the server checks every open page before it sends the text that it missed.
- **A connection ends at once when its login ends**, whether the person signs out, signs that device out on the account page, or deletes the account. An open connection also checks its login every hour.

## Products and signing in

Brainoid Notes, Brainoid Account, and Brainoid Drive look like separate products, each with its own address, but one server answers for all of them. It looks at the address of each request (`APP_URL`, `ACCOUNT_URL`, or `DRIVE_URL`) and decides which product it is (`apps/api/src/http/places.ts`). Each product gets only its own pages and API: notes cannot be read at the address of Account or Drive, files can be listed and moved to the trash only at the address of Drive, and devices, connected apps, the profile, and account deletion can be reached only at the address of Account. An address that belongs to no product answers only the health checks. Brainoid Admin is the exception: it has [a server of its own](#the-admin-server).

People sign in only at Account. It is the only page that loads Firebase Authentication, and it keeps nothing from it. This is how someone signs in to Notes, and Drive works in the same way:

1. Notes keeps a secret in a cookie and sends the browser to Account with a challenge made from it.
2. If the browser is not signed in to Account yet, the person signs in with Google or GitHub. The server checks that result once and then adds a row to `account.logins`, one for each browser.
3. Account sends the browser back to Notes with a pass. A pass works once, for 60 seconds, and only together with the secret from step 1, so a stolen pass is useless.
4. Notes exchanges the pass for a cookie of its own.

The cookies contain random characters, and the database keeps only hashes of them. Scripts on the page cannot read them, and each one works only at the address of its product. Ending a login ends it for every product at once.

- **A login lasts while it is used**, for up to a year, and ends after 90 days without use. People who sign in but never register are forgotten after a day.
- **A change must come from a page of the same product.** The server checks where a request comes from, and the page names the person it was opened for. If someone else signs in from another tab, requests from the old page are refused.
- **The sync server has an address of its own**, where the cookie does not arrive. The page asks the API for a pass and shows it when it connects.
- **Apps of other companies never get a login.** When a person connects an AI app, Account gives it a permission that only reads notes. [Reading notes from other AI apps](outside-ai.md#how-it-works) explains it.
- **Some actions need a fresh sign-in.** Deleting the account and changing the ways to sign in ask the person to sign in again.

To add a product, add its name to `PRODUCTS` in `account/core/src/login/contract.ts` and give it an address. The code for signing in is in `account/core/src/login` and `apps/api/src/http/login.ts`.

## The admin server

Brainoid Admin runs on a separate server (`apps/api/src/admin-server.ts`), built from the same code and using the same database. Identity-Aware Proxy protects a whole server, and the server of Notes must stay open to everyone, so the two cannot be one. No other server has routes for administrators.

- **The proxy decides who gets in.** Only the proxy may call the server, and it lets in only the Google accounts in `admin_emails`. Everyone else sees a page from Google, not from Brainoid.
- **The server does not rely on the proxy alone.** Each request carries a header that the proxy signed. The server verifies the signature and checks that it was made for this server (`IAP_AUDIENCE`), before it answers with anything, including the files of the pages (`apps/api/src/auth/iap.ts`). In production it does not start without `IAP_AUDIENCE`.
- **The address in the signature must be in `ADMIN_EMAILS`** and belong to a person who is registered and not suspended.
- **Requests must come from a page of Admin.** The sign-in of the proxy is a cookie, which the browser would also send when another site makes the request.
- **It can do less.** The server cannot call AI or read images and recordings.

On your machine there is no proxy. The server then listens only on `127.0.0.1` and acts as the first person in `ADMIN_EMAILS`.

## Who may change what

Checking access once, when a request arrives, is not enough. The request may wait for another one, and the person may be removed in the meantime. So every change checks access again in the transaction that makes it, and holds it until the change is saved (`apps/api/src/projects/access.ts`):

- **Changes made by a person** go through `withAccess`. Actions for owners check the role that it returns.
- **Changes made by AI** go through `holdRun`. The person who asked must still be a member, and for an agent, the person who approved it must still be an owner.
- **Changes to a project or its members** go through `lockProject`, which waits for the changes above to finish.

Always lock in the same order: the person, the project, the membership, and then notes. Reads that take long check access again before they answer.

## Tasks

Open checklist lines are copied to `note_tasks` together with the other derived data. A request to check a task names the line by a hash of its text and its place among the lines with the same text (`apps/api/src/notes/task-lines.ts`), not by its line number. If someone adds a line above it in the meantime, the right line is still checked. If someone rewrites the line itself, the request fails and nothing changes.

If you change which lines are collected or what is stored about them, add a migration that sets `note_search.tasks_seq` to -1. The sync server collects the tasks of every note again when it starts.

## Files

Images and recordings are kept in Cloud Storage by `drive/core`, and listed in the table `drive.files`. The package knows nothing about notes. Notes stores only the number of a file and calls the functions of the package. There are no foreign keys between the two, so the files can move to a server of their own later. The API joins the two: for the pages of Drive, it decides which files a person may see, and finds the notes that show them (`apps/api/src/files/files.ts`).

- **The browser exchanges files directly with Cloud Storage** through signed URLs that expire. An upload accepts only the announced size, and a file that has arrived cannot be replaced.
- **Deleting works in two steps.** The row is marked in the same transaction as the change that makes the file unnecessary. The file is then deleted from Cloud Storage, and the row goes last. If this stops partway, the daily cleanup (`jobs/purge.ts`) finishes it, so no file is left behind without a row.
- **The buckets keep no copies of deleted files.** Soft delete and versioning are off. The trash for images is a date in `drive.files`, and the daily cleanup empties it after 30 days.
- **Recordings and images have separate buckets**, so that only the servers that need them can read them.
- **Everything a person keeps counts toward one limit.** `Drive.start` adds up the sizes while it holds a lock for that person, so two uploads at the same time cannot pass the limit together. Uploads that have not finished and the trash count too.
- **The text of a note holds only the number of an image**, as `![description](/files/<number>)`. The browser asks the API for the images it shows, and the API checks that the person is a member of the project that holds them before it signs a URL (`apps/api/src/files/files.ts`). Without sign-in, the API itself sends the smaller copy, and only while a public note shows it (`apps/api/src/notes/public.ts`).
- **The browser makes the smaller copies** (`drive/web/src/shrink.ts`): one for notes, and a square one of 400 pixels for the list in Drive. No server opens an image that someone sent. Images that were added before Drive had its own pages have no square copy, and the list shows the one for notes.
- **Uploads that never finished** are removed by the daily cleanup.

On your machine, `FILES_DIR` replaces Cloud Storage with a folder.

If you add a database schema, add it to `SCHEMAS` in `apps/api/src/db/migrate.ts` too. Otherwise, the API and the worker cannot use its tables in production.

## Search

The search index (`note_search`) splits text into pairs of characters. A search narrows down the candidates with the index and then checks them against the text. It uses no PostgreSQL extensions.

If you change how `apps/api/src/notes/folding.ts` normalizes characters, add a migration that empties `note_search`. The sync server rebuilds the index of every note when it starts.
