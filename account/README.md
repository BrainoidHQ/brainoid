# Brainoid Account

The account that people use for every Brainoid product: signing in, the apps that may read on a person's behalf, and the balance that pays for AI.

| Path   | Contents                                                                                                                     |
| ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `core` | Logins, connected apps, and the AI balance, with their tables in the `account` schema. The server calls only these functions |
| `web`  | The pages: signing in, profile, devices, connected apps, the AI balance, coupons, and deleting the account                   |

Account has an address of its own, but for now the server in [`notes/apps/api`](../notes/apps/api/) runs it, and [`notes/apps/web`](../notes/apps/web/) builds its pages together with those of Notes. The pages for managing people and coupons are in [`admin`](../admin/). Nothing here imports code from `notes/`, so it can move to a server of its own later. [Products and signing in](../notes/docs/architecture.md#products-and-signing-in) explains how the products share one login, [Reading notes from other AI apps](../notes/docs/outside-ai.md#how-it-works) how an app gets a permission, and [AI balances](../notes/docs/administration.md#ai-balances) how the balance works.

To run it on your machine, follow [Getting started](../notes/README.md#getting-started) in Brainoid Notes.
