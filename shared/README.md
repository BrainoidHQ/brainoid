# Shared code

What several Brainoid products have in common.

| Path       | Contents                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------- |
| `contract` | Types that the server and every product share: errors, settings, terms, and the registered person                   |
| `server`   | Connecting to the database, errors, alarms, notifications between servers, and reading pages on the internet safely |
| `web`      | Starting a page, knowing who is signed in, requests to the API, and common parts, colors, and styles                |

Nothing here imports code from a product. Put something here only when more than one product uses it and it belongs to none of them. What belongs to a product stays there, and its `core` shows it to the others.
