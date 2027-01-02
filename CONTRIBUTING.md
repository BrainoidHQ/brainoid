# Contributing to Brainoid

Thank you for your interest in Brainoid. This guide covers the whole repository. [Getting started](README.md#getting-started) explains how to run it on your machine.

- [Reporting problems](#reporting-problems)
- [Proposing a change](#proposing-a-change)
- [Signing off your commits](#signing-off-your-commits)
- [Commit messages](#commit-messages)
- [Documentation](#documentation)
- [Boundaries between products](#boundaries-between-products)
- [Adding a product](#adding-a-product)

## Reporting problems

Open an issue that says what you did, what you expected, and what happened. Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Proposing a change

1. For anything larger than a small fix, open an issue first, so that the approach is agreed before you write the code.
2. Make the change, and add tests for it. Keep to the [boundaries between products](#boundaries-between-products).
3. Run the checks listed under [Commands](README.md#commands).
4. [Sign off your commits](#signing-off-your-commits).
5. Open a pull request against `main`. CI runs the same checks.

Contributions are licensed under the [AGPL-3.0](LICENSE), like the rest of the project.

## Signing off your commits

Every commit in a pull request from a fork must be signed off. By signing off, you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/): in short, that you wrote the change or have the right to submit it under the license of this project. There is no contributor license agreement to sign.

Add the sign-off with `-s` when you commit:

```sh
git commit -s
```

This adds a line with your name and email address to the end of the commit message. The address must be the one the commit was made with, and it stays public in the history. If you want to keep your own address private, use the [`noreply` address from GitHub](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address).

```text
Signed-off-by: Your Name <you@example.com>
```

If you forgot, add it to the commits of your branch and push again. Replace `3` with the number of commits:

```sh
git rebase --signoff HEAD~3
git push --force-with-lease
```

The check named `dco` looks for this line. It skips merge commits.

## Commit messages

Write commit messages in English and follow [Conventional Commits](https://www.conventionalcommits.org/). Use the product as the scope, or `app`, `shared`, or `infra` for what belongs to all of them:

```text
feat(notes): show cover images in the note list
```

Add `!` after the scope when a change needs action from the people who run the product, such as a new setting.

## Documentation

- Write documentation in English. Code comments and the user interface are currently in Japanese.
- Describe what Brainoid does in its own terms, without comparing it with other products. Name another product only when readers need it to run or use Brainoid.
- Use placeholders such as `<project-id>` and `you@example.com`. This repository is public, so never commit real email addresses, project numbers, or URLs of private environments. The logs of GitHub Actions are public too: put such values in secrets, not in variables, and do not print them.

## Boundaries between products

Every product has the same directories, and [Project structure](README.md#project-structure) describes each of them. The products run in one server for now, but the code is divided so that a product can move to a server of its own later.

| Code in                        | May use                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| `contract/`                    | The `contract/` of products below it, and `shared/contract`                              |
| `core/`                        | The `core/` and `contract/` of products below it, and `shared/`                          |
| `api/`, `sync/`, and `worker/` | The `core/` and `contract/` of every product, and `shared/`. Never another one of these  |
| `web/`                         | The `contract/` of every product, what the `web/` of other products shows, and `shared/` |
| `app/`                         | Everything                                                                               |

The products are in this order, from top to bottom: Admin, Notes, Drive, Account. So Notes uses Account to pay for AI, and Account knows nothing about notes. Where a product needs something from one above it, `app/` hands it a function.

- **Use another product only through its `index.ts`.** Everything else is private, and importing it fails.
- **Only the product that owns a table reads and writes it.** Others call its functions. They can do so in the same transaction.
- **Only what several products use and none of them owns goes into `shared/`**, such as buttons, error messages, and the code that reads pages on the internet safely.
- **Pages for the people who run the service go into [`admin/`](admin/README.md)**, whichever product they are about.

`pnpm lint` checks the order, and `pnpm typecheck` fails when something private is imported. The rules are in `.github/check-boundaries.mjs`. Tests may look at everything.

All products share one workspace and one `pnpm-lock.yaml` at the top of the repository.

## Adding a product

1. Create a directory with the same structure as the others, and add it to `pnpm-workspace.yaml`. Name each package after its place: `notes/core` is `@brainoid/notes-core`.
2. Write its place in the order into `ORDER` in `.github/check-boundaries.mjs`.
3. Connect it in `app/`: its API and its address in `src/parts/site.ts`, its tables in `drizzle.config.ts`, and its page in `pages/`.
4. Copy a workflow such as `.github/workflows/drive-ci.yml`, change the name of the product in it, and call it from `deploy.yml`. CI fails if you forget one of them. Then add its checks to the required checks in the settings of the repository.
5. If it needs something of its own in Google Cloud, put it in its `infra/` and add it to `infra/modules/environment/products.tf`.

### Names

| What                       | Name                                                                    | Example                               |
| -------------------------- | ----------------------------------------------------------------------- | ------------------------------------- |
| Packages                   | `@brainoid/<product>-<directory>`                                       | `@brainoid/notes-core`                |
| Checks of a product        | `<product>-ci.yml`                                                      | `notes-ci.yml`                        |
| Workflows for all products | What they do                                                            | `deploy.yml`                          |
| GitHub environments        | The environment. Changing the infrastructure needs approval in `-infra` | `dev`, `dev-infra`                    |
| Names in Google Cloud      | `brainoid-<product>-…`, or `brainoid-…` if all products use it          | `brainoid-notes-sync`, `brainoid-app` |

### Google Cloud

- Settings that exist only once in a project, such as sign-in, belong in [`infra/sign-in`](infra/README.md#sign-in).
- Grant permissions only on the servers, files, and databases that need them. Grant a permission on the whole project only when it cannot be narrowed, such as the permission to call AI models.
- Everyone who signs in can reach every product, so each product must check for itself whether a person may use it.

### Running workflows only when they are needed

All products share one image, so a change to one of them can break another. Every product is therefore checked for every change, except when only documents change. The products are checked side by side, which keeps it fast.

Do not limit pull request checks with `on.pull_request.paths`. When a pull request changes only other files, a check limited that way stays pending, and the pull request cannot be merged.
