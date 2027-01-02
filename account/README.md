# Brainoid Account

The account that people use for every Brainoid product: signing in, the apps that may read on a person's behalf, the balance that pays for AI, and the paid plan, Brainoid Plus.

| Path   | Contents                                                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core` | Logins, connected apps, the AI balance, Brainoid Plus, coupons, and card payments, with their tables in the `account` schema. The server calls only these functions |
| `web`  | The pages: signing in, profile, devices, connected apps, Brainoid Plus, the AI balance, coupons, and deleting the account                                           |

Account has an address of its own, but for now the server in [`notes/apps/api`](../notes/apps/api/) runs it, and [`notes/apps/web`](../notes/apps/web/) builds its pages together with those of Notes. The pages for managing people and coupons are in [`admin`](../admin/). Nothing here imports code from `notes/`, so it can move to a server of its own later. [Products and signing in](../notes/docs/architecture.md#products-and-signing-in) explains how the products share one login, [Reading notes from other AI apps](../notes/docs/outside-ai.md#how-it-works) how an app gets a permission, and [Administration](../notes/docs/administration.md#ai-balances) how the balance, Brainoid Plus, card payments, and coupons work.

To run it on your machine, follow [Getting started](../notes/README.md#getting-started) in Brainoid Notes.
