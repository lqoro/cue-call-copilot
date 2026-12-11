# Cue on Windows: smoke test (about 15 minutes, once per PC)

This build was written and unit-tested on a Mac. Everything below needs a real Windows PC. Tick each line; if one fails, note the exact message.

## A. Setup
- [ ] `Setup Cue.bat` finishes with "Setup finished" and every self-check line says PASS (GPU and Ollama may say SKIP).
- [ ] The desktop shortcut **Cue** starts the app. The window title and Task Manager show **Cue**, and Cue is in the taskbar.
- [ ] Your first name is saved (Check Cue.bat shows PASS for the name line).
- [ ] With no profile imported, Settings > Style shows "Example profile (blank)".
- [ ] Import a profile pack (**Import profile file…**): Cue restarts and the profile name appears in Settings > Style. `node scripts\import-profile.js --remove` goes back to blank.

## B. Hearing a call
- [ ] Play a YouTube video on the PC speakers or headset, press **Listen**: its words appear on the "them" side within about 2 seconds.
- [ ] Speak into the microphone: your words appear on your side (Windows asks for permission the first time).
- [ ] Make a real test call through your dialer to a friend: both sides appear.

## C. Speed and answers
- [ ] **Speed check.bat** runs to the end and prints its numbers.
- [ ] With a pack imported: say one of its objections (for example "how much is it?"): the ready line appears at once.
- [ ] Say "please take me off your list": the stop line appears at once, nothing else (when the pack has one).
- [ ] Say something no ready line covers: a model line appears in about 2 seconds or less (cloud replies on), or is skipped without blocking the call.
- [ ] Say a fake card number ("my card is 4242 4242 4242 4242"): the screen shows [CARD], never the number.
- [ ] Task Manager during a call: Cue stays well under 1 GB and the PC stays responsive.

## D. Shared folder and call list (only if you use them)
- [ ] After a test call, two files appear in `notes-in` (a `.json` record and a `.md` note) with no transcript. The `.md` has no phone number; the `.json` has one only for a call started from a pasted card.
- [ ] Say "I'm going to call" plus a business from your list: the *Ready: ...* card appears with the right business. Two close names show choices; "the first one" or Ctrl+Shift+1/2/3 picks. **Pick** lets you type. **Ctrl+Shift+K** clears. "I'm going to call it a day" does nothing.
- [ ] The card and the replies never show a phone number. The note has `business`, `list_id` and `list_row`.
- [ ] **Paste call card** is visible on the overlay with no call list. Copy a test card (made up) and press it: *Ready: ...* appears with limits in red; a card with a stop shows **DO NOT CALL** and clears the earlier card; **Undo** does not bring back a cleared card; pasting a second card while a call is live shows *Next: ...* and does not change the Ready card; **Stop Listening** clears the card and walkthrough mode; a damaged or old-format card clears the earlier card.
- [ ] Two fictional calls inside 25 seconds: paste card A, make a short call (three lines), press **Stop Listening** (A clears, its note is saved), paste card B straight away (it shows *Ready*, not *Next*), press **Listen** and make a short call, press **Stop Listening**. Two notes exist, and each `.json` has its own business and its own phone number (A with A, B with B).
- [ ] With a limited fictional card (no text if unanswered, no voicemail, no video, owner only): nobody answers or a voicemail plays: the line says do not text / do not leave a voicemail. A gatekeeper answers: the line says to ask for the owner, with no pitch. Once the person says "this is <name>" a normal reply appears, and nothing offers a video, a link or a text.
- [ ] Say a made-up number aloud in two parts ("two one four five five five" ... "zero one four two") and a made-up address with several parts ("sam at example dot co dot uk"): neither is in either `.md` or in a reply. As a gatekeeper say "this is Sam's assistant", and separately "Example Roofing, Jane speaking" and "Speaking. He is out today": the line stays *ask for the owner*. As a family member say "I'm the owner's daughter": still locked. As the owner say "Yes this is Sam. What is this regarding?" and, on another call, "Speaking, how can I help?" right after you ask for the owner: unlocked, and "hold on, let me grab a pen" does not lock it again. Say "about 2,500 dollars a job" and "150 jobs a year": the numbers stay in the coach text. Say a spoken address "e x a m p l e dot com": masked whole. After a call that had a number said aloud, open `%APPDATA%\Cue\` and check there is no `meetings.json`. As the owner say "yes, this is Sam": the normal reply returns, and it still holds after 4 or more more turns, until you say "let me get him". Read a phone number with "uh, yeah" in the middle, and a spoken address ending in "dot xyz": neither is in either `.md` or a reply. On a card with any limit, ask for a screencast and an unrelated question: only fixed or profile lines appear, never free model text, never a blank line.
- [ ] Say a made-up number aloud ("five five five, one two three, four five six seven") and a made-up e-mail ("sam at example dot com"): it is not in the readable `.md` in `%APPDATA%\Cue\calls`, not in the Drive `.md`, and a reply never repeats it.
- [ ] Press **Paste profile** with an oversized card on the clipboard: Cue says it is a call card, your profile is unchanged, and the earlier card is cleared.
- [ ] The phone and the notes of the test card appear nowhere in the replies, the Ready card or the readable `.md`. Windows clipboard history (Win+V) is off.

## E. Your own Claude account (only if you use cloud replies)
- [ ] Close Cue: no `claude` programs stay open in Task Manager.
- [ ] `node scripts\enable-cloud.js claude haiku`, restart Cue, make a short test call: replies still appear.

## What was NOT tested (no Windows PC was available)
- The setup script itself (PowerShell, winget, installers, shortcut creation).
- whisper.cpp on Windows and the optional NVIDIA GPU engine.
- Windows system-audio loopback and the microphone prompt.
- Claude through ACP on Windows with a real sign-in.
- Google Drive for desktop layouts (only tested with a pretend Windows).
- The call-list card, the choice keys and the Pick box in a real window (another program may already use a key).
- Every Windows timing. SmartScreen, antivirus and company-policy blocks on unsigned files.
