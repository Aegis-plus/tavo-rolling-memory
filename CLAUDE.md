# Rolling Memory

A long-term memory plugin for the Tavo AI roleplay app. It summarizes old messages, hides them, stores the summaries as vectors, and adds the relevant ones back to each AI request.

No dependencies. Plain JavaScript, built with Node and `python3` (for the zip).

## Commands

```bash
node build.js                          # checks, then dist/rolling-memory.tpg
node test/simulate.js                  # logic, with a fake Tavo
node test/panel-preview.js /tmp/shots  # page in Chromium (needs Playwright), saves screenshots
```

Run `build.js` before either test: they use the files in `dist/`. `dist/` is not committed.

## Files

| Path | Role |
|---|---|
| `src/core.js` | Shared `RM` object: settings, state, APIs, storage, summarizing, recall. Goes into both `entry.js` and the page |
| `src/entry-main.js` | Tavo hooks, automatic summaries, menu actions |
| `src/panel.html`, `src/panel-main.js` | The Memories page, a `/chat` HTML fragment |
| `src/manifest.json` | `__DEFAULT_PROMPT__` and `__DEFAULT_RECALL_TEMPLATE__` are filled in from `core.js` by the build |
| `src/locales/en.json` | All user-visible text, including the description and release notes |
| `assets/` | SVG sources, README banner, GitHub social preview. Not packaged |

## How it works

The user's settings are X `interval` (20), Y `keepRecent` (10) and Z `keepVisible` (4).

1. When X messages are waiting beyond the newest Y, one batch of X is summarized. "Summarize now" also accepts a smaller batch.
2. The summary is embedded and saved, then `cursorId` moves to the last message in the batch.
3. Summarized messages are hidden, except the last Z.
4. In `generation:prepare`, the latest user message is embedded, the best matches are found, and they are added with `event.addContext`.

**Storage**
- Memories: Tavo vector collection `rolling_memory`. If Tavo refuses our vectors, the JSON file `rolling-memory-store.json` with cosine similarity in JS. The backend is chosen on the first write in a chat and kept in state.
- State: chat variable `rolling_memory_state`. Preferences such as the summary preset: global variable `rolling_memory_prefs`.

**Events between entry and page:** `rm-toggle`, `rm-changed`, `rm-summarize-now`, `rm-redo`, `rm-regenerate`, `rm-do`, `rm-done`.

**Who may change data:** only the entry script. The page calls `RM.ask('name', ...)`, which sends `rm-do` and waits for `rm-done`. Functions in `SERVED` run one at a time through `locked()`.

**Rewound stories:** `tailId` is the newest message we know. If it is gone, the user deleted the end of the chat: memories that include deleted messages go into `state.undone` and are no longer recalled, and `cursorId` moves back. Deleting only old messages keeps memories in use.

**Copied chats:** `state.chatId` shows that our state came from another chat. `adoptCopy` then finds our place again by position.

**Summarizing again:** `cursorId` only says how far summarizing got. When a memory is deleted to be summarized again, its messages are shown and its range goes into `state.redo`, which `runSummaries` handles after new batches. The new memory keeps the old `seq`, so story order stays right. "Delete only" leaves a gap on purpose. `missingRanges` finds gaps, and Tools offers to fill them.

## Rules to keep

- Existing users have data. Don't rename the plugin id, setting keys, collection, variables or file names without a migration.
- Only `entry-main.js` starts summaries. The page asks through events, so two jobs never overlap.
- Save the memory and the cursor before hiding messages. If something fails, nothing may be hidden without a memory.
- Save the result of slow work through `commit()`. It checks that the same chat is open and gives you fresh state and messages. Never save a state that was loaded before an API call.
- `locked()` can't be nested. Don't call one `SERVED` function from another.
- Find a memory's messages with `rangeOf`, not by position: positions shift when messages are deleted.
- Messages the user hid are left out of summaries. Only ids in `hiddenIds` may be shown again.
- `tavo.message.update` needs `content`, and un-hides the message if `hidden` is left out. Use `setHidden`.
- Recall must never block a reply: keep the timeout, and continue without memories on error.
- Don't hard-code numbers or lengths in prompts. `{{maxWords}}` comes from the user's token setting.
- Memories live only in the plugin. Don't write to Tavo's own memory (`_memories`).
- All text goes in `en.json`. The build fails on missing keys.
- Settings types are limited to `switch`, `select`, `slider`, `text`, `textarea`. Tavo Hub refused `header`, and the build blocks the rest.
- The first line of the description must fit in 120 characters, because the plugin list cuts it there.
- On the page, use the largest inset per side, never the sum. Keep unsaved text in state, because redraws replace the fields.
- Never send an API key to a server it wasn't entered for.
- Tests must not call real services. Stub `fetch`.
- This repository is public. No API keys or personal details in code, tests or screenshots.

## Releasing

1. Raise `version` in `src/manifest.json` (`X.Y.Z`, no `v`).
2. In `plugin.releaseNotes` in `src/locales/en.json`, put a new first paragraph starting with `X.Y.Z: `. It becomes the GitHub release text.
3. Update `README.md` if behaviour or settings changed. Run the build and both tests.
4. Push to `main`. `.github/workflows/release.yml` builds, tests and publishes `rolling-memory-vX.Y.Z.tpg`. If the tag already exists it does nothing, so pushes without a version change are safe.
5. Uploading to Tavo Hub is manual.

## Not confirmed in the real app

The tests use a fake Tavo. These still need a check on a device: whether Tavo's vector storage accepts vectors from an outside embedding API, whether copying a chat also copies plugin data, whether `message:deleted` fires for bulk deletes, where the cover image is shown, and dark mode detection on custom themes.

## Tavo docs

- Plugins: https://docs.tavoai.dev/en/guides/plugin-development/
- API: https://docs.tavoai.dev/en/guides/javascript-api/
- Index: https://docs.tavoai.dev/llms.txt
