# App

Puts the Brainoid products together and runs them. Nothing here decides what a product does: it connects the products, and starts them.

| Path           | Contents                                                                                                                                                              |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src`          | One file for each program: the server for the pages and the API, the admin server, the sync server, the AI server, the changes to the database, and the daily cleanup |
| `src/parts`    | What these programs have in common: the settings they read, and how the products are connected to each other                                                          |
| `pages`        | The build of the pages of every product, with one HTML file for each                                                                                                  |
| `migrations`   | The changes to the database. All products share one database, so their changes run in one order                                                                       |
| `test`         | The tools that the tests of every product use, and the tests that concern all of them                                                                                 |
| `Dockerfile`   | The one image that every server runs. Build it at the top of the repository: `docker build --file app/Dockerfile .`                                                   |
| `compose.yaml` | The database on your machine                                                                                                                                          |
| `.env.example` | The settings on your machine. Copy it to `app/.env`                                                                                                                   |

One server answers for Notes, Account, and Drive, because every server costs money even while few people use it. To move a product to a server of its own later, add a file to `src` that starts only that product, and its server to the `infra` of the product. The code of the product does not have to move.
