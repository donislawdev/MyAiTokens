# Changelog

What a user of My AI Tokens would notice, newest first.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

The first public version.

### Added

- Chat and work on code with Claude, GPT, Gemini, DeepSeek and Grok through your own API keys. The model can
  be changed in the middle of a conversation.
- Models on your own computer, through Ollama or LM Studio. They need no key and cost nothing, and what you write to
  them stays on your computer.
- A total budget and limits for a day, a month, a conversation and a single message. A request that could go
  over a limit is not sent.
- An estimate of what a message will cost before it is sent, also for the first message of a conversation.
- When a limit stops a request, the app offers a shorter answer or a less expensive model that fits, and one
  click sends it. A task that failed can be sent again without losing anything.
- When a model declines a request, one click asks another model. Everything that was done so far stays.
- See what the same work would have cost with other models, for one conversation and for the last 30 days.
- A record of spending by day, by model and by request, with a download as CSV, and a forecast: what this
  month will have cost, and how long the budget lasts.
- Three approval modes for changes to files and commands. Saved changes can be undone.
- The model can replace one text in many files at once, for example to give a function a new name. You see every file
  and can agree to all of them with one click.
- In a large project the model finds where a function or a type is defined, and which commits changed a file or some
  of its lines.
- Web search, images and PDFs, reviews of changes and pull requests, and summaries of long conversations.
- MCP servers: programs on your computer that give models more tools. Paste what the page of a server says, look at the
  program that will run, and choose the tools. Every call waits for you until you allow that tool for good, and a tool
  that the server changes later is switched off until you have looked at it.
- Reviews of many files in the background: for half the price with Claude, GPT and Gemini, and for 20% less with Grok.
- Your keys can be remembered: encrypted by Windows, in the Keychain of macOS, or in the keyring of a Linux
  desktop.
- Ready to start, with nothing else to install: an installer and a ZIP for Windows, an app for macOS with Apple
  silicon, and a package for Linux. Windows and Linux also have packages for computers with an ARM processor. The
  ones for Windows and macOS are signed.
- The page opens in your browser when the app starts. This can be turned off.
- Three themes: Dark, Light and Dusk.
- A demo with made-up answers that needs no key: `npm run demo`.
