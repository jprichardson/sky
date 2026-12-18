---
created: 2026-09-23
updated: 2026-12-18
---

# Privacy

Sky runs on your computer and stores your notebook and attachments in [folders you control](docs/nbfs.md#storage-roots).
Sky does not send your notebook or usage reports to the people who make Sky.

## What leaves your computer

### AI providers

You choose your AI providers and use your own API keys.
When a chat, agent or automation uses a cloud model, Sky sends the provider the request and relevant context.
That can include notes, messages, files and text from websites you ask Sky to work with.
In a chat, open **Context** to see which files Sky included.

### Connected accounts

Sky communicates directly with the services you connect.
For example, when you ask Sky to schedule a meeting, it sends the event details to your calendar provider.

Sky's guided Google setup creates a private Google Cloud project in your account so you sign in through an app you own.
Sky stores the mail, calendar events, documents and files you import on your own disk.

Sky keeps your Google access and refresh tokens in your computer's keychain.
Removing an account in **Settings → Connections** deletes its saved tokens.
Files you've already imported stay on your computer.
You can also [revoke the app's access in your Google Account](https://myaccount.google.com/permissions).

## Product analytics

Today, Sky records details such as task duration and AI token usage in local logs.
Sky does not upload these logs to us.

We plan to offer optional usage reports to help us understand which features people use and where they get stuck.
For example, a report could tell us how far you got when recording a decision or whether you or an agent created a goal.
It would never tell us what you decided or what your goal was.

If we introduce reporting, **sharing will be off by default**.

- You can use every feature without opting in.
  Reports will cover only activity while sharing is on.
  You can turn it off at any time to stop future reports.
- Before you decide, we'll show you exactly what a report contains, who processes it and how long we keep it.
  We'll explain whether reports can be linked over time, for example through a random ID for your installation.
- Reports will exclude notebook content, messages, prompts, AI responses, contact details, file names, paths, URLs,
  credentials and any other text you enter.
  We won't record your screen or replay your sessions for analytics.
- We'll ask for your permission again before collecting any new kinds of data.
- We'll publish the collection code and share only aggregate statistics publicly.
