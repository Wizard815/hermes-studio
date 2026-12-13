# Saved contexts

Save a chat's context under a name and load it back later, so the model
carries on without reading the whole conversation again. At 100k tokens that
read takes minutes on local GPUs; a restore takes seconds.

The context is the model's prompt cache inside llama-server. Argos saves it to
a file (`--slot-save-path`) and loads it back; Studio passes the request on.

## Use it

In any chat:

```text
/ctx                   load this chat's save; with none yet, save it now
/ctx save projectX     save this chat's context as projectX
/ctx restore projectX  load it back; the next message carries on from it
/ctx list              what is saved: NAME [chat it came from], model, tokens, size, when
/ctx delete projectX   forget the name
/ctx new projectX      a new chat with the messages projectX was saved from, its context loaded
/ctx new               the same for this chat (like /branch, with the context loaded)
```

## By itself

When Argos is set, Studio also:

- **saves long chats when they go quiet**: 5 minutes after a turn ends, as
  `auto-<chat id>`. Argos skips chats under 8,000 tokens and chats that did
  not change since the last save.
- **loads a chat back when you open it**, and again just before you send, if
  no slot still holds it. It uses the chat's newest save (its own or one you
  named), else the one of the chat it was branched from. When the model is
  not loaded, Argos loads the save as the model starts, before your message.

| Setting | Default | What |
|---|---|---|
| `STUDIO_CONTEXT_AUTO` | on | `off` stops automatic saves and loads (`/ctx` still works) |
| `STUDIO_CONTEXT_AUTO_IDLE_MIN` | 5 | minutes a chat is quiet before it is saved |
| `STUDIO_CONTEXT_AUTO_MIN_TOKENS` | 8000 | smaller chats are not saved |

Only Hermes and Ekko chats: coding agents run their own models.

Agents have the same as a tool, `ekko_studio_use_context` (save, restore,
list, delete), so you can say "save this context as projectX".

## Set it up

1. Studio: `ARGOS_URL` (for example `http://argos:8080/v1`) and, when Argos
   needs one, `ARGOS_API_KEY`. `STUDIO_CONTEXT_ARGOS_URL` overrides the URL.
2. Argos: set `slotSavePath: /slot-cache` once (or add `--slot-save-path` to
   each model's command). The folder must exist and be writable inside the
   llama.cpp container, or llama-server will not start. docker-llama mounts
   `/app/models` read-only, so mount a writable folder with
   `ARGOS_DOCKER_VOLUMES="/mnt/nvme/slot-cache:/slot-cache"`. Also set `savedContextsFile: /app/config.d/saved-contexts.json` to
   keep the names across Argos restarts. See Argos's KB guide
   `routing/vram-pool.md`, "Save a chat's context by name".

## How it finds the chat

Studio sends the chat's first message. Argos remembers what each slot of a
model with `--slot-save-path` last got, and saves the slot whose conversation
starts with it. On restore it loads the file into a free slot and sends the
chat's next turn there.

## What goes wrong

- "Saved contexts need Argos": `ARGOS_URL` is not set on the Studio host.
- "has no --slot-save-path": add the flag to that model in Argos.
- "no slot holds a conversation that starts like that": other chats have
  pushed it out of the cache, the model restarted, or the chat ran before
  Argos started. Send one message, then save.
- "isn't loaded": restore needs the model running. Send any message first.
- "other cache settings": the model's context, cache type, RoPE, `--parallel`
  or model file changed since the save, so the file does not fit.
- "answering right now": the slot is busy. Try again when the answer is done.
- It only helps the same chat. A new chat with another start shares little.
- Deleting a name leaves its file; save the name again to overwrite it. Each
  file is as big as the cache (hundreds of MB at 100k tokens).
- Automatic saves write a file per long chat (hundreds of MB each). Delete
  old `ctx-auto-*.bin` files from the folder now and then; `/ctx delete`
  only forgets the name.
- A save is made when the chat goes quiet, so a restore brings back the chat
  as it was then; newer turns are read on top of it, which is still quick.
