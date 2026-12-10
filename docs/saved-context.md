# Saved contexts

Save a chat's context under a name and load it back later, so the model
carries on without reading the whole conversation again. At 100k tokens that
read takes minutes on local GPUs; a restore takes seconds.

The context is the model's prompt cache inside llama-server. Argos saves it to
a file (`--slot-save-path`) and loads it back; Studio passes the request on.

## Use it

In any chat:

```text
/ctx save projectX     save this chat's context as projectX
/ctx restore projectX  load it back; the next message carries on from it
/ctx list              what is saved (model, tokens, size, when)
/ctx delete projectX   forget the name
```

Agents have the same as a tool, `ekko_studio_use_context` (save, restore,
list, delete), so you can say "save this context as projectX".

## Set it up

1. Studio: `ARGOS_URL` (for example `http://argos:8080/v1`) and, when Argos
   needs one, `ARGOS_API_KEY`. `STUDIO_CONTEXT_ARGOS_URL` overrides the URL.
2. Argos: add `--slot-save-path /app/models/slot-cache` to the model's command
   (the folder must exist inside the llama.cpp container, or llama-server will
   not start), and `savedContextsFile: /app/config.d/saved-contexts.json` to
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
- Not built yet: saving on its own after long chats.
