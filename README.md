# Brainoid

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

Brainoid is a family of open source products, developed together in one repository.

| Directory             | Product                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [`notes`](notes/)     | **Brainoid Notes**: a lightweight knowledge base designed so that your text is never lost, with AI writing in the same notes |
| [`account`](account/) | **Brainoid Account**: signing in, connected apps, and the AI balance, for every product                                      |
| [`admin`](admin/)     | **Brainoid Admin**: the pages for the people who run the service, for every product                                          |
| [`drive`](drive/)     | **Brainoid Drive**: where images and recordings are kept. It has no pages of its own yet                                     |

## Getting started

The products look separate, but for now one server in [`notes/apps/api`](notes/apps/api/) runs all of them. Only Brainoid Admin has a server of its own, built from the same code. All products share one set of tools and dependency versions, and you run every command at the top of the repository. What their pages have in common, such as buttons and error messages, is in [`shared`](shared/), and settings in Google Cloud that they share, such as sign-in, are in [`infra`](infra/).

To run Brainoid on your machine, follow [Getting started](notes/README.md#getting-started) in Brainoid Notes.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to propose a change, and how to add a product to this repository.

## Security

Please do not report vulnerabilities in public issues. [SECURITY.md](SECURITY.md) explains how to report them privately.

## License

Brainoid is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, you must offer its source code to the people who use it.

Copyright (C) 2026 The Brainoid Authors
