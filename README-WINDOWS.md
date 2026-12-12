# Cue on Windows

Cue listens to a phone call on this PC and shows you the next thing to say. With a profile pack imported (see [README.md](README.md)), common moments get a ready line instantly; for everything else the reply model writes the line in about a second or two. The speech is turned into text **on this PC**. No audio ever leaves it.

You need: Windows 10 (2004 or newer) or Windows 11, 64-bit; 8 GB memory; about 3 GB free disk; for cloud replies, **your own Claude account (Pro or Max)** and internet during calls. A graphics card is optional.

**Cue hears the other side only if the call plays through this PC** (a softphone, a dialer in a browser or app, Teams, Zoom, Phone Link). A call on a separate cell phone is not heard.

## Set up (once, 20 to 40 minutes, mostly downloading)

1. Right-click the zip, **Extract All**, choose the folder `C:\Cue`. Not Program Files, not OneDrive.
2. Double-click **Setup Cue.bat**. Say **Yes** if Windows asks. Leave the window open until it says *Setup finished*. It installs only from official sources and checks every download.
3. It asks for **your first name** (what you say on calls). To change it later: open a Command Prompt in `C:\Cue` and run `node scripts\set-name.js YourName`, then restart Cue.
4. Optional: it opens a browser to **sign in to your own Claude account** (cloud replies). The sign-in stays on this PC. To sign in again later: `powershell -ExecutionPolicy Bypass -File scripts\sign-in.ps1 -Provider claude`, then `node scripts\enable-cloud.js claude` to switch cloud replies on. Without it Cue uses a local model only if you installed one (`Setup Cue.bat -WithOllama`).
5. Optional: **Google Drive for desktop**, for a shared folder (call notes out, an updated brief and a call list in). A shared folder first shows up only under **Shared with me** on drive.google.com and does not sync to your PC until you open it there, **Organize**, **Add shortcut**, **My Drive**. Cue looks in all the usual places (every drive letter, "My Drive", "Shared drives"). Point Cue at it with `node scripts\set-sync-folder.js "G:\My Drive\<folder name>"`. Cue only reads and writes files there; it never logs in to Google. If the folder is missing, Cue says so and keeps notes on this PC only.
6. If you have an NVIDIA graphics card it offers an optional faster speech engine (280 MB).
7. The last lines show PASS for each check. A FAIL line says what to do; run **Setup Cue.bat** again.
8. **Import your profile pack** (Settings > Style > Import profile file, or `node scripts\import-profile.js <file>`), then restart Cue.

## Speed check (once, 2 minutes)

Double-click **Speed check.bat**. It measures how long Cue takes from the end of a sentence to the first words on screen.

## Every day

1. Double-click **Cue** on the desktop (or **Start Cue.bat**). First time: allow the microphone.
2. If your profile uses a call list (`call-list\call-list.csv` in the shared folder), say **"I'm going to call <business or owner>"** before you dial: Cue shows a card (*Ready: ...*) with **Undo** and **Pick**, and only that business is added to what the model knows. Two close names show up to three choices: say "the first one" or press **Ctrl+Shift+1 / 2 / 3**. **Ctrl+Shift+K** clears the choice. Phone numbers in that file are dropped the moment it is read and are never shown, stored or sent.
3. Per call, from the call desk: press **Copy for Cue** on the business, then in Cue press **Paste call card** (always on the overlay, with or without a call list; also **Ctrl+V** on the overlay or **Ctrl+Alt+V** from any window). Cue shows *Ready: ...* (first call, follow-up or callback) with any limits in red and gets that one business's facts: first name, trade, city, whether a text was sent, whether you called before, dates. The card's notes and earlier calls appear on your screen only; they are never sent to the model. A card with a stop (do not contact, hold, wrong number ...) is refused with a red **DO NOT CALL**, the earlier card is cleared, and nothing is loaded. A card that is damaged, old-format or from the wrong version is refused and clears the earlier one too. One card, one call: a card pasted while a call is live waits and loads when that call ends; the card clears when the call ends, when you dial someone else, and when you press **End session**. **End session always ends the call**: if you press **Start session** again and dial the next business within seconds, that is a new call with its own note. It is held in memory only and never changes your imported profile (**Paste profile** hands a call card to the same paste). A card more than 12 hours old shows a red warning, then copy a fresh card before dialing. A card with a missing or extra field, a wrong date or an oversized paste is refused the same way (also through **Paste profile**), and clears the earlier card.
   **Limits are enforced on every reply.** With a limit on the card (no text if unanswered, no voicemail, no video or link, owner only), Cue shows a fixed line when nobody has answered, on a voicemail greeting, or until the person on the phone says they are the owner ("this is him", "I'm the owner", "Sam speaking", or "speaking" at the start of the answer right after you ask for the owner by name; "Jane speaking", "Speaking, this is Jane", an assistant, a family member ("I'm the owner's daughter"), "he is out today", "I'll take a message" or your own words do not count; a question or a pause such as "what is this regarding?" or "hold on" does not take it back, only a denial does, such as "I'm not Sam" or "I'm his son"; "my son runs the crew" is not a denial). Once confirmed it holds for the rest of the call, until they say the owner is not there or you press Stop. **On a card with any limit Cue shows approved lines only:** a fixed line, or the profile's own ready line checked against the limits. It never shows free model text there; if no ready line fits you see a plain "no ready line, answer in your own words" note. Keep an eye on the red line.
4. Press **Start session** before the call and **End session** when it is over.
5. After each call Cue writes a short note. It has no audio and no transcript, and the readable note has no phone number. This build keeps no meeting history: it does not save the call's turns anywhere on this PC.
   **End session** ends the call and starts a clean call boundary, but the live transcript stays in memory (on screen) until you press **Clear transcript** or close Cue. **Clear transcript** empties it.
   Notes are saved in `%APPDATA%\Cue\calls` on this PC, and in the shared folder's `notes-in` if one is set.
   If this PC ever had the full Cue app, an old `meetings.json` may be in `%APPDATA%\Cue`. This build never deletes it by itself. To look: `node scripts/upgrade-check.js "%APPDATA%\Cue"`; add `--remove` only if you are sure it is not your full Cue history.
   **Check audio** (toolbar): shows two live bars, Them (the other side) and You, and turns green only when Cue hears both. Run it once each day before the first call. It only looks at loudness: nothing is recorded or sent. Green means sound reaches Cue, not that Phone Link is carrying the call: the first time, press it during a real Phone Link call and watch both bars move.

If the reply model does not answer within 2.5 seconds, Cue shows the ready line, or nothing, and the call goes on.

**Payment:** never take a card number on a call. If someone reads one out, Cue hides it ([CARD]) and never sends it anywhere.

## What leaves this PC, and what sits on it

- **The clipboard.** *Copy for Cue* puts the business's phone number and the caller's free-form notes on the Windows clipboard in plain text until you copy something else. Keep **Windows clipboard history** (Win+V) and **sync across devices** turned **off** (*Settings > System > Clipboard*), and copy something harmless after the call.
- **With cloud replies switched on:** the words of the call go to **your own** model account, with card numbers hidden and **phone numbers and e-mail addresses (typed or read out, such as "five five five ...", "name at site dot com") taken out first**, and so do these facts from a pasted card: business name, first name, trade, city, whether a text was sent and when, how many times you called before and when, the two dates, and the limit sentences. **Never sent:** the phone number, the notes, the earlier-call history. Off by default.
- **Never to any outside service:** call audio.
- **Spoken numbers:** if someone says a phone number or e-mail address aloud it still shows in the live transcript on your screen. Cue removes it from what a model or a note sees: any run of 3 or more digits (typed or spoken), a speaker's digits when they add up to a phone number within about a minute, and anything shaped like an address (an "at", or words joined by "dot"). A price, an amount ("2,500 dollars", "3k"), a count ("150 jobs a year") or a date stays, and so does a lone small number. Said-aloud addresses are masked whole, including spelled-out ones ("e x a m p l e dot com"). This is masking by shape, not a promise about every possible way of saying a number. It is not sent to a model, not written into the readable notes, and the Drive copy has it removed too. The one phone number kept is the card's, on the note **record** (below).
- **With a shared folder set (Google Drive):** per call, one `.json` record and one readable `.md` note in `notes-in`. The record has the outcome, summary, next step, the business name and, for a call started from a pasted card, **the business's phone number** (so the desk can match the call). The readable note has no phone number. No audio, no transcript. Only share that folder with people who may see these numbers (check *Share* on the folder: private to you and the desk), and delete old files from `notes-in` after the desk has read them (every 30 days is a good rule).
- **Where else the phone number sits (retention):** the shared folder's `notes-in`; this PC's `%APPDATA%\Cue\calls\*.jsonl` (the same record, with the same phone number; the readable `.md` there has none); and, on the owner's side, **Call Learner**, which keeps matched records, phone included, in its private database and in its optional JSONL export. Keep matching exports restricted. Learning reports and any general report leave the phone number out.
- The card's id (`card-<business>`) is only a label for the note and is not unique: two businesses with the same name share it. The phone number is what tells them apart.
- No screenshots. No keys or sign-ins.

## The desk link (one-click handoff from the call desk)

- When the call desk's **Call** button is pressed, the desk page hands the call card to Cue **on this PC only** (a small listener on `127.0.0.1`, port 47615, reachable only from this computer). The card is never put in a web address, so it is not in the browser history, and it does not use the clipboard. If Cue is not running, the desk can open it with `cue://wake`; that link carries no data and only opens Cue.
- Only the desk addresses written in your imported profile (`build.settings.deskOrigins`) are accepted, only with the desk's own header, and every card goes through the same strict check as a pasted one. Nothing is logged: the card is not written to any file.
- After the call (End session, or 60 seconds of silence once someone spoke) Cue suggests an outcome from what was said, by fixed word rules on this PC, no model and nothing sent anywhere. It shows the suggestion under the card in the desk's own button words and passes only the outcome name and a number of days back to the desk. You tap the outcome on the desk, not in Cue.
- Cue shows **Waiting for a call from the desk** when idle, and **Connected to the desk** for a few seconds when the desk's "Test Cue connection" works (no note is written for a test).
- The **Desk link** button in the Cue card area turns it off and on (**Turn on desk link** when it is off); the clipboard path (Copy for Cue, then Ctrl+Alt+V) keeps working.
- The first time, Chrome or Edge asks "Look for and connect to devices on your local network?": click **Allow** once. Open Cue once so Windows learns the `cue://` link. Chrome and Edge are the supported browsers.

## If something does not work

| What you see | What to do |
|---|---|
| No words from the other side | The call must play through the PC speakers or headset. Check the output device in Windows Sound settings. |
| No words from you | *Settings > Privacy > Microphone*: allow desktop apps. Pick the right microphone. |
| No replies, only ready lines | Run **Check Cue.bat**. Cloud replies are off until `node scripts\enable-cloud.js claude`; sign in first (step 4). |
| Replies often skipped ("No reply in time") | Try a faster model (`node scripts\enable-cloud.js claude haiku`), close big programs, check the internet. |
| "I'm going to call ..." does nothing | Press Start session first, say it before they answer, say the name clearly; use **Pick** if there is no match. |
| SmartScreen warns about a file | Cue is not code-signed. Only continue if you got the zip from a source you trust. |
| Setup stops with a message | Read the red line, fix that, run **Setup Cue.bat** again. |

This build was tested on a Mac, not on Windows. Do the list in **SMOKE-TEST-WINDOWS.md** once.

Laws on recording calls and on AI help during calls differ by state. You are responsible for telling the person you call what your state and company require.
