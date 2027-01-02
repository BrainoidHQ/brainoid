# Brainoid Admin

The pages for the people who run Brainoid: suspending people, adding to balances, coupons, stopping public notes, and stopping parts of the service in an emergency. The admin pages of every product belong here, so that there is only one place to protect and to look.

| Path  | Contents                                                                     |
| ----- | ---------------------------------------------------------------------------- |
| `web` | The pages, grouped by product. They share their look with the other products |

Admin has an address and a server of its own. Its server is `admin-server.ts` in [`notes/apps/api`](../notes/apps/api/), and [`notes/apps/web`](../notes/apps/web/) builds its pages together with those of Notes and Account. Nothing here imports code from `notes/`.

Two checks protect it, and every request must pass both. Identity-Aware Proxy, in front of the server, lets in only the Google accounts listed in `admin_emails`. The server then verifies the signature that the proxy adds, and checks `ADMIN_EMAILS` again. [The admin server](../notes/docs/architecture.md#the-admin-server) explains why, and [Admin site](../notes/docs/administration.md#admin-site) how to use it.

To add the admin pages of a product, add a route under `/api/<product>/` to `createAdminApp` in `notes/apps/api/src/http/admin.ts`, a page under `/<product>/` in `web/src/pages`, and a link on `home.tsx`.

To run it on your machine, follow [Getting started](../notes/README.md#getting-started) in Brainoid Notes and open `http://admin.localhost:5173`.
