# Reading notes from other AI apps

People can let an AI app of their own, such as Claude or ChatGPT, read the notes of the projects they choose. The app searches the notes and answers with links to them. It connects through the [Model Context Protocol](https://modelcontextprotocol.io/) (MCP), so any app that supports MCP with OAuth can be used.

The user interface is in Japanese. Where it helps, this document gives the label on the screen in parentheses.

- [Connecting an app](#connecting-an-app)
- [What an app can do](#what-an-app-can-do)
- [Who may connect which project](#who-may-connect-which-project)
- [When access ends](#when-access-ends)
- [Remaining risks](#remaining-risks)
- [How it works](#how-it-works)
- [Trying it on your machine](#trying-it-on-your-machine)
- [Troubleshooting](#troubleshooting)

## Connecting an app

1. Open the account page and copy the address under "Connect with external AI" (`外部のAIとの連携`). It is `/mcp` at the address of Notes, such as `https://notes.example.com/mcp`.
2. In the app, add a connector (a remote MCP server) with that address. The app needs no key and no client ID.
3. The app opens a page of Brainoid Account. Choose the projects it may read, and allow it (`許可して連携`).

The page shows who is asking, and that the text the app reads is sent to the company behind it. No project is selected at first.

Connections cost nothing from the [AI balance](../../docs/administration.md#ai-balances), because the other app does the thinking. People pay for that app themselves, and some apps limit connectors by plan.

## What an app can do

It can only read. There is no tool that writes, renames, or deletes anything.

| Tool            | What it returns                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `list_projects` | The projects it may read, with the types of notes in each and the properties those types have                     |
| `search`        | Notes that contain the words, with an excerpt and a link                                                          |
| `fetch`         | The text and properties of one note. Long notes come in parts of 20,000 characters                                |
| `find_links`    | The notes that one note links to, and the notes that link to it, grouped by relation                              |
| `list_notes`    | Notes of a type that meet conditions on their properties, such as books read last year with a rating of 4 or more |

Images and recordings are not returned, only their descriptions in the text. The names `search` and `fetch`, and the form of their answers, follow [what ChatGPT expects](https://developers.openai.com/api/docs/mcp).

The tools are in `notes/api/src/mcp-server.ts`. Their descriptions are instructions to the AI, so treat a change there like a change to a prompt.

## Who may connect which project

- **Owners can connect their projects.** In a shared project, an app also reads what other members wrote and sends it to another company, so the decision belongs to the owners.
- **Owners can let members connect too**, with "Allow all members" (`参加者全員に許可する`) in the project settings. It is off at first.
- **Every member can see which apps read the project**, and who connected them, in the project settings.
- **Turning AI off in a project also stops other AI apps** from reading it.

These rules are checked again each time an app calls, not only when it is connected (`notes/core/src/outside/connecting.ts`).

## When access ends

- **The person disconnects the app** with "Disconnect" (`連携を解除`) on the account page. Its next call is refused. Which projects it may read can be changed there too.
- **The person leaves the project or is removed from it.** The permission is deleted, and it does not come back if they join again.
- **The person is suspended, or deletes their account.**
- **Nobody uses the connection for 90 days**, or a year has passed since it was allowed. The app then asks again.

- **An administrator signs everyone out** in an [emergency](../../docs/administration.md#emergency). An administrator can also stop all apps for a while, which keeps the connections.

Signing out does not end a connection, because apps work while no browser is open.

## Remaining risks

- **What was read has left the service.** Disconnecting an app does not delete what it has already read. The terms of that app apply from then on.
- **Notes can contain instructions.** Someone could write text in a note that tries to make the AI do something. The tools mark the text of notes as data and never as instructions, but an app that ignores this could be misled. Because no tool writes, the notes themselves are safe. If the person also gave that app other tools, such as email, those could be misused.
- **Anyone can call an app "Claude".** An app chooses its own name, so the page shows the address that the permission is sent to. Only for addresses that Brainoid knows does it name the company (`SERVICES` in `account/core/src/connections/clients.ts`). For all others, it says that the name was not checked.

## How it works

Account gives the permission, and Notes answers the calls. Each has its own address, and neither answers for the other.

1. The app calls `/mcp` without a token. The answer names the address of Account (`/.well-known/oauth-protected-resource/mcp`).
2. The app reads what Account supports (`/.well-known/oauth-authorization-server`) and sends the person to `/connect` at Account.
3. When the person allows it, Account adds a row to `account.connections` and sends the browser back to the app with a code. The code works once, for 60 seconds, and only together with the secret that the app kept (PKCE).
4. The app exchanges the code for an access token, which works for an hour, and a refresh token, which changes each time it is used. If an old refresh token comes back after more than two minutes, someone may have copied it, and the connection ends.
5. Each call to `/mcp` looks up the connection, the person, and the projects again. The cookies of the web app are never accepted there.

The database keeps only hashes of codes and tokens. The chosen projects are in `connected_projects`, which belongs to Notes.

- **Apps are not registered in advance.** An app gives the URL of a page that describes it (Client ID Metadata Documents), or registers by itself (Dynamic Client Registration). In the second case, its ID contains its name and addresses, so nothing is stored. Brainoid reads the description page only from public addresses on the internet (`shared/server`).
- **A wrong request never sends the browser anywhere.** The error is shown on the page of Account. Otherwise, a link to Account could be used to lead people to any other site.
- **The permission returns only to an `https://` address or to the same computer** (`http://localhost`). Addresses such as `myapp://` are refused, because any other app could claim them.
- **Apps that call from inside a web page cannot connect.** The server sends no CORS headers, so only servers and programs on a computer can call it.
- **Both versions of MCP work:** `2026-07-28` and the one before it, `2025-11-25`. The server keeps nothing between calls, so any number of servers can answer.

The code is in `account/core/src/connections`, `account/api/src/oauth.ts`, `notes/api/src/mcp.ts`, and `notes/core/src/outside`.

## Trying it on your machine

Apps on the web, such as claude.ai, cannot reach your machine. Use an app that runs on it. Programs other than browsers often cannot open `account.localhost`, so first add the line in [Addresses on your machine](../../docs/development.md#addresses-on-your-machine) to `/etc/hosts`. Then, with Claude Code for example:

```sh
claude mcp add --transport http brainoid http://localhost:5173/mcp
```

Then enter `/mcp` in Claude Code and sign in. The page for the permission opens in your browser.

`notes/test/browser/outside-ai.e2e.ts` goes through the whole flow with the official MCP client.

## Troubleshooting

**The page says `アプリに登録したURLが違います` ("the URL registered in the app is wrong").**
The app must have exactly the address shown on the account page, without a slash at the end.

**The page says `連携しようとしているアプリを確認できませんでした` ("could not check the app").**
The server could not read the page that describes the app. Check that the server can reach the internet, and try again from the app.

**The app says that it can read no projects.**
Look at the connection on the account page. If it shows `アクセスを許可しているプロジェクトはありません` ("no projects allowed"), the person is no longer an owner, or AI was turned off in the project.

**The app stops with 429.**
It called too often. Calls from apps have [limits](../../docs/administration.md#usage-limits) of their own for each person, so the person's own pages are not affected.
