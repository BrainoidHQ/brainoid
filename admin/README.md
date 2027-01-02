# Brainoid Admin

The pages for the people who run Brainoid: suspending people, adding to balances, coupons, stopping public notes, and stopping parts of the service in an emergency. The admin pages of every product belong here, so that there is only one place to protect and to look.

| Path       | Contents                                                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `contract` | Types and validation shared by the server and the pages                                                                                |
| `api`      | The entrance of its server. It checks who is asking, and calls the `core` of the product that a page is about. It has no tables itself |
| `web`      | The pages, grouped by product. They share their look with the other products                                                           |
| `test`     | Tests of the server and in a browser                                                                                                   |
| `infra`    | Its server in Google Cloud, and what protects it                                                                                       |

Admin has an address and a server of its own, which [`app/src/admin-server.ts`](../app/src/admin-server.ts) starts.

Two checks protect it, and every request must pass both. Identity-Aware Proxy, in front of the server, lets in only the Google accounts listed in `admin_emails`. The server then verifies the signature that the proxy adds, and checks `ADMIN_EMAILS` again. [The admin server](../docs/architecture.md#the-admin-server) explains why, and [Admin site](../docs/administration.md#admin-site) how to use it.

To add the admin pages of a product, add a route under `/api/<product>/` to `createAdminApp` in `api/src/app.ts`, a page under `/<product>/` in `web/src/pages`, and a link on `home.tsx`.

To run it on your machine, follow [Getting started](../README.md#getting-started) and open `http://admin.localhost:5173`.
