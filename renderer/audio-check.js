// audio-check.js — "Check audio": live levels for both channels ("Them" = the other side, "You" = your mic) and one plain verdict.
// Pure logic, no audio is stored or sent: it only looks at how loud each 16-bit frame is. Used by the renderer and by the tests.
(function (root) {
  const THRESHOLD = 0.012;      // RMS (0..1) above which a frame counts as sound
  const NEED_MS = 600;          // total time above the threshold before a side counts as heard
  const STALE_MS = 400;         // a level bar falls back to 0 after this long without frames
  const WAIT_MS = 15000;        // after this long of listening, say what is missing

  const rmsOf = (frame) => {
    const n = frame && frame.length ? frame.length : 0;
    if (!n) return 0;
    let sum = 0;
    for (let i = 0; i < n; i++) { const v = frame[i] / 32768; sum += v * v; }
    return Math.sqrt(sum / n);
  };

  function createAudioCheck({ now = Date.now, rate = 16000 } = {}) {
    const mk = () => ({ level: 0, last: 0, soundMs: 0, frames: 0 });
    const ch = { them: mk(), you: mk() };
    let startedAt = 0;
    return {
      /** Starts a check: forgets the earlier one. */
      start() { startedAt = now(); ch.them = mk(); ch.you = mk(); },
      get running() { return startedAt > 0; },
      stop() { startedAt = 0; },
      /** A frame of 16-bit samples (Int16Array or array) from one side. */
      feed(side, frame) {
        const c = ch[side]; if (!c) return;
        const r = rmsOf(frame);
        c.level = Math.min(1, r * 4); c.last = now(); c.frames++;
        if (startedAt && r >= THRESHOLD) c.soundMs += (frame.length / rate) * 1000;
      },
      /** { them:{level,heard,frames}, you:{...}, verdict, text } */
      status() {
        const t = now();
        const side = (c) => ({ level: t - c.last > STALE_MS ? 0 : c.level, heard: c.soundMs >= NEED_MS, frames: c.frames });
        const them = side(ch.them), you = side(ch.you);
        let verdict = 'idle', text = 'Press Start session, then press Check audio.';
        if (startedAt) {
          const waited = t - startedAt;
          if (them.heard && you.heard) { verdict = 'ok'; text = 'Audio is good: Cue hears the other side and you.'; }
          else if (!them.frames && !you.frames) {
            verdict = waited > 3000 ? 'no_audio' : 'listening';
            text = verdict === 'no_audio' ? 'Cue hears nothing. Press Start session first, then check the microphone and speaker settings.' : 'Listening. Say something, then have the other side speak.';
          } else if (waited < WAIT_MS) {
            verdict = 'listening';
            text = !you.heard && !them.heard ? 'Listening. Say a few words, then have the other side speak.' : !you.heard ? 'Good, Cue hears the other side. Now say a few words.' : 'Good, Cue hears you. Now have the other side speak (play a video, or call your other phone).';
          } else if (!them.heard && you.heard) {
            verdict = 'need_them'; text = ch.them.frames ? 'Cue hears you but not the other side. Set your headset as the default speaker and microphone in sound settings (on a Mac, allow Screen & System Audio Recording, then restart Cue).' : 'Cue is not getting the other side at all. Press Start session, and allow audio sharing if asked.';
          } else if (!you.heard && them.heard) {
            verdict = 'need_you'; text = 'Cue hears the other side but not you. Check that the microphone is on, allowed for Cue, and set as the default input.';
          } else { verdict = 'no_audio'; text = 'Cue hears neither side. Check the headset is the default speaker and microphone, and the microphone is allowed for Cue.'; }
        }
        return { them, you, verdict, text };
      }
    };
  }
  const api = { createAudioCheck, rmsOf, THRESHOLD, NEED_MS, WAIT_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CueAudioCheck = api;
})(typeof window !== 'undefined' ? window : globalThis);
