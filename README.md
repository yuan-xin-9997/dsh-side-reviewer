# Side Reviewer

**Pick any message of a DeepSeek Harness conversation and hand it to an independent reviewer Session that checks what that message produced — same model, same reasoning effort, same working directory, none of the context.**

A plugin for [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) that adds a **Side reviewer** card to the right Sidebar's guide, a console that lists the current conversation's messages, and two child Sessions behind it: a side conversation that watches the main chat, and a reviewer that inspects one message's work.

[中文说明](README.zh.md)

---

**License:** MIT · **Version:** 1.0.0 · **Tested with:** DSH 0.4.0-rc.1 (macOS, Web profile) · **Platforms:** macOS, Windows, Linux

## Table of contents

- [Why this plugin](#why-this-plugin)
- [Features](#features)
- [Install](#install)
- [Usage](#usage)
- [How it works](#how-it-works)
- [Configuration](#configuration)
- [Privacy](#privacy)
- [Compatibility and limits](#compatibility-and-limits)
- [Development](#development)
- [Related](#related)
- [License](#license)

## Why this plugin

You read a long answer, the agent says the tests pass, and you still have to decide whether the change is any good. What you want is a second pair of eyes that did **not** watch the work happen: it reads the instruction, reads the result, opens the files, and reports what is wrong. It should not have absorbed the agent's own assumptions along the way, and it should not quietly edit files while you are still deciding.

DSH already has the pieces for that. A child Session is a real Session with its own log, model route, tools and persistence; the right Sidebar can render and continue one; `spawn` children inherit the parent's working directory and model route without inheriting its conversation. This plugin is the piece that connects them to a message picker, so reviewing one answer is one click instead of a hand-written prompt.

The same card also starts a side conversation — an assistant beside the main one that receives every message of the main conversation as mirrored context. Use it to ask "what did we just do and what is missing?" without polluting the main transcript.

## Features

| Feature | What it does |
| --- | --- |
| **Message picker** | The Side reviewer card lists every top-level message of the current conversation, newest first, with time, answer size, tool count and recorded file changes. |
| **Independent reviewer** | Press **Review** and a fresh child Session inspects that message's work. It inherits the main conversation's provider, model and reasoning effort, and shares its working directory — and nothing else. |
| **Diff-aware brief** | The reviewer's prompt carries the instruction, the assistant's closing note, and the workspace changes DSH recorded for that turn (`path`, `+added −deleted`), so it knows where to look. |
| **Read-only by instruction** | The prompt forbids editing, creating or deleting files, and asks for a verdict plus findings by severity, a list of what was checked, and an explicit "uncertain" section. |
| **Side conversation** | One click starts a second child Session that receives every main-conversation message as `recall` context, so you can talk about the work from the outside. |
| **Real Sessions, not a mock chat** | Both conversations are ordinary Sessions rendered by the shipped Sidebar chat tab: composer, approvals, stop, transcript, follow-ups and persistence all behave the way they do everywhere else. |
| **Native look** | Theme tokens only (light and dark), the host's card radius and row metrics, and a guide card beside the shipped entries. |
| **No external service** | The browser half only calls its own Host routes on the DSH origin; the Host half only reads Session logs and starts child Sessions. |

## Install

Requirements: DSH 0.4.0-rc.1 or a later 0.4.x release with the shipped `subagent` service and a fresh-context provider such as `spawn` (both are in the standard web profile), Web or Desktop. No separate Node.js installation is needed — the plugin runs inside the Harness.

1. Clone this repository:

   ```bash
   git clone https://github.com/yuan-xin-9997/dsh-side-reviewer.git
   ```

2. In DSH open **Plugins → Add plugin** and choose the cloned directory. The plugin manager installs the bundle into the current profile.
3. Enable the bundle when prompted, then **reload the page** (`Ctrl+R` / `Cmd+R`) so the browser half joins the module graph. The Host half is live as soon as the row is active.

A local checkout can also be installed from the command line:

```bash
dsh plugin --profile <profile> add link:/absolute/path/to/dsh-side-reviewer
```

## Usage

### Review one message

1. Open the right Sidebar (the panel on the right of the conversation) and click **Side reviewer** in the guide — or, once the page is open, keep it as a tab.
2. The console lists the conversation's messages, newest first. Click one to select it; the row expands to show the full instruction, the assistant's closing note, and the files it changed.
3. Press **Review**. The plugin starts a child Session with the label `Review #<n>`, opens it in the sidebar beside the console, and streams the review there.
4. Follow up in that tab if you want a deeper look — its composer continues the same reviewer Session. The tab title names the message it came from.

Success notices clear themselves after a few seconds; an error notice stays until you dismiss it, and its text names the reason in your own language.

A message with no answer, no tool call and no recorded change is marked **No output** and cannot be reviewed; the Review button stays disabled for it.

Once a message has a review, its row shows **Reviewed** and the footer's primary button becomes **Open review**, which focuses that Session instead of spending another request. **Review again** starts a new reviewer for the same message — useful after the files changed, and it opens a new Session rather than continuing the old one.

### Talk to the side conversation

Press **Open side chat** (or **Start side chat** the first time). A child Session named `Side conversation` opens in the sidebar and receives:

- a primer that states the arrangement: no shared context, same working directory, answer only from mirror records;
- a compact transcript of the last few turns of the main conversation;
- afterwards, one mirrored record per main-conversation message, delivered live as `recall` context.

Mirroring is one-way and textual. The side conversation never receives the main conversation's system prompt, tool results or reasoning.

### Close and reopen

Both conversations are ordinary child Sessions of the main one. Closing their tabs does not delete them: **Open side chat** and **Open last review** reopen the same Sessions, and the main conversation's subagent catalog (the count trigger in its header) lists them alongside any other children.

## How it works

```text
main Session log                    Side reviewer tab (right Sidebar)
      │                                      │
      │  GET  api/dsh-side-review.messages   │  list rows, select one
      ├────────────── readSession ───────────┤
      │  POST api/dsh-side-review.review     │
      │                                      │
 subagents.startActivation(                  │
   provider: "spawn",                        │
   parent:   main agent,                     │
   prompt:   review brief,                   │
   delivery: "caller"                        │
 )                                           │
      │                                      │
      ▼                                      ▼
 child Session ──── shipped subagentchat tab ──── openResource(address)
      │
      │  session/event (main chat)
      └──► agent.inject(source.form = "recall") ──► side conversation child
```

Four details make the isolation real rather than cosmetic:

1. **New Session, new context.** `startActivation` creates a child with a fresh log. The only thing it is told about the main conversation is the brief this plugin writes.
2. **Inherited route.** The play does not pass `agentOptions`, so the manager merges the parent's latest request route — provider, model, reasoning effort — into the child. Change the model in the composer and the reviewer follows.
3. **Shared directory.** No `cwd` is requested either, so the child inherits the main conversation's working directory and can open the very files it is reviewing.
4. **No delegation noise.** `delivery: "caller"` keeps the child's result out of the main transcript, so reviewing does not append subagent notices to the conversation you are reading.

The brief itself is built from the log: the user message for that turn, the assistant's texts, and the `workspace/changes` summary DSH records for the turn. That summary is what the shipped changed-files card renders; the reviewer gets the same file list, not a guess.

## Configuration

The row's config lives in the bundle patch and can be overridden in your own profile patch layer:

```yaml
- id: side-reviewer
  name: 'dsh-side-reviewer'
  config:
    provider: spawn
    mirror: true
    maxTurns: 60
```

| Field | Default | Meaning |
| --- | --- | --- |
| `provider` | `spawn` | Registered subagent backend that starts the child Sessions. It must not inherit the parent's context; `fork` does, and the plugin refuses it with an explanation. |
| `mirror` | `true` | Whether main-conversation messages are mirrored into the side conversation. Turn it off for a private side chat that talks about the work without reading it. |
| `maxTurns` | `60` | How many trailing messages the console lists and can review. |
| `assistantExcerpt` | `600` | Characters of the assistant's answer kept in the list payload. |
| `maxFiles` | `40` | Changed files listed per message in the brief and the console. |

## Privacy

- The browser half calls only its own routes on the DSH origin (`api/dsh-side-review.*`). No third-party endpoint, no telemetry, no analytics.
- The Host half reads the current Session's log through `sessionQuery` and starts child Sessions through the `subagents` service. Both are local to your Harness.
- Review briefs and mirrored records are ordinary Session events: they are stored in your session files exactly like the rest of the conversation, and they are sent to whichever model provider the main conversation already uses.
- The reviewer's permission preset is inherited from the main conversation. In a Full-access session, the reviewer is a Full-access child as well — the read-only rule is an instruction, not a sandbox.

## Compatibility and limits

- **Tested with DSH 0.4.0-rc.1** on macOS (Web profile). Supports DSH 0.4.x (declared through `engines.dsh` as `^0.4.0-rc.1` in `package.json`).
- **Shipped subagent service required.** The child Sessions come from `@deepseek-ai/dsh-subagent` plus a provider backend. A composition without them can list messages but cannot start a review; the console shows the refusal verbatim.
- **The chat tab is the shipped one.** Reviews and the side conversation open through the `subagentchat` Sidebar tab type that ships with the web bundle. A profile that removes `@deepseek-ai/dsh-client-ui-subagent` gets an explanation instead of a conversation.
- **Process-local bookkeeping.** Which child belongs to which main Session is kept in the Host plugin's memory, so it survives page reloads but not a Harness restart. After a restart the console starts a fresh side conversation; older children stay reachable from the main conversation's subagent catalog.
- **Reviews are instructed read-only, not sandboxed.** The reviewer inherits the parent's sandbox and approval policy. Use a read-only permission preset in the main conversation if that matters more than convenience.
- **One side conversation per main conversation.** Starting it twice reuses the same child rather than piling up children; there is no "new side conversation" command yet.
- **The list is the top-level conversation.** Child Sessions, subagent transcripts and compaction shadowed messages are not offered for review; the fold keeps the current surface only.
- **Assistant-only turns are reviewable, user-less ones are not.** A turn with no user message (for example a reminder or a goal continuation round) is listed but marked as having nothing to review.
- **Token cost is real.** A review is a full model request over the same files; leaving the side conversation open while mirroring a busy main conversation adds context to every later side turn.

## Development

```text
dsh-side-reviewer/
├── index.js               Host half: routes, child Sessions, mirroring
├── client.js              Browser half: guide card, page kind, console
├── lib/
│   ├── turns.js           Pure fold of a Session log into reviewable messages
│   ├── prompt.js          The review brief, the side-chat primer, mirrored records
│   └── session.js         Sidebar chat address, route label, config defaults
├── locale/                meta.title, meta.description, detail document paths
├── docs/                  DETAIL.md, DETAIL.zh.md, preview.svg
├── test/                  node --test, no Harness runtime required
├── cordis.patch.yml       The row this bundle inserts
└── .github/workflows/     Syntax, manifest and unit checks
```

Local checks:

```bash
node --check index.js
node --check client.js
node --test test/*.test.js
```

The unit tests drive both halves without a Harness: the Host suite registers the real routes against a fake context and asserts that a review inherits the route, carries the recorded material and refuses a context-inheriting provider; the client suite asserts the locale, page kind, guide card and body registrations.

To iterate on an installed copy, edit the files in this directory and reload the page for the browser half. The Host half is re-imported when the plugin row is reloaded; the row keeps its config because the bundle patch lives in your profile.

## Related

- [dsh-global-session-search](https://github.com/yuan-xin-9997/dsh-global-session-search) — search every Session's content from one pane.
- [dsh-config-transfer](https://github.com/yuan-xin-9997/dsh-config-transfer) — export and import plugin bundles, config, MCP servers and presets.

## License

[MIT](LICENSE) © 2026 Yuan Xin
