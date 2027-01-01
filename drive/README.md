# Brainoid Drive

Where the files of Brainoid products are kept. At the moment, these are the images and recordings in Brainoid Notes. Drive has no pages of its own yet.

| Path   | Contents                                                                                             |
| ------ | ---------------------------------------------------------------------------------------------------- |
| `core` | Keeping, listing, and deleting files in Cloud Storage, with the table of files in the `drive` schema |

Drive knows nothing about notes: a product stores only the number of a file, and decides who may open it. Nothing here imports code from `notes/`. [Files](../notes/docs/architecture.md#files) explains how files are sent, kept, and deleted.
