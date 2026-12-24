# My AI Tokens 🫘 - chat and code with Claude, GPT, Gemini, DeepSeek and Grok through your own API keys, with a limit on what you spend
<p align="center">
  <b>Follow me:</b>
  &nbsp
  <a href="https://discord.gg/bDTu8HX"><img src="https://cdn.simpleicons.org/discord/5865F2" alt="Discord" height="26" align="absmiddle"></a>
  &nbsp
  <a href="https://facebook.com/donislawdev"><img src="https://cdn.simpleicons.org/facebook/0866FF" alt="Facebook" height="26" align="absmiddle"></a>
  &nbsp
  <a href="https://x.com/donislawdev"><picture><source media="(prefers-color-scheme: dark)" srcset="https://cdn.simpleicons.org/x/FFFFFF"><img src="https://cdn.simpleicons.org/x/000000" alt="X (Twitter)" height="26" align="absmiddle"></picture></a>
  &nbsp
  <a href="https://bsky.app/profile/donislawdev.bsky.social"><img src="https://cdn.simpleicons.org/bluesky/0285FF" alt="Bluesky" height="26" align="absmiddle"></a>
  &nbsp
 <a href="https://store.steampowered.com/developer/DonislawDev"><picture><source media="(prefers-color-scheme: dark)" srcset="https://cdn.simpleicons.org/steam/FFFFFF"><img src="https://cdn.simpleicons.org/steam/000000" alt="Steam" height="26" align="absmiddle"></picture></a>
</p>

[![CI](https://github.com/donislawdev/MyAiTokens/actions/workflows/ci.yml/badge.svg)](https://github.com/donislawdev/MyAiTokens/actions/workflows/ci.yml)
[![License: GPLv3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
![Platforms: Windows, macOS, Linux](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-0078D6)
![Node.js 24.12 or newer](https://img.shields.io/badge/Node.js-24.12%20or%20newer-339933)
![Status: early development](https://img.shields.io/badge/status-early%20development-orange)

**My AI Tokens** is a program for people who pay for AI by the token. It runs on your computer, opens
in your browser, and talks straight to the provider with your own API key. Ask questions, or open a
project and let the model read it, change files and run commands. You see what every answer cost,
and a request that could go over your limit is not sent.

There is no account, no server in between and no telemetry. It is an independent project, not made
or endorsed by Anthropic, OpenAI, Google, DeepSeek, xAI, Ollama or LM Studio.

![A model wants to create a file. The app shows the exact content and waits for Create or Reject, with the cost of the turn below](.github/media/approval.webp)

**What it can do**

- **Keep spending within your limits** - a total budget, and limits for a day, a month, a conversation
  and a single message. Before each request the app sets aside the most it could cost. If that does not fit,
  nothing is sent.
- **Show where the money went** - by day, by model and by request, with what the cache saved you. All
  of it can be downloaded as CSV.
- **Five providers in one place** - Claude, GPT, Gemini, DeepSeek and Grok. You can change the model in
  the middle of a conversation, also to one from another provider.
- **Models on your own computer** - connect Ollama or LM Studio. They need no key and cost nothing, and what you
  write to them stays on your computer.
- **Work on your code** - the model reads and searches a project, proposes changes as a diff, runs
  commands and tests, and looks at pages it made. By default every change and command waits for your
  decision, and saved changes can be undone. A new name for a function in 40 files is one question, not 40.
- **Use the tools of MCP servers** - small programs that let a model look into a calendar, a database or an issue
  tracker. You choose which tools it gets, and by default you see every call before it runs.
- **Several tasks at once** - each conversation works on its own, also when you close the browser tab.
- **Review changes** - a branch, a pull request or your uncommitted work. With Claude, GPT and Gemini many
  files can be reviewed in the background for half the price, and with Grok for 20% less.
- **Search the web when you allow it** - never, after asking you, or whenever the model wants to.
- **Images and PDFs** - attach, drop or paste them, with models that can read them.
- **Keep order** - search, tags, pinned conversations, saved prompts, notes about projects, and export
  to Markdown or JSON.
- **Three themes** - Dark, Light and Dusk. It works from the keyboard, on a narrow screen and with the
  high contrast of your system.

⭐ **If it kept a bill within its limit, leave a star.** That is how the next person who pays by the
token finds out it exists.

## Try it without a key

You need [Node.js](https://nodejs.org/) 24.12 or newer. There is nothing to install or build.

```
git clone https://github.com/donislawdev/MyAiTokens.git
cd MyAiTokens
npm run demo
```

Open http://127.0.0.1:3310. The demo has example conversations and a small example project. The answers
are made up on your computer, so it needs no key, costs nothing and sends nothing anywhere.

## Install it

Get the file for your computer from the [releases page](https://github.com/donislawdev/MyAiTokens/releases). There
is nothing else to install. If the page has no files yet, the first version is still being prepared, and the app
runs [from its source](#run-it-from-its-source) already.

| Your computer | File | How to start the app |
|---|---|---|
| Windows 10 or later | `...windows-x64.msi` | Install it, then open **My AI Tokens** from the Start menu |
| Windows 11 with an ARM processor, such as Snapdragon | `...windows-arm64.msi` | The same |
| Windows, without an installation | `...windows-x64.zip` or `...windows-arm64.zip` | Extract all of it, then start `MyAiTokens.exe` from the new folder |
| macOS 13.5 or later, with Apple silicon | `...macos-arm64.tar.gz` | Open the file, drag **My AI Tokens** into Applications, then open it there |
| Linux, with an Intel or AMD processor | `...linux-x64.tar.gz` | `tar -xzf MyAiTokens-*-linux-x64.tar.gz`, then `./my-ai-tokens/my-ai-tokens` |
| Linux with a 64-bit ARM processor, such as a Raspberry Pi | `...linux-arm64.tar.gz` | `tar -xzf MyAiTokens-*-linux-arm64.tar.gz`, then `./my-ai-tokens/my-ai-tokens` |

Not sure which processor you have? Windows says it in **Settings - System - About**, next to **System type**, and Linux
when you type `uname -m`: `aarch64` means ARM. Most computers have one from Intel or AMD.

The app opens its page in your browser, and runs until you stop it:

- **On Windows** it has a window that says where the page is. Close that window to stop the app.
- **On macOS** it is in the Dock. A click there opens the page again, and **Quit** stops the app.
- **On Linux** it runs in the terminal where you started it. Press Ctrl+C there to stop it.

For a newer version, run the new installer, or put the new files in place of the old ones. Your conversations and
settings are [somewhere else](#your-data) and stay.

### Checking a download

The installer for Windows is signed, and so is `MyAiTokens.exe` in the ZIP. Windows shows the name of the publisher
when it asks whether to run the installer, and in **Properties - Digital Signatures** of both. The app for macOS is
signed too, and Apple has checked it, so macOS opens it without a warning about an unknown developer.

GitHub also states what is in the files. With its program [`gh`](https://cli.github.com/), this command says
whether your file is the one that was published here. Put in the name of your file:

```
gh attestation verify MyAiTokens-vX.Y.Z-windows-x64.msi --repo donislawdev/MyAiTokens --predicate-type https://spdx.dev/Document/v2.3
```

The other files of a release, which start with `verify`, are the checksums, the same statement for a check without
a connection, and a list of what is inside: the app and an unchanged Node.js.

## Run it from its source

This works on every system, also on a Mac with an Intel processor, for which there is no package. It needs
[Node.js](https://nodejs.org/) 24.12 or newer and nothing else:

```
git clone https://github.com/donislawdev/MyAiTokens.git
cd MyAiTokens
npm start
```

## Start with your own key

1. [Start the app](#install-it).
2. The page opens in your browser. If it does not, open the address yourself, usually http://127.0.0.1:3210.
3. Open **Settings**, then **Providers**, and paste the key of at least one provider.
4. Open **Spending limits** and set a total budget you are comfortable with. A new installation starts
   with 20 USD, and 8 USD for a single message.

With **Remember this key on this computer** switched on, the key is still there after the next start. The
app gives it to the part of your system that keeps passwords: on Windows it is encrypted for your account,
on macOS it goes into the Keychain, and on Linux into the keyring of your desktop. With the switch off, or
on a computer without a keyring, the key lasts until you close the app.

On Linux this needs the program `secret-tool`, which is in the package `libsecret-tools` (Debian and Ubuntu)
or `libsecret` (Fedora and Arch).

You can also write the key into a file with the name `.env`: next to `MyAiTokens.exe`, next to `my-ai-tokens` on
Linux, or in the folder of the source. The app for macOS does not read such a file. [.env.example](.env.example) shows what it looks like. It is an ordinary text file, so
protect it like a password. A key in `.env` is used before a remembered one.

To stop the app, close its window or press Ctrl+C there. Closing the page does not stop it. If something
else uses the usual port, the app takes the next free one. To always have the same port, write it after
`PORT=` in `.env`. **Settings - Look and data** turns off the opening of the page, and the option `--no-open`
does it once: `MyAiTokens.exe --no-open` or `npm start -- --no-open`.

## Providers

| Provider | Get a key | Web search | Reviews in the background | Does it train on your messages? |
| --- | --- | --- | --- | --- |
| Claude (Anthropic) | [platform.claude.com](https://platform.claude.com/settings/keys) | yes | yes, half the price | Not unless you allow it |
| GPT (OpenAI) | [platform.openai.com](https://platform.openai.com/settings/organization/api-keys) | yes | yes, half the price | Not unless you allow it |
| Gemini (Google) | [aistudio.google.com](https://aistudio.google.com/apikey) | yes | yes, half the price | **Yes on the free plan**, no on a paid one |
| DeepSeek | [platform.deepseek.com](https://platform.deepseek.com/api_keys) | yes | no | **It may.** You can ask it not to |
| Grok (xAI) | [console.x.ai](https://console.x.ai/team/default/api-keys) | yes | yes, 20% cheaper | Not unless you allow it |

The last column is a summary of the providers' own terms, read on 22 December 2026. In the European
Economic Area, Switzerland and the United Kingdom, Google does not use messages from the free plan
either. **Settings - Providers** says more about each one, such as how long it keeps your messages, and
links to its terms.

A review in the background is sent as one large job, and the provider works on it when it has time: usually within
an hour, sometimes only after a day. Until then it keeps the files that you chose. OpenAI and xAI get them as an upload,
which the app tells them to delete after two days. With most Gemini models this needs the paid plan.

A subscription such as Claude Pro or ChatGPT Plus is not the same thing as an API key. The API is paid
separately, for what you use.

## Models on your own computer

[Ollama](https://ollama.com/download) and [LM Studio](https://lmstudio.ai/download) are free programs that run AI
models on your own computer. With one of them you need no API key, nothing is charged, and your messages and files
do not leave the computer.

1. Install one of the two, get a model in it and leave the program running. The app needs Ollama 0.13 or newer, or
   LM Studio 0.4 or newer.
2. In the app, open **Settings - Providers**, find **Models on this computer** and press **Connect**.
3. Choose the model under the message box.

What to expect:

- **They know less than the large models**, make more mistakes, and are slow without a good graphics card. Try a small
  model with 4 to 8 billion parameters first.
- **For Code, the model has to be able to use tools.** The list of models marks those that can only chat.
- **They keep less in view at once.** **Room for a conversation** in the same place sets how much. More room needs more
  memory. When a conversation gets too long, the app leaves out the oldest results of its tools or writes a summary,
  and tells you.
- **They cannot search the web** in this app. Models that Ollama runs on its own servers are not offered, because then
  your messages would leave the computer.

## MCP servers

An MCP server is a small program that gives models more tools, for example to look into a calendar, a database or an
issue tracker. Many exist already, and the ones made for Claude Desktop, VS Code or Codex usually work here too.

1. On the page of the server, find what it tells you to add to one of those programs.
2. In the app, open **Settings - MCP servers**, press **Add a server** and paste it. The app fills in the fields.
3. Read which program is going to run, then press **Start it**. The app shows the tools that the server has.
4. Switch on the ones that models may use. New conversations start with them.

What to know before you add one:

- **It is somebody else's program and runs with your permissions.** It can read and change your files and use the
  internet, whatever its tools say. Add only servers from people you trust.
- **You see every call before it runs**, with everything that the model wants to give the tool, also in the mode
  **Do everything without asking**. You can allow a single tool for good and take that back at any time.
- **When a server changes a tool, the tool is switched off** until you have looked at it again.
- **Every tool that is on makes each request a little longer**, and so more expensive. The app shows how much. That is why
  the tools of a server with more than 20 of them start switched off.
- Tokens and passwords that a server needs are kept where your API keys are, not in the database.
- The app works with servers that run on your computer. Servers that are only reached through the internet cannot be
  added yet.

## What a request costs

Providers charge for every token they read and write, and with every message the whole conversation is
sent again. Long conversations therefore cost more per message than short ones.

- **Estimate the cost** under the message box says what a message will cost before you send it. The answer comes
  on top, because nobody knows its length yet.
- The app knows the public prices of the models it lists, checked on 22 December 2026. When a model has
  no known price, the app asks you for one instead of guessing.
- The limits hold for everything together. Several conversations that run at the same time cannot go
  over the budget between them.
- When an answer is cut off, the provider may not say what it cost. The app then counts an estimate,
  marks it as **Not confirmed**, and lets you enter the real amount.
- The cache of the provider makes the repeated part of a conversation much cheaper. It is on by default.
- Old messages can be replaced by a summary, so that less is sent. You still see all of them.

The total is the app's own count. It cannot see your balance, discounts or what other programs spend
with the same key. **Set a limit in the provider's console as well.** That one holds whatever happens
here.

![The spending window: what is left of the budget, the last 7 days, savings from the cache, and a chart of the last 30 days](.github/media/spending.webp)

## What a model may do with your code

In **Code** you choose a project folder. The model may read and search its files and their history in Git
without asking. For everything else there are three modes:

| Mode | Changes to files | Commands |
| --- | --- | --- |
| **Ask every time** (default) | wait for you | wait for you |
| **Save changes without asking** | saved at once | wait for you |
| **Do everything without asking** | saved at once | run at once, except risky ones |

When the model replaces the same text in many files, you see all of them in one question. You can answer for
all files at once or for each one, and nothing is saved before every file has an answer.

Some things wait for you in every mode: commands such as `push`, `reset`, `install` and `publish`, code
written directly in a command, paths outside the project, and files that decide what other commands run,
such as `package.json`.

These rules are part of the program, so a model cannot talk its way around them:

- Files with secrets, such as `.env`, private keys and databases, are not shown to the model.
- Text from web pages, files and commands is marked as data. When it contains hidden characters or
  instructions aimed at an AI, everything waits for you.
- A project from the internet can have Git settings that start programs. Looking at its changes in the app does
  not run them, and the **Git** tab says when it left something out. A commit you make does run the hooks and
  filters of the project, like Git does.
- Packages are installed without their scripts, and commands nobody read get no internet access through
  the usual tools. You can turn both off.

**This is not a sandbox.** A command you allow runs with your permissions and can do what you can do.
Read it first, and keep your project in Git.

## What the app does not do yet

- **Real requests have hardly been tested.** The connection to every provider follows its official
  documentation and is tested against simulated servers. With a real key, only the connection to Claude
  and its list of models have been checked. Ollama and LM Studio have been tried on one Windows computer, with
  one small model each, and MCP servers with two real ones. If something does not work with yours, please [open an issue](https://github.com/donislawdev/MyAiTokens/issues/new/choose).
- There is no ready package for a Mac with an Intel processor. There you need Node.js, and run the app
  [from its source](#run-it-from-its-source).
- The interface is in English only. You can write to the models in any language they know.
- It is made for one person on one computer. It has no accounts, so do not make it reachable from a
  network.
- Tasks run as long as the app does. They stop when you close it or when the computer sleeps.

## Your data

Everything is kept in one file on your computer: conversations, settings, attached files and the record
of your spending. **Settings - Look and data** shows where it is.

| System | Folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\my-ai-tokens` |
| macOS | `~/Library/Application Support/my-ai-tokens` |
| Linux | `~/.local/share/my-ai-tokens` |

- For a backup, close the app and copy the folder. To remove everything, delete it.
- The file is not encrypted. On a laptop, turn on the disk encryption of your system.
- API keys and the tokens of MCP servers are never written to it, and the page in your browser never receives them.
- The app connects only to providers whose key you gave it, and to Ollama or LM Studio on your computer if you
  connected them. An MCP server that you added is a program of its own and may connect to other places. The page loads
  nothing from the internet: no fonts, scripts or statistics. What a provider receives is your message, the
  conversation so far, attached files, what the model read in your project, and what the tools of MCP servers answered.
- Only your computer can open the app, and other websites in your browser cannot send it requests.
- If several people use one computer at the same time, know this: on Linux the app answers only the person who
  started it. On Windows and macOS another account that is signed in could open the page while the app runs, so
  close the app when you hand the computer over.

![The same conversation in the three themes: Dark, Light and Dusk](.github/media/themes.webp)

## Questions

**Is it cheaper than a subscription?** It depends on how much you use. A few questions a day usually cost
cents, and a long session on a large project can cost dollars. The app shows you the amounts, so you can
compare.

**Can I use a model that is not on the list?** Yes. Enter its ID and its price in **Settings - Models**.
It has to come from one of the five providers. Models in Ollama and LM Studio appear on the list by themselves.

**Where did my key go after a restart?** It was entered with **Remember this key on this computer** switched off, or
the computer has no keyring to save it in. **Settings - Providers** says which. Enter the key again and
switch it on, or write the key to `.env`.

**Can I move my conversations to another computer?** Copy the whole folder from the table above, or export
single conversations as JSON and import them there. Images and PDFs are not part of an export. If a
file has its own instructions for the model, the app shows them to you after the import, so read them when the
file comes from somebody else.

**The model stopped in the middle of a task.** It probably reached one of the limits of a single message.
The conversation says which one, and you can tell it to go on or raise the limit in **Settings - Spending
limits**.

## Development

The app is TypeScript that Node.js runs directly, with no build step and no libraries at run time. For the
checks:

```
npm ci
npm run check        # types
npm test             # the tests, without a network
npm run check:page   # opens every screen in the Edge or Chrome you have installed
```

No check needs a key or sends a real request. `npm run demo` also has a page with every part of the
interface in every state: http://127.0.0.1:3310/scripts/catalogue/.

| Folder | What is there |
| --- | --- |
| `public/` | the page in the browser |
| `src/server/` | the local server and its addresses |
| `src/agent/`, `src/conversation/` | the work of a model, its tools, approvals, history and summaries |
| `src/costs/` | prices, limits and the record of spending |
| `src/project/` | files, Git and commands of a project |
| `src/mcp/` | MCP servers: starting them, their protocol and their tools |
| `src/providers/` | one folder for each provider |
| `test/`, `scripts/` | tests, the demo and the checks in a real browser |

[CONTRIBUTING.md](CONTRIBUTING.md) says how to propose a change and how to add a provider.

## Contributing

Found a wrong price, a missing model or a text that confused you? Each of them is worth an
[issue](https://github.com/donislawdev/MyAiTokens/issues/new/choose). Security problems go through GitHub's
private reporting instead, see [SECURITY.md](SECURITY.md). The [code of conduct](CODE_OF_CONDUCT.md)
applies everywhere in this repository.

## Licence

Copyright (C) 2026 DonislawDev. Free software under the GNU General Public License, version 3, see
[LICENSE](LICENSE). What the models write for you belongs to you, not to this project.

Names of companies and models belong to their owners and are used here only to say what the app works with.

My AI Tokens is built with an AI-assisted workflow.

---

If it saves you money or an afternoon, a star helps the next person find it - and you can
[support the project](https://donislawdev.com/support/).

<sub>Keywords: AI chat with own API key · BYOK AI client · AI coding assistant · LLM cost tracker · token budget ·
Claude API client · OpenAI API client · Gemini API client · DeepSeek API client · Grok API client · Ollama
client · LM Studio client · local AI chat · prompt caching · AI spending limit</sub>
