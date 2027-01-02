# Brainoid Drive

Where the images and recordings of Brainoid products are kept, and the pages to find them by how they look.

| Path   | Contents                                                                                             |
| ------ | ---------------------------------------------------------------------------------------------------- |
| `core` | Keeping, listing, and deleting files in Cloud Storage, with the table of files in the `drive` schema |
| `web`  | The pages: the list, one file, adding images, and the trash. Notes uses its code for sending images  |

Drive has an address of its own, but for now the server in [`notes/apps/api`](../notes/apps/api/) runs it, and [`notes/apps/web`](../notes/apps/web/) builds its pages together with those of Notes. Nothing here imports code from `notes/`, so it can move to a server of its own later. [Files](../notes/docs/architecture.md#files) explains how files are sent, kept, and deleted, and who may open them.

To run it on your machine, follow [Getting started](../notes/README.md#getting-started) in Brainoid Notes and open `http://drive.localhost:5173`.

## What people can do

- **See every file they may open**, from all of their projects, as small pictures from the newest. They can show only images or only recordings, and only one month.
- **Follow a file to the notes that show it.** There are no folders. "Not connected" (`つながっていない`) lists the files that no note shows.
- **Add images directly**, with the button, by dropping them, or by pasting them. An image goes into one project, and the members of that project can see it. Drive asks for the project only if the person is in more than one. To show the image in a note of that project, open it, choose "Copy to paste into a note" (`ノートに貼るためにコピー`), and paste.
- **Move images to the trash, and back, many at a time.** The person who added an image and the owners of its project can do so. If a note shows the image, Drive asks first, because it disappears from the note too. Images in the trash are deleted after 30 days, or at once with "Empty the trash" (`ごみ箱を空にする`), which deletes only the images of the person who chooses it.
- **Listen to recordings, and open their notes.** A recording is deleted in its note, and does not go to the trash.
- **See how much space they use.** [Storage](../notes/docs/notes.md#storage) explains the limit.
