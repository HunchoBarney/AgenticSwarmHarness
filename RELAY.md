# Relay

Relay is an unofficial custom frontend based on the MIT-licensed [T3 Code v0.1.18](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18). It is independent of T3 Tools, Inc.

## Open the Apple silicon Mac build

Extract the full Relay folder. Double-click **Open Relay.command** and leave the Terminal window open. The launcher opens the local workspace at `~/Code/X Style Coding Harness` in your default browser. It keeps its own state in `~/Library/Application Support/Relay` and listens on `127.0.0.1:39073`. Choose **Codex → Set up** on first use or **Settings → Providers → Codex** to manage the CLI's ChatGPT sign-in. Use **+** to assign the first task. Press Control-C in Terminal to stop the server.

To assemble a new copy, put the two files in `scripts/relay` beside a `Runtime` directory containing the extracted official [T3 v0.1.18 macOS arm64 CLI](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18). In that private copy, replace `Runtime/client` with the web build below. Preserve executable permissions, symlinks and license notices. Never package runtime state or account information.

## Use the desktop frontend

In a checkout with [Vite+](https://viteplus.dev/guide/) installed, run the following commands.

```sh
vp i
cd apps/web
vp build
```

In a compatible T3 Code desktop release, select **View → Use Custom Frontend** and choose the resulting `apps/web/dist` folder. If using the prebuilt archive, extract it first and choose the folder containing `index.html`. Only trust builds you control. **View → Restore Bundled Frontend** switches back.

## Run a private local server

With a recent Node installed and the web app built, run this from the repository root. Pick an unused data directory for this installation and a project directory you intend to work in.

```sh
node apps/server/src/bin.ts --base-dir "$HOME/.relay" --host 127.0.0.1 --port 3773 --no-browser --auto-bootstrap-project-from-cwd /path/to/project
```

Use the one-time pairing URL printed in that terminal. Keep the server running. To pair again, run `node apps/server/src/bin.ts pair --base-dir "$HOME/.relay"`. Sign in with an installed coding provider on the host or via Settings. The desktop and server options above are independent.

## Work from Home

- Use **+** to choose an agent, project, provider and model. Pixel, Atlas, Scout and Ember are role presets. Each task starts a new supervised T3 thread. To work in parallel, select **Use a separate worktree** in a Git project.
- **Reply** sends to the original thread. Follow-ups sent during a running turn are queued. **Needs you** surfaces agent questions and approvals. Single-choice answers work inline. Open the full thread for command approvals, multi-part questions, terminal and review tools.
- The feed shows the latest update per visible thread. Select the agent to filter, or the repository to see its tasks. Search matches task titles, agent names, projects, branches and models. Bookmarks are local to this browser.
- An agent can attach a screenshot or include a local Markdown image in its reply. Rendering depends on the host's file access and the provider's output. External images are never loaded automatically from the feed.
- **Messages** opens existing task conversations. **Usage** opens the original usage view. **Settings** manages the connected providers. The first version does not implement shared multi-agent chat rooms.

## Development

Use an isolated data directory and skip copying existing user data.

```sh
T3CODE_HOME="$PWD/.t3" vp run dev --no-seed
vp test run packages/client-runtime/src/relayFeed.test.ts
```

The development Replay provider simulates turns. Select an authenticated coding provider to run real tasks. Never commit local state, pairing links, or provider credentials.
