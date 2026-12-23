# Contributing

Thank you for taking the time. The easiest ways to help are an
[issue](https://github.com/donislawdev/MyAiTokens/issues/new/choose) about a wrong price, a missing model, an
error from a real provider, or a text that confused you.

## Before you write code

For anything larger than a small fix, open an issue first, so that we agree on the idea before you spend time
on it. Some things are decided and are not up for a change without a good reason:

- **No libraries at run time.** The app runs on Node.js alone. Every library would get access to the keys and
  the files of the user.
- **No build step.** Node.js runs the TypeScript as it is. The page is plain HTML, CSS and TypeScript.
- **No telemetry**, and no connection to anything other than the providers.
- **No request without a known price** and money set aside for it.

## Setting up

You need Node.js 24.12 or newer, and Edge or Chrome for the checks of the page.

```
npm ci
npm run demo         # the app with made-up answers, no key needed
npm run format       # puts the code into the format of the project
npm run check        # types
npm test             # the tests
npm run check:page   # opens every screen in a real browser
```

The same checks run on Windows, Linux and macOS for every pull request. None of them needs a key, and please
do not add one that does.

GitHub also looks at the spelling, at the workflows, and for code that is known to be dangerous. If one of these
stops your change and you think that it is wrong, say so in the pull request. The words and names that are right
as they are stand in `scripts/lint/typos.toml`.

### What people download

`npm run package` makes the packages for the system it runs on, in `dist/`. It downloads the Node.js that
`packaging/runtime.json` names, checks it, and puts it beside the app. `npm run check:package` then starts the app
from the package, like somebody who has just downloaded it.

- On Windows the installer needs WiX: `dotnet tool install --global wix --version 5.0.2`. Installing, updating and
  removing is tried on GitHub, because it changes the computer.
- On macOS the program that is in the Dock is written in Swift. Its compiler comes with `xcode-select --install`.

How a release is made, signed and checked is described at the top of `packaging/release.ts`.

## How the code is written

- Everything in the repository is in English.
- A test comes with every change of behaviour. Things that take input from a person, a model or a file are
  also tested with random and damaged input (`fuzz` in `test/support/random.ts`). To try much more of it than a
  normal run does, set `FUZZ_SECONDS=20` before `npm test`. GitHub does that every week.
- Texts of the page are in `public/texts/en.ts`, colours in `public/styles/themes.css`, and sizes in
  `public/styles/tokens.css`. Write them for somebody who sees the app for the first time.
- A new component of the page is added to the catalogue in `scripts/catalogue/`.
- [Prettier](https://prettier.io) decides where lines break, so nobody has to talk about it. GitHub checks it.
- Comments say why the code is as it is, not what it does.

Some tests look at the code itself, so that it is still easy to read in many years:

| Test | What it looks at |
| --- | --- |
| `test/shape.test.ts` | How long, how deep and how complicated a function, a file or a class may get |
| `test/structure.test.ts` | Which part of the program may use which other part, and what nobody uses any more |
| `test/tidy.test.ts` | Habits, such as a reason for every error that is ignored, and comments in plain English |
| `test/network.test.ts` | Every place that can reach the network or start a program, and every address the app knows |

When one of them stops you, it is usually time to give a part of the function a name of its own. The lists in these
tests name what was there before the rule. Please make them shorter, not longer. If you think that a limit is wrong,
say so in the pull request.

## Adding a provider

Only `src/providers/` knows providers by name, and a test makes sure of it. A new one needs:

1. A folder in `src/providers/` that fulfils `src/providers/contract.ts`. When its API speaks the Responses
   format, it is mostly a description, like the one of DeepSeek or Grok.
2. A line in `src/providers/registry.ts`.
3. Its models and prices, with a link to the official page and the date you read it. Please do not copy
   prices from memory or from an AI.
4. Its answers in the tests that all providers share, `test/providers.test.ts`.
5. Its addresses in the list of `test/network.test.ts`.

## Licence

By contributing you agree that your work is published under the licence of the project, GPL-3.0-only.
