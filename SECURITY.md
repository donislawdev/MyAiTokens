# Security policy

## Reporting a vulnerability

**Please do not open a public issue for a security problem.** A public report tells everybody about the
flaw before there is anything to update to.

Use GitHub's private vulnerability reporting: open the
[Security tab](https://github.com/donislawdev/MyAiTokens/security/advisories/new) of this repository and
choose **Report a vulnerability**. Please include the version or commit, your operating system, the smallest
steps to reproduce it and the impact you see. Never send a real API key, not even an old one.

This is a one-person project. Reports are read and answered, but an answer may take days rather than hours.

## Supported versions

Only the newest version on `main`, or the latest release once there is one. There are no backports.

## What is in scope

My AI Tokens holds API keys, spends money, changes files and runs commands. Worth reporting is anything that
breaks one of these promises:

- **Keys stay where they are.** A key never appears in the page, the database, an export, a log or a command,
  and goes only to the provider it belongs to. The same is true for the tokens you enter for an MCP server, which only
  that server gets.
- **Nothing is spent past a limit.** No request leaves without the app setting its highest cost aside first.
- **Nothing happens without the approval you chose.** No way for a model, a web page or a file to change a
  file, run a command or use a tool of an MCP server that should have waited for you, and no way to start a server that
  you did not add.
- **Files stay in the project.** No way for the file tools to leave the folders you opened, to follow a link
  out of them, or to show a file with secrets.
- **Other websites cannot use the app.** No way for a page in your browser to read from the app or send it
  requests, and nothing a model writes becomes a working part of the page.
- **The app connects only to providers you gave a key for**, and to Ollama or LM Studio on your own computer if you
  connected them. A conversation with a model on your computer is not sent anywhere else.

## What is not in scope

These are known limits, written down so that you do not spend time on them:

- **Commands are not in a sandbox.** A command that you or your approval mode allowed runs with your
  permissions. The settings that keep the internet away from it can be bypassed by a program that wants to.
- **An MCP server is a program that you chose to run.** It has your permissions, can use the internet, and does what it
  wants, whatever the names of its tools say. What it can make the app or a model do is in scope.
- **A model can still be fooled** by text it reads. The app limits what can happen afterwards. A way around
  those limits is in scope, a wrong answer is not.
- **Programs with access to your account on the computer** can read `.env` and the database, which are not
  encrypted. They can also ask the system for the keys that the app saved there. Saved keys are safe from
  other accounts and from somebody who only has a copy of the files.
- **Other people who are signed in on the same Windows or macOS computer** can open the page while the app runs. On
  Linux the app refuses them, because only there it can see who is asking.
- **What a provider does** with messages it receives. Its own terms apply.
