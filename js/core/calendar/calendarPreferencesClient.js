import {decodeCalendarPreferences,encodeCalendarPreferences,changeCalendarPreferences} from "./calendarPreferencesModel.js";

// Dependencies are injected so profile changes and revision conflicts can be
// exercised without account credentials or a running application.
export function createCalendarPreferencesClient({context, fetchImpl, storage, url, anonKey, timeoutMs = 20000}) {
  let writes = Promise.resolve();
  const owner = value => [value.authenticated, value.user || "", value.session, value.profile].join("|");
  const capture = () => ({...context()});
  function check(expected, signal) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    if (owner(context()) !== owner(expected)) throw new Error("Profile changed.");
  }
  async function request(expected, options, signal) {
    check(expected, signal);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, {once:true});
    const timer = setTimeout(abort, timeoutMs);
    try {
      const response = await fetchImpl(url, {...options, credentials:"omit", cache:"no-store", redirect:"error", signal:controller.signal});
      const data = !options.method && response.ok ? await response.json() : null;
      check(expected, signal);
      return {ok:response.ok,status:response.status,data};
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  async function transact(expected, action, signal) {
    check(expected, signal);
    const profile = Number(expected.profile) || 1;
    if (!expected.authenticated) {
      const key = "roostertv:guest:calendar:" + profile;
      const prefsKey = "roostertv:guest:calendar-prefs:" + profile;
      const prefs = JSON.parse(storage.getItem(prefsKey) || "{}");
      const data = encodeCalendarPreferences({}, {...decodeCalendarPreferences(), ...prefs,
        follows:JSON.parse(storage.getItem(key) || "[]")}, profile);
      const state = decodeCalendarPreferences(data, profile);
      if (!action) return state;
      const next = changeCalendarPreferences(state, action).state;
      check(expected, signal);
      // Keep compatibility with guideAirings' existing guest follows key.
      storage.setItem(prefsKey, JSON.stringify({hidden:next.hidden,hideSpoilers:next.hideSpoilers,hideWatched:next.hideWatched}));
      storage.setItem(key, JSON.stringify(next.follows));
      return next;
    }
    const headers = {Authorization:"Bearer " + expected.token, apikey:anonKey};
    const response = await request(expected, {headers}, signal);
    if (!response.ok && response.status !== 404) throw new Error("Could not load Calendar preferences.");
    const setup = response.status === 404 ? {revision:0,data:{}} : response.data;
    check(expected, signal);
    if (!setup.data || typeof setup.data !== "object" || Array.isArray(setup.data)) throw new Error("Could not read Calendar preferences.");
    const state = decodeCalendarPreferences(setup.data, profile);
    if (!action) return state;
    const next = changeCalendarPreferences(state, action);
    const result = await request(expected, {method:"PUT", headers:{...headers,"Content-Type":"application/json"},
      body:JSON.stringify({data:encodeCalendarPreferences(setup.data,next.state,profile,next.changed),baseRevision:setup.revision,device:"smart-tv"})}, signal);
    if (!result.ok) throw new Error("Could not save Calendar preferences. Try again.");
    check(expected, signal);
    return next.state;
  }
  return {
    load({signal} = {}) {return transact(capture(), null, signal)},
    change(action, {signal} = {}) {
      const expected = capture();
      const result = writes.then(() => transact(expected, action, signal));
      // A failed edit must not block subsequent retries.
      writes = result.catch(() => {});
      return result;
    }
  };
}
