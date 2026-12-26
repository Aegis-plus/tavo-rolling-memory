![Rolling Memory: long-term memory for Tavo roleplays](assets/banner.png)

# Rolling Memory

A [Tavo](https://docs.tavoai.dev/en/) plugin that gives long roleplays long-term memory. Old messages become summaries, and the right ones come back when they matter.

- **Summarizes as you play.** Older messages are summarized in batches and saved as memories. Your newest messages are never touched.
- **Saves context.** Summarized messages are hidden from the AI but stay in your chat, and you can show them again anytime.
- **Remembers what matters.** Before each reply, the AI gets the memories most related to what is happening now, even from hundreds of messages ago.
- **Keeps you in control.** Read, edit, regenerate, add, delete and export memories on a page inside the chat.

## Install

1. Download the `.tpg` file from the [latest release](https://github.com/Aegis-plus/tavo-rolling-memory/releases/latest).
2. In Tavo: **More → Plugins → Install** (top right) → **Import plugin from file** → choose the file → confirm → enable it.
3. Turn on **Advanced Rendering** in the chat you want to use it in. Plugins only run there.
4. Open the plugin's settings and fill in **Embedding API URL**, **API key** and **Embedding model**.
5. In a chat, open **+ → Memories → Tools → Test embedding** to check that the API works.

## How it works (defaults)

| Setting | Default | Meaning |
|---|---|---|
| Messages per summary (X) | 20 | Messages in each summary |
| Recent messages to leave alone (Y) | 10 | Newest messages are never summarized or hidden |
| Summarized messages to keep visible (Z) | 4 | Last messages of the newest summary stay visible until the next summary |
| Memories to recall | 3 | Most related memories added before each reply |

Example: at message 30, messages 1–20 are summarized and 1–16 are hidden. At message 50, messages 21–40 are summarized and 17–36 are hidden. This keeps going for the whole chat.

## Where to find things

- **+ menu in the chat input:** *Summarize now* and *Memories*
- **Right sidebar:** *Memories*
- **Memories page** (opens over the chat; the arrow at the top left goes back):
  - *Memories* tab: browse, edit, regenerate, add, delete, and show hidden messages again
  - *Tools* tab: status, summary preset, test embedding, test summary model, re-embed all, export, clear all, and *Test recall* (folded at the bottom) to check which memories match a message

## Fixing a bad summary

- **Regenerate** writes the memory again from the same messages. The old text stays until the new one is ready.
- **Delete** asks what to do with its messages: summarize them again, or let the AI forget that part.
- If memories were deleted before version 1.3.0, **Tools → Summarize missing messages** makes new ones. The button only shows up when something is missing.

Memories marked **Looks cut off** probably stopped in the middle. Raise **Maximum summary length** before you regenerate them. Reasoning models also use these tokens for thinking.

## Retelling part of the story

If you delete the newest messages and continue differently, memories that include deleted messages are marked **Not used** and the AI no longer gets them. New messages are summarized as usual. Deleting only old messages, for example to clean up, keeps their memories in use.

## Summary model

In the settings, **Summary model** can be:
- **Chat model** (default): uses the model the chat is connected to. You can pick a different *preset* for summaries in **Memories → Tools → Summary preset**.
- **Plugin API**: uses its own model through any OpenAI-compatible API. Set **Summary API URL**, **Summary API key** (leave empty to reuse the embedding key, if both use the same server) and **Summary model name**. Use **Memories → Tools → Test summary model** to check it.

| Provider | Summary API URL | Example model |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| OpenRouter | `https://openrouter.ai/api/v1` | `google/gemini-3.5-flash-lite` |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-flash` |
| Ollama (local) | `http://<your-pc-ip>:11434/v1` | `llama3.1` |

## Embedding API examples (OpenAI-compatible)

| Provider | API URL | Model |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | `text-embedding-3-small` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-embedding-001` |
| Ollama (local) | `http://<your-pc-ip>:11434/v1` | `nomic-embed-text` |

If calling an outside API doesn't work in your Tavo version, set **Embedding source** to **Tavo embedding connection** and add an embedding API in Tavo under *Model providers → Advanced services*.

After changing the embedding model, use **Memories → Tools → Re-embed all** in each chat that has memories.

## Development

- Source is in `src/`. Run `node build.js` to build `dist/rolling-memory.tpg`. The build also checks text limits and locale keys.
- Artwork sources are the SVG files in `assets/`. The plugin uses the PNG versions in `src/cover.png` and `src/icons/`.
- To release, raise `version` in `src/manifest.json`, put its notes first in `plugin.releaseNotes` in `src/locales/en.json`, and push to `main`. GitHub Actions tests, builds and publishes it.
- `dist/` is not in the repository; the built file is attached to each release.
- Run `node test/simulate.js` to test summarizing, hiding, recall and memory management against a simulated Tavo.
- Run `node test/panel-preview.js <folder>` to test the Memories page in Chromium and save screenshots there (needs Playwright and a build first).
