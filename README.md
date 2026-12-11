# Cue: a live call copilot (Windows build)

Cue listens to a phone call on your PC and shows you the next thing to say. The speech is turned into text **on your PC**; no audio leaves it. Common moments (stop, price, busy, "send me info") can get a ready line **instantly**; for everything else a model writes the line in about a second or two.

**This app ships blank.** It has no business, price, pitch or script inside. What Cue says on your calls comes from a **profile pack**: one `.cueprofile.json` file you import, like a theme. Without one, Cue runs on a neutral example brief (`memory/example-profile.md`) and the model answers everything. Your profile never has to be published anywhere.

- Setup and daily use: [README-WINDOWS.md](README-WINDOWS.md)
- First-run checklist on a real Windows PC: [SMOKE-TEST-WINDOWS.md](SMOKE-TEST-WINDOWS.md)
- Based on the open-source [cue](https://github.com/Blueturboguy07/cue) overlay (GPL-3.0). This build is released under the same license: see [LICENSE](LICENSE).

## Profile packs

Import: **Settings > Style > Import profile file…** (Cue restarts), or from a Command Prompt in the Cue folder:

```
node scripts\import-profile.js "C:\path\to\my-profile.cueprofile.json"
node scripts\import-profile.js --remove      (back to the blank app)
```

The pack is checked, then stored in your own app-data folder (`%APPDATA%\Cue\profile-pack`). It is data only: Cue never runs code from it. It is never uploaded by Cue. A pack is one JSON file:

| Key | What it is |
|---|---|
| `format` | always `"cue-profile-pack/1"` |
| `id`, `label` | a short id (lowercase, digits, dashes) and the name shown in Settings |
| `brief` | the call brief: who you are, what you offer, what to say to each objection, a NEVER list (50 to 16000 characters) |
| `about`, `goal`, `followup` | how the after-call notes describe you, the outcomes, the follow-up text rule (optional) |
| `lines`, `followupLines` | instant lines by name (`stop`, `pickup`, `howMuch`, `tooMuch1`..`3`, `busy`, `whoIsThis`, `jobValue` ...). `{{NAME}}` = your first name, `[time A]` / `[time B]` = two real open times |
| `fastpath` | patterns (regex source strings) that drive price escalation and the "what is a typical job worth" line |
| `callList` | `rules` per trade (a note for the model, a job word), `text` wording for the chosen call-list row, `heard` mishearings of business names |
| `driveProfileFile` | file name Cue reads from the shared folder's `profile-out` (updated briefs) |
| `build` | optional: `settings` (for example the model chain), `callerId`, `sync` folder |

A made-up example is in the developer repo at `test/fixtures/example.cueprofile.json` (it is not in the Windows download). Start from it, change the words, import it.

## Run the tests

```
npm ci
npm test
```

## Privacy

- Card numbers read out loud are hidden before anything is sent or shown.
- Call notes contain no transcript and no audio, and this build keeps no meeting history of the call's turns. The readable note has no phone number, and numbers or e-mail addresses said aloud are removed before any model or note sees them; the note record has the business's phone number only when the call was started from a pasted call card (see README-WINDOWS.md: clipboard, Drive and retention).
- Cloud replies are **off** until you turn them on (`node scripts\enable-cloud.js claude`); then call words go to your own account only.
