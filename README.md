# Brainoid

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

Brainoid is a family of open source products, developed together in one repository.

| Directory         | Product                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [`notes`](notes/) | **Brainoid Notes**: a lightweight knowledge base designed so that your text is never lost, with AI writing in the same notes |

## Getting started

Each product runs, tests, and deploys from its own directory, with its own tools and dependency versions. Settings in Google Cloud that the products share, such as sign-in, are in [`infra`](infra/). To run a product on your machine, follow its `README.md`:

- [Brainoid Notes](notes/README.md#getting-started)

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to propose a change, and how to add a product to this repository.

## Security

Please do not report vulnerabilities in public issues. [SECURITY.md](SECURITY.md) explains how to report them privately.

## License

Brainoid is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, you must offer its source code to the people who use it.

Copyright (C) 2026 The Brainoid Authors
