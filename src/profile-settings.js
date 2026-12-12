// profile-settings.js — whose value wins for a setting the imported profile also sets (build.settings): the PROFILE's, unless the
// person changed that setting themselves in Cue. Cue writes its whole settings object on the first save, so a saved value alone cannot
// tell "the person chose this" from "this is the default". The saved file therefore lists the keys the person really changed (__userSet).
const USER_SET = '__userSet';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** defaults + profile + saved, where a saved value for a profile-set key only wins if the person set it (or the file predates this list). */
function mergeSettings(deepMerge, defaults, profile, saved) {
  const base = deepMerge(defaults, profile || {});
  if (!saved || typeof saved !== 'object') return Object.assign(base, { [USER_SET]: [] });
  // an older file has no list: a saved value that equals the plain default is not a choice, anything else is
  const userSet = new Set(Array.isArray(saved[USER_SET]) ? saved[USER_SET] : Object.keys(saved).filter((k) => k !== USER_SET && !same(saved[k], defaults[k])));
  const out = deepMerge(base, saved);
  for (const k of Object.keys(profile || {})) if (!userSet.has(k)) out[k] = base[k];
  out[USER_SET] = [...userSet];
  return out;
}

/** The list of keys the person changed: the old list plus every top-level key whose value this change alters. */
function markUserSet(before, after, list) {
  const out = new Set(Array.isArray(list) ? list : []);
  for (const k of Object.keys(after || {})) if (k !== USER_SET && !same((before || {})[k], after[k])) out.add(k);
  return [...out];
}

module.exports = { mergeSettings, markUserSet, USER_SET };
