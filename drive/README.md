# Brainoid Drive

Where the images and recordings of Brainoid products are kept, and the pages to find them by how they look.

| Path       | Contents                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| `contract` | Types and validation shared by the server and the pages                                                 |
| `core`     | Keeping, listing, and deleting files in Cloud Storage, with the table of files in the `drive` schema    |
| `api`      | The entrance of the server. It decides which files a person may see, and finds the notes that show them |
| `web`      | The pages: the list, one file, adding images, and the trash. Notes uses its code for sending images     |
| `test`     | Tests of the server and in a browser                                                                    |
| `infra`    | The buckets for images and recordings in Google Cloud                                                   |

`core` knows nothing about notes, so that other products can keep files here too. [Files](../docs/architecture.md#files) explains how files are sent, kept, and deleted, and who may open them.

To run it on your machine, follow [Getting started](../README.md#getting-started) and open `http://drive.localhost:5173`.

## What people can do

- **See every file they may open**, from all of their projects, as small pictures from the newest. They can show only images or only recordings, and only one month.
- **See one project at a time.** The heading of the list is a menu of their projects, and the address keeps the choice (`?project=<name in the URL>`). While files of several projects are listed together, each one carries the name of its project. There is no page just for choosing a project. Making projects and inviting people happen in Notes.
- **Follow a file to the notes that show it.** There are no folders. "Unused" (`未使用`) lists the files that no note shows.
- **Add images directly**, with the button, by dropping them, or by pasting them. An image goes into one project, and the members of that project can see it. While one project is shown, the image goes into it. Otherwise Drive asks for the project, unless the person is in only one. To show the image in a note of that project, open it, choose "Copy to paste into a note" (`ノートに貼り付け用にコピー`), and paste.
- **Move images to the trash, and back, many at a time.** The person who added an image and the owners of its project can do so. If a note shows the image, Drive asks first, because it disappears from the note too. Images in the trash are deleted after 30 days, or at once with "Empty the trash" (`ごみ箱を空にする`), which deletes only the images of the person who chooses it. That button works on all projects together, so it is not there while one project is shown.
- **Listen to recordings, and open their notes.** A recording is deleted in its note, and does not go to the trash.
- **See how much space they use.** [Storage](../notes/docs/notes.md#storage) explains the limit.
