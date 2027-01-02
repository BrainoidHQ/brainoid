# Brainoid Account

The account that people use for every Brainoid product: signing in, the apps that may read on a person's behalf, the balance that pays for AI, and the paid plan, Brainoid Plus.

| Path       | Contents                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `contract` | Types and validation shared by the server and the pages                                                                                                                                                                        |
| `core`     | People, logins, connected apps, the AI balance, Brainoid Plus, coupons, and card payments, with their tables. Also what protects every product: limits for each person, suspending a person, and stopping parts of the service |
| `api`      | The entrance of the server: signing in, the account page, deleting an account, and messages from Stripe                                                                                                                        |
| `web`      | The pages: signing in, profile, devices, connected apps, Brainoid Plus, the AI balance, coupons, and deleting the account                                                                                                      |
| `test`     | Tests of the server and in a browser                                                                                                                                                                                           |
| `infra`    | The script that sets up card payments                                                                                                                                                                                          |

Every other product uses Account, and Account uses none of them. Where deleting an account or showing what the balance was spent on needs another product, [`app`](../app/) hands the function of that product to Account.

[Products and signing in](../docs/architecture.md#products-and-signing-in) explains how the products share one login, [Reading notes from other AI apps](../notes/docs/outside-ai.md#how-it-works) how an app gets a permission, and [Administration](../docs/administration.md#ai-balances) how the balance, Brainoid Plus, card payments, and coupons work. The pages for managing people and coupons are in [`admin`](../admin/).

To run it on your machine, follow [Getting started](../README.md#getting-started).
