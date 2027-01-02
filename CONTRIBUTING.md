# Contributing to Brainoid

Thank you for your interest in Brainoid. This guide covers the whole repository. Each product has its own guide to setup and tests, such as [Brainoid Notes](notes/README.md).

- [Reporting problems](#reporting-problems)
- [Proposing a change](#proposing-a-change)
- [Signing off your commits](#signing-off-your-commits)
- [Commit messages](#commit-messages)
- [Documentation](#documentation)
- [Adding a product](#adding-a-product)

## Reporting problems

Open an issue that says what you did, what you expected, and what happened. Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Proposing a change

1. For anything larger than a small fix, open an issue first, so that the approach is agreed before you write the code.
2. Make the change in the directory of one product, and add tests for it.
3. Run the checks of that product. For Brainoid Notes, they are listed under [Commands](notes/README.md#commands).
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

Write commit messages in English and follow [Conventional Commits](https://www.conventionalcommits.org/). Use the product as the scope:

```text
feat(notes): show cover images in the note list
```

Add `!` after the scope when a change needs action from the people who run the product, such as a new setting.

## Documentation

- Write documentation in English. Code comments and the user interface are currently in Japanese.
- Describe what Brainoid does in its own terms, without comparing it with other products. Name another product only when readers need it to run or use Brainoid.
- Use placeholders such as `<project-id>` and `you@example.com`. This repository is public, so never commit real email addresses, project numbers, or URLs of private environments. The logs of GitHub Actions are public too: put such values in secrets, not in variables, and do not print them.

## Adding a product

A product lives in one directory and is run, tested, and deployed from there. GitHub settings are shared by the whole repository, so their names start with the name of the product. The exception is what applies to every product, such as `dco.yml` and `infra-ci.yml`.

| What                               | Where or how                                           | Example for Notes      |
| ---------------------------------- | ------------------------------------------------------ | ---------------------- |
| Code, dependencies, documentation  | The directory of the product                           | `notes/`               |
| GitHub Actions workflows           | `.github/workflows/<product>-*.yml`                    | `notes-ci.yml`         |
| Dependabot entries                 | `.github/dependabot.yml`, one set for each product     | `directory: /notes`    |
| Required checks (the job's `name`) | `<product>-*`                                          | `notes-check`          |
| GitHub environments                | `<product>-dev`, `<product>-staging`, `<product>-prod` | `notes-dev`            |
| Shared GitHub variables            | `<PRODUCT>_*`                                          | `NOTES_DEPLOY_ENABLED` |
| Google Cloud projects              | One for each environment, shared by all products       | `my-brainoid-dev`      |
| Names inside Google Cloud          | Start with `brainoid-<product>`                        | `brainoid-notes-sync`  |

GitHub environments that require approval before an infrastructure change end with `-terraform`, such as `notes-dev-terraform`.

### Sharing a Google Cloud project

Products share Google Cloud projects. Three rules keep one product from breaking another:

- Settings that exist only once in a project, such as sign-in, belong in [`infra/`](infra/README.md), not in the Terraform of a product. Otherwise, one product would delete the settings of the others.
- Grant permissions only on the services and databases of the product. Grant a permission on the whole project only when it cannot be narrowed, such as the permission to call AI models.
- Sign-in is shared, so each product must check for itself whether a signed-in person may use it.

### Running workflows only for the product that changed

Follow the workflows of Notes: `notes-ci.yml`, `notes-terraform.yml`, `notes-deploy.yml`, and `notes-promote.yml`. Do not limit pull request checks with `on.pull_request.paths`. When a pull request changes only another product, a check limited that way stays pending, and the pull request cannot be merged.
