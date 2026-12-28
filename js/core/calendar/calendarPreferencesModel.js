const fields = {
  follows: ["calendar_follows", "str", []],
  hidden: ["calendar_hidden_shows", "str", []],
  hideSpoilers: ["calendar_hide_spoilers", "b", true],
  hideWatched: ["calendar_hide_watched", "b", false]
};

export function calendarPreferenceSlot(key, profile = 1) {
  const field = fields[key];
  if (!field) throw new Error("Unknown calendar preference.");
  return field[0] + (Number(profile) > 1 ? "_p" + Number(profile) : "");
}

function valueOf(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw) && "v" in raw ? raw.v : raw;
}

export function decodeCalendarPreferences(data = {}, profile = 1) {
  const result = {};
  for (const [key, [, type, fallback]] of Object.entries(fields)) {
    let value = valueOf(data[calendarPreferenceSlot(key, profile)]);
    if (value === undefined || value === null || value === "") value = fallback;
    if (type === "str") {
      if (typeof value === "string") value = JSON.parse(value);
      if (!Array.isArray(value)) throw new Error("Could not read calendar preferences.");
      result[key] = value.filter(row => row && typeof row === "object" && !Array.isArray(row) && String(row.id || "").trim());
    } else {
      result[key] = value === true || value === "true" || value === 1 || value === "1";
    }
  }
  return result;
}

export function encodeCalendarPreferences(data, state, profile = 1, changed = Object.keys(fields)) {
  const result = { ...data };
  for (const key of changed) {
    const [, type] = fields[key];
    result[calendarPreferenceSlot(key, profile)] = { t: type, v: type === "str" ? JSON.stringify(state[key]) : Boolean(state[key]) };
  }
  return result;
}

export function changeCalendarPreferences(state, action, now = Date.now()) {
  if (action.type === "hideSpoilers" || action.type === "hideWatched") {
    return { state: { ...state, [action.type]: Boolean(action.value) }, changed: [action.type] };
  }
  const target = action.target || {};
  const id = String(target.contentId || target.id || "").trim();
  if (!id || id.length > 500) throw new Error("This item cannot be changed in Calendar.");
  if (action.type === "saveAiring") {
    if (target.type !== "airing" || !target.ch || id !== "air|" + target.ch + "|" + target.start ||
        !Number.isFinite(target.start) || target.start <= 0 || !Number.isFinite(target.stop) ||
        target.stop <= target.start || target.stop <= now || state.follows.some(row => row.id === id && row.type !== "airing")) {
      throw new Error("This airing cannot be added to Calendar.");
    }
    const entry = {id,type:"airing",ch:target.ch,chName:String(target.chName || ""),name:String(target.name || ""),
      start:target.start,stop:target.stop,at:now};
    return {state:{...state,follows:[...state.follows.filter(row => row.id !== id),entry]},changed:["follows"]};
  }
  if (action.type === "removeAiring") {
    if ((target.contentType || target.type) !== "airing" || state.follows.some(row => row.id === id && row.type !== "airing")) {
      throw new Error("This item is not a saved airing.");
    }
    return { state: { ...state, follows: state.follows.filter(row => row.id !== id) }, changed: ["follows"] };
  }
  if (action.type === "hide") {
    const hidden = state.hidden.filter(row => row.id !== id).concat({ id, name: String(target.name || id) });
    return { state: { ...state, hidden }, changed: ["hidden"] };
  }
  if (action.type === "unhide") {
    return { state: { ...state, hidden: state.hidden.filter(row => row.id !== id) }, changed: ["hidden"] };
  }
  if (action.type === "toggleFollow") {
    const type = target.contentType || target.type;
    if (!["series", "movie"].includes(type)) throw new Error("This item cannot be followed here.");
    const wasFollowed = state.follows.some(row => row.id === id);
    const follows = state.follows.filter(row => row.id !== id);
    if (!wasFollowed) follows.push({ id, type, name: String(target.name || id),
      poster: target.poster || "", background: target.background || "", imdb: target.imdb || (/^tt\d+$/.test(id) ? id : ""), at: now });
    return { state: { ...state, follows, hidden: wasFollowed ? state.hidden : state.hidden.filter(row => row.id !== id) },
      changed: wasFollowed ? ["follows"] : ["follows", "hidden"] };
  }
  throw new Error("Unknown calendar action.");
}
