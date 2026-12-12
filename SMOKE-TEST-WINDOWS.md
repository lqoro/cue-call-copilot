# Cue on Windows: smoke test (about 15 minutes, once per PC)

This build was written and unit-tested on a Mac. Everything below needs a real Windows PC. Tick each line; if one fails, note the exact message.

## A. Setup
- [ ] `Setup Cue.bat` finishes with "Setup finished" and every self-check line says PASS (GPU and Ollama may say SKIP).
- [ ] The desktop shortcut **Cue** starts the app. The window title and Task Manager show **Cue**, and Cue is in the taskbar.
- [ ] Your first name is saved (Check Cue.bat shows PASS for the name line).
- [ ] With no profile imported, Settings > Style shows "Example profile (blank)".
- [ ] Import a profile pack (**Import profile file…**): Cue restarts and the profile name appears in Settings > Style. `node scripts\import-profile.js --remove` goes back to blank.

## B. Hearing a call
- [ ] Play a YouTube video on the PC speakers or headset, press **Start session**: its words appear on the "them" side within about 2 seconds.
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
- [ ] **Paste call card** is visible on the overlay with no call list. Copy a test card (made up) and press it: *Ready: ...* appears with limits in red; a card with a stop shows **DO NOT CALL** and clears the earlier card; **Undo** does not bring back a cleared card; pasting a second card while a call is live shows *Next: ...* and does not change the Ready card; **End session** clears the card and walkthrough mode; a damaged or old-format card clears the earlier card.
- [ ] Two fictional calls inside 25 seconds: paste card A, make a short call (three lines), press **End session** (A clears, its note is saved), paste card B straight away (it shows *Ready*, not *Next*), press **Start session** and make a short call, press **End session**. Two notes exist, and each `.json` has its own business and its own phone number (A with A, B with B).
- [ ] With a limited fictional card (no text if unanswered, no voicemail, no video, owner only): nobody answers or a voicemail plays: the line says do not text / do not leave a voicemail. A gatekeeper answers: the line says to ask for the owner, with no pitch. Once the person says "this is <name>" a normal reply appears, and nothing offers a video, a link or a text.
- [ ] Say a made-up number aloud in two parts ("two one four five five five" ... "zero one four two") and a made-up address with several parts ("sam at example dot co dot uk"): neither is in either `.md` or in a reply. As a gatekeeper say "this is Sam's assistant", and separately "Example Roofing, Jane speaking" and "Speaking. He is out today": the line stays *ask for the owner*. As a family member say "I'm the owner's daughter": still locked. As the owner say "Yes this is Sam. What is this regarding?" and, on another call, "Speaking, how can I help?" right after you ask for the owner: unlocked, and "hold on, let me grab a pen" does not lock it again. Say "about 2,500 dollars a job" and "150 jobs a year": the numbers stay in the coach text. Say a spoken address "e x a m p l e dot com": masked whole. After a call that had a number said aloud, open `%APPDATA%\Cue\` and check there is no `meetings.json`. As the owner say "yes, this is Sam": the normal reply returns, and it still holds after 4 or more more turns, until you say "let me get him". Read a phone number with "uh, yeah" in the middle, and a spoken address ending in "dot xyz": neither is in either `.md` or a reply. On a card with any limit, ask for a screencast and an unrelated question: only fixed or profile lines appear, never free model text, never a blank line.
- [ ] Say a made-up number aloud ("five five five, one two three, four five six seven") and a made-up e-mail ("sam at example dot com"): it is not in the readable `.md` in `%APPDATA%\Cue\calls`, not in the Drive `.md`, and a reply never repeats it.
- [ ] Press **Paste profile** with an oversized card on the clipboard: Cue says it is a call card, your profile is unchanged, and the earlier card is cleared.
- [ ] The phone and the notes of the test card appear nowhere in the replies, the Ready card or the readable `.md`. Windows clipboard history (Win+V) is off.

## E. Your own Claude account (only if you use cloud replies)
- [ ] Close Cue: no `claude` programs stay open in Task Manager.
- [ ] `node scripts\enable-cloud.js claude haiku`, restart Cue, make a short test call: replies still appear.

## F. Round-6 reproductions (fictional data only)

1. Owner only: with an owner-only card for "Sam", say as the caller "May I speak to Sam?" and answer "Speaking, this is Jane." The ready line must stay locked. Answer "Speaking with Jane" after "Is this the business?": locked. Answer "Speaking." after asking for Sam: unlocked; then "Actually, I'm not Sam": locked again; "My son runs the crew" must NOT lock it.
2. Phone: say "My phone number is 2,025,550,101" and "our jobs run 2,500 dollars, 150 jobs a year". Neither the coach, the local note in `%APPDATA%\Cue\calls` nor the Drive copy may hold the number; the price and count stay. Say "sam at h p dot com": the whole address is hidden.
3. Clean install: no `meetings.json` appears in `%APPDATA%\Cue`. Existing install: put a made-up `meetings.json` there, start Cue: it is still there, and `node scripts/upgrade-check.js "%APPDATA%\Cue"` reports it.
4. Run the clipboard paste, hotkeys, End/Start session, **Clear transcript** and note export checks above.
5. Desk link, profile addresses: open Cue, change any setting, import the profile, restart Cue, then press **Test Cue connection** on the desk. It must say connected (the profile's desk address must survive Cue's own saved settings). Also on an upgraded PC (a 0.3.2 settings file already exists): install 0.3.3 or later over it, import the profile, restart, and check the profile's cloud setting and model list apply (nothing you never changed in Cue may block them).
6. Desk link, refused card: send a card for business A (Ready shows A), then send a do-not-contact, an old (13 hours) and a damaged card for B from the desk. Each time A must disappear from Cue. Also: while a call is live, a bad card must not end it (the desk shows busy); and after a call ended, a bad card must not erase the suggested outcome that has not been tapped yet. Also: press **Call** on the desk (Ready shows the business), then **Skip** or **Next** without starting a session: Cue's Ready row must empty. During a live call, Skip/Next must not change the call.
7. Owner only, same breath: "Speaking. Sam is out right now.", "Speaking, Jane here." and "speaking, this is jane" must stay locked; "This is Sam." followed by "Let me check my calendar" must stay unlocked.

8. **Check audio** (toolbar button): press **Start session**, press **Check audio**, speak: the **You** bar moves; play a video or call your other phone: the **Them** bar moves; both ticks and the green message appear. Unplug or mute one side: the message names the missing side. This only proves sound reaches Cue (any system sound turns **Them** green, any hum turns **You** green), not the Phone Link call path: so also place a real call through Phone Link to your own other phone, press **Check audio** during it, and confirm both bars move with that call's voices. On a Mac (later): Screen & System Audio Recording and Microphone must be allowed.

## What was NOT tested (no Windows PC was available)
- The setup script itself (PowerShell, winget, installers, shortcut creation).
- whisper.cpp on Windows and the optional NVIDIA GPU engine.
- Windows system-audio loopback and the microphone prompt.
- Claude through ACP on Windows with a real sign-in.
- Google Drive for desktop layouts (only tested with a pretend Windows).
- The call-list card, the choice keys and the Pick box in a real window (another program may already use a key).
- Every Windows timing. SmartScreen, antivirus and company-policy blocks on unsigned files.
- [ ] Desk link (Chrome and Edge, a desk address in the imported profile): start Cue, on the desk press **Test Cue connection**: green tick, Cue shows "Connected to the desk" for about 8 seconds, no call note appears. Press **Call** on a business: the card is Ready in Cue with no paste and nothing on the clipboard; tel: opens Phone Link (or the chosen dialer). Close Cue and press Call: the desk starts it with `cue://wake` and then hands the card over. Press Stop in Cue: the desk shows Cue's suggested outcome in the same words; a never-answered call suggests *No answer*. While a call is running, Call on the desk says to finish the call in Cue first. With "Desk link is off", the desk says so and Cue shows a **Turn on desk link** button. A web page from any other address cannot read or send anything (open DevTools on any other site and try `fetch('http://127.0.0.1:47615/v1/hello')`: blocked). Block the browser's local-network question once and check the desk offers Copy for Cue instead.
- [ ] Phone Link audio: pair the phone, call a friend from the desk with a headset set as Windows default output **and** input. Cue hears both sides (the other side in the transcript, your own voice as "you"). If not, check Windows Sound settings and the Bluetooth "Hands-free" device.

