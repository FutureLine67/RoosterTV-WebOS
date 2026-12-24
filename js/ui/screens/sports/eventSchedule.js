const REGIONS = ["US", "UK", "IE", "CA", "AU", "OTHER"];
export const EVENT_PAGE_SIZE = 30;

export function deviceSportsRegion(language = "") {
  const country = String(language).split(/[-_]/).pop().toUpperCase();
  return ({GB:"UK", NZ:"AU", PR:"US"})[country] || (REGIONS.includes(country) ? country : "OTHER");
}

export function leagueShown(league, settings) {
  const regional = league.regions.includes(settings.region);
  return regional ? !settings.hiddenLeagues.includes(league.id) : settings.hiddenLeagues.includes("+" + league.id);
}

export function activeEventLeagues(leagues, settings, follows = []) {
  const followed = new Set(follows.map(team => team.leagueId));
  return leagues.filter(league => followed.has(league.id) || leagueShown(league, settings));
}

export function setLeagueShown(league, settings, on) {
  const hidden = new Set(settings.hiddenLeagues);
  hidden.delete(league.id);
  hidden.delete("+" + league.id);
  if (!on && league.regions.includes(settings.region)) hidden.add(league.id);
  if (on && !league.regions.includes(settings.region)) hidden.add("+" + league.id);
  return {...settings, hiddenLeagues:[...hidden]};
}

export function eventPage(events, {sport = "all", league = "all", page = 0, focusId = null} = {}) {
  const filtered = events.filter(event => (sport === "all" || event.sport === sport) && (league === "all" || event.leagueId === league));
  const rank = {in:0, pre:1, post:2};
  filtered.sort((a,b) => (rank[a.state] ?? 3) - (rank[b.state] ?? 3) || new Date(a.start) - new Date(b.start));
  const anchor = focusId ? filtered.findIndex(event => event.id === focusId) : -1;
  const start = Math.max(0, Math.min(anchor < 0 ? page : Math.floor(anchor / EVENT_PAGE_SIZE), Math.ceil(filtered.length / EVENT_PAGE_SIZE) - 1)) * EVENT_PAGE_SIZE;
  return {items:filtered.slice(start, start + EVENT_PAGE_SIZE), total:filtered.length, start};
}

// Android's foreground cadence: live/near kickoff every 30 s, other leagues 5 min.
// Only the selected day's enabled feeds are candidates; checked includes failed attempts.
export function dueEventLeagues(leagues, events, checked, date, now = Date.now()) {
  const fast = new Set();
  for (const event of events) {
    const start = Date.parse(event.start);
    if (event.state === "in" || (event.state === "pre" && start >= now - 900000 && start <= now + 600000)) fast.add(event.leagueId);
  }
  return leagues.filter(league => league.espnPath && now - (checked.get(date + ":" + league.id) ?? 0) >= (fast.has(league.id) ? 30000 : 300000));
}

// Keep only compact event models. Raw ESPN responses are released after parsing.
// Two workers and a bounded cache avoid downloading every league/day at startup.
export async function loadEventSchedule({leagues, date, current, mapEvent, cache = new Map(), checked = new Map(), initialEvents = [], force = false, fetchImpl = fetch, signal, onUpdate = () => {}}) {
  const feeds = leagues.filter(league => league.espnPath);
  const events = new Map(initialEvents.map(event => [event.leagueId + ":" + event.id,event]));
  let next = 0, completed = 0, failures = 0;
  let lastNotification = 0;
  const notify = () => {
    if (completed !== feeds.length && Date.now() - lastNotification < 120) return;
    lastNotification = Date.now();
    onUpdate({events:[...events.values()], completed, total:feeds.length, failures});
  };
  async function worker() {
    while (next < feeds.length && current()) {
      const league = feeds[next++];
      const key = date + ":" + league.id;
      let items;
      try {
        const saved = cache.get(key);
        if (!force && saved?.expires > Date.now()) {
          items = saved.items;
          checked.set(key, saved.expires - 120000);
        }
        else {
          const response = await fetchImpl(`https://site.api.espn.com/apis/site/v2/sports/${league.espnPath}/scoreboard?dates=${date}&limit=1000${league.query || ""}`, {signal});
          if (!response.ok) throw new Error("Schedule unavailable");
          const data = await response.json();
          if (!current()) return;
          items = (data.events || []).map(event => mapEvent(event, league)).filter(Boolean);
          cache.delete(key);
          const updated = Date.now();
          checked.set(key, updated);
          cache.set(key, {expires:updated + 120000, items});
          let count = [...cache.values()].reduce((sum, entry) => sum + entry.items.length, 0);
          while (cache.size > 96 || (count > 1500 && cache.size > 1)) {
            const oldest = cache.keys().next().value;
            count -= cache.get(oldest).items.length;
            cache.delete(oldest);
          }
        }
      } catch {
        if (!current()) return;
        checked.set(key, Date.now());
        failures++;
        items = null; // A failed quiet refresh must retain the last successful games.
      }
      if (!current()) return;
      if (items) {
        for (const [key,event] of events) if (event.leagueId === league.id) events.delete(key);
        for (const item of items) events.set(league.id + ":" + item.id, item);
      }
      completed++;
      notify();
    }
  }
  await Promise.all([worker(), worker()]);
  if (current() && !feeds.length) notify();
}
