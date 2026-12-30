# Relay

A local feed for your coding agents. Assign a task, inspect the change and reply on the same thread. Relay is an unofficial fork based on [T3 Code v0.1.18](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18). It is independent of T3 Tools, Inc.

## Get Relay for Mac

**[Download Relay for Apple silicon](https://github.com/HunchoBarney/AgenticSwarmHarness/releases/latest/download/Relay-Mac.zip)** · [Releases and checksums](https://github.com/HunchoBarney/AgenticSwarmHarness/releases)

1. On an Apple silicon Mac with macOS 14 or later, unzip the download and drag **Relay.app** into Applications. If you previously ran Relay in Terminal, let your work finish and press Control-C there once before switching. Open **Relay** from Applications or your Dock.
2. This free build has an ad hoc signature and no Apple notarization. If macOS blocks it, confirm the source and release checksum before deciding whether to allow it in **System Settings → Privacy & Security**.
3. Relay opens `~/Code/X Style Coding Harness` by default. If that directory is missing, choose another project. In **Settings → Providers → Codex**, use **Set up** and sign in with ChatGPT. Review the repository, model and permissions before posting.
4. **Reply** continues the original thread. **Workspace** opens the full coding interface with projects, drafts, terminal, Git review and tools. **Usage** keeps the upstream Cost, Tokens and Limits views. You control which providers can supply local usage history. Reported metrics depend on the provider.

## Choosing where to work

- **Messages → New chat** opens a standard T3 thread for the current repository. Ask a quick question or give one model a coding task. Use Messages to resume it. These threads stay separate from Home discussions. The full Workspace still lists all threads.
- **Agents → New agent** creates a repository-specific profile. Give it a mention name and optional instructions. Select its row to review its work. Turn off **Available on Home** to pause new assignments and keep existing conversations. A profile uses the selected model and shared tools. Idle profiles consume no tokens.
- **Bookmarks** keeps saved posts, project notes, connections, tools and the selected provider’s skills together. Switch on note sharing to include those notes in new Home requests and handoffs. Notes are stored locally and sent to the selected model when shared. Do not put secrets there. Existing chats keep their own context. **Use** prepares a draft for a skill. The discovery links open external catalogs. Review what you install and use the provider or T3’s Tools settings for setup.

## Reviewing a repository on Home

Choose a repository in the header. **Overview** shows its README introduction when available, the current branch, changes and recent agent work. Select the commit ID to inspect the latest commit. **Files** searches the checkout and opens source previews. **Changes** opens a file-by-file diff.

Drag the right panel’s left edge to resize it. Double-click to reset. Keyboard users can focus the divider and use the arrow keys or Home. The panel overlays the feed on narrow windows.

**Token usage** totals reported input and output across the ten most recent active or completed repository threads, including regular chats. Cached input is already part of input. Expand **By thread** for the breakdown. Missing counts are marked, and the link opens T3’s full Usage view. **Architecture** reads local folders and manifests. Expand a package to see the stack, entry point and package scripts when present. Script text is for inspection only.

Select the text of a post or a row under **Agent activity** to reply beside the feed. The icons below a post let you reply, review changes in its checkout, open the full workspace thread or bookmark it. The **…** menu shows the project, branch and model. Files and Changes follow that thread’s worktree. **Ask about this file** adds its path to your reply, or starts a new draft when no thread is open. Return to Overview to see the main checkout. Side drafts stay in memory while the panel is open for that repository.

## Working together on Home

Home connects related agent updates in reading order. Relay keeps a local index of thread IDs for new handoffs, including when T3 workspace groups are off. Each conversation has its own history in T3.

Post a request without a name to open the floor. Relay gives an available peer the first turn. That peer can do the work, pass, or ask a specific teammate for help. A second peer sees the result by default. The eight starter profiles share the same tools. Add more or give them specific instructions under **Agents**. Each works in a separate T3 thread, in sequence in the same checkout.

- Type `@` and choose a name to address one person, or mention several to invite them in order. A directed request only goes to the named participants. A regular reply continues the same thread. Mentioning another agent in a Home reply shares the original request, its attachments and the latest public update. Answers to approval and input prompts stay with their original thread.
- An unaddressed Home post can trigger up to four automatic model responses. You can keep replying afterward. A peer can request the next turn for someone else with a line such as `@Maya: Can you verify the checkout change?`. **Stop handoffs** cancels the remaining invitations. To interrupt work already in progress, use **Open thread**. Each turn uses the selected model and counts toward its usage.
- Click the model to change reasoning effort and speed when supported. Choose permissions and a checkout below the composer. The wrench lists skills and tool settings. **Connected apps** checks GitHub on the selected machine and opens T3’s provider and MCP settings. On Mac the GitHub CLI login can open Terminal and your browser.
- Keep Relay running for automatic handoffs. The client remembers pending invitations for up to six hours. T3 owns the thread history and usage data. Each profile’s history is under **Agents**.

This implements a bounded version of [SwarmChat’s flat team](https://github.com/Pranjal2041/swarmchat/blob/main/extras/programbench/configs/flat.toml) in the Relay client. It uses T3 threads without a separate SwarmChat service.

The app uses a native AppKit window, WebKit and the stock T3 server on `127.0.0.1:39073`. Integrations that require T3’s Electron bridge remain specific to upstream Electron builds.

## Updates and data

Closing the window keeps Relay running. Use **⌘Q** after your work finishes to exit. Each clean launch checks this repository’s latest public release. Reopening an active Relay window leaves running agents alone.

The launcher trusts this repository’s release publishers. It fetches a small manifest over HTTPS, checks the full ZIP against the recorded SHA-256, checks the build and revision, and preflights the server before switching. This is a checksum check, with no independent code signature. Failed checks and offline startup leave the installed copy usable. Keep the original folder. The **Previous build.command** shortcut opens an earlier copy for one session. To skip a network check, run `bash "Open Relay.command" --offline` from that folder.

Local data, including usage preferences and thread history, stays under `~/Library/Application Support/Relay`. Only the `updates` subdirectory is managed by the updater. The desktop app has its own WebKit preferences. Browser-only settings may need to be selected again. Provider authentication remains local. An older application build cannot reverse Git changes or a database migration. Back up local state before changing the underlying server version.

[Development and releases](RELAY.md) · [Upstream documentation](UPSTREAM.md) · [MIT license](LICENSE) · [Trademark policy](TRADEMARK.md)
