# Architecture

This document explains how Brainoid Notes saves, syncs, and searches text.

## How text is saved

1. The web app stores each change in the browser (IndexedDB) and then sends it to the sync server. If the page closes before the change is stored, the change goes to localStorage and is restored the next time the page opens.
2. If the writer is still a member of the project, the sync server saves the update in the database. Once it is saved, the server replies to the sender and sends the update to everyone else, in the order of its sequence number.
3. When the reply arrives, the web app deletes its stored copy. If no reply arrives, it reconnects and sends the update again. Receiving the same update twice does not duplicate anything.
4. About two seconds after the last change, the server rebuilds what is derived from the text and properties: the excerpt and image in the list, links, properties, the search index, history, and Markdown.

Wherever this stops, the text survives in step 1 or step 2. The results of step 4 are copies that can be rebuilt from the text at any time. If step 4 fails, a check that runs every minute catches up.

## Sync servers

You can run any number of sync servers side by side. They talk to each other through `LISTEN` and `NOTIFY` in PostgreSQL. Only `apps/api/src/bus.ts` knows about this.

## Search

The search index (`note_search`) splits text into pairs of characters. A search narrows down the candidates with the index and then checks them against the text. It uses no PostgreSQL extensions.

If you change how `apps/api/src/notes/folding.ts` normalizes characters, add a migration that empties `note_search`. The sync server rebuilds the index of every note when it starts.
