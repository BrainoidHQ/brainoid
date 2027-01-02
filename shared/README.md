# Shared code

What several Brainoid products have in common.

| Path       | Contents                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| `contract` | Types that the server and every product share: errors, settings, terms, and the registered person    |
| `server`   | Reading pages on the internet without reaching the private network                                   |
| `web`      | Starting a page, knowing who is signed in, requests to the API, and common parts, colors, and styles |

Nothing here imports code from a product, except the types for signing in from [`account/core`](../account/). Put something here only when more than one product uses it. What a single product uses stays with that product.
