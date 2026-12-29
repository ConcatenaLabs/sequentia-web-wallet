# Working in this repository

For everyone who changes this code, people and AI agents alike.

- **Everything the wallet says is mapped in [docs/MESSAGES.md](docs/MESSAGES.md)**: errors, notices,
  popups, questions, reminders, statuses. A change that adds, rewords, moves or removes a message, or
  changes when, where or how long it shows or whether it asks for an answer, updates that page **in the
  same pull request**. Then run `node --expose-internals tooling/messages-index.mjs`, which rewrites
  `docs/MESSAGES_INDEX.md`. `messages.test.mjs` fails when either is out of date.
- An error is written for someone who does not know the wallet's internals, and keeps its technical
  cause under "Technical details" for whoever fixes it (`error-details.js`; the rules are at the end of
  `docs/MESSAGES.md`).
- User mode's words are shared with the other wallets: [docs/DEFAULT_MODE.md](docs/DEFAULT_MODE.md) comes first.
- Tests: `node --test`. README, "Run and test", says which need a built `pkg/`.
