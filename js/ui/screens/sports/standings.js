import {readLocalCatalog} from "./localChannelDiscovery.js";
import {calendarScopeKey} from "../../../core/calendar/calendarScope.js";
export function standingsGroups(data, leagueName) {
  const groups = [];
  const pending = [data];
  while (pending.length) {
    const node = pending.shift();
    if (!node || typeof node !== "object") continue;
    const entries = node.standings?.entries;
    if (Array.isArray(entries) && entries.length) {
      const columns = [];
      const rows = entries.map((entry, index) => {
        const team = entry.team || entry.athlete;
        if (!team) return null;
        const stats = {};
        for (const stat of entry.stats || []) {
          if (!stat.name || Object.prototype.hasOwnProperty.call(stats, stat.name)) continue;
          stats[stat.name] = String(stat.displayValue ?? stat.summary ?? stat.value ?? "—");
          if (!columns.some(column => column.key === stat.name)) {
            columns.push({key:stat.name, label:stat.abbreviation || stat.shortDisplayName || stat.displayName || stat.name});
          }
        }
        return {id:String(team.id || index), name:team.displayName || team.fullName || team.name || "Team", stats};
      }).filter(Boolean);
      const priority = ["gamesPlayed", "wins", "losses", "ties", "otLosses", "points", "championshipPts", "winPercent", "gamesBehind", "pointDifferential", "differential", "pointsFor", "pointsAgainst", "streak"];
      const preferred = priority.map(key => columns.find(column => column.key === key)).filter(Boolean);
      const ordered = [...preferred, ...columns.filter(column => !priority.includes(column.key))];
      const displayed = ordered.filter((column, index) => ordered.findIndex(item => item.label === column.label) === index).slice(0, 8);
      groups.push({name:node.name || leagueName, columns:displayed, rows});
    }
    if (Array.isArray(node.children)) pending.push(...node.children);
  }
  return groups;
}

function escape(value) {
  return String(value).replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
}

export async function loadStandings(screen, league) {
  const state = screen.state;
  if (!state || !league) return;
  state.tableAbort?.abort();
  const controller = new AbortController();
  state.tableAbort = controller;
  const owner = calendarScopeKey();
  const request = (state.tableRequest || 0) + 1;
  const current = () => screen.state === state && request === state.tableRequest && owner === calendarScopeKey();
  const timeout = setTimeout(() => controller.abort(), 20000);
  Object.assign(state, {tableRequest:request, tableLeague:league, tablePage:0, tableGroup:0, standings:[], tableStatus:"Loading standings…"});
  screen.renderContent();
  try {
    const divisions = ["football/nfl","basketball/nba","hockey/nhl","baseball/mlb"].includes(league.id) ? "?level=3" : "";
    const response = await fetch("https://site.api.espn.com/apis/v2/sports/" + league.id + "/standings" + divisions, {signal:controller.signal,credentials:"omit",redirect:"error"});
    if (!response.ok) throw new Error();
    const data = await readLocalCatalog(response);
    if (!current()) return;
    state.standings = standingsGroups(data, league.name);
    state.tableStatus = state.standings.length ? "" : "No standings available for this league.";
  } catch {
    if (!current()) return;
    state.tableStatus = "Standings could not load. Select Refresh to retry.";
  } finally {
    clearTimeout(timeout);
    if (state.tableAbort === controller) state.tableAbort = null;
  }
  if (current() && state.tables) {
    screen.renderContent();
    screen.container.querySelector('[data-standings="league"]')?.focus();
  } else if (current() && !state.localMode && !state.allEvents && !state.networks && !state.choosing) {
    const focused = document.activeElement?.dataset.myFocus;
    screen.renderContent();
    if (focused) [...screen.container.querySelectorAll('[data-my-focus]')].find(node => node.dataset.myFocus === focused)?.focus();
  }
}

export function renderStandings(screen, content, leagues) {
  const state = screen.state;
  const league = state.tableLeague || leagues[0];
  const groups = state.standings || [];
  const group = groups[state.tableGroup || 0];
  const start = (state.tablePage || 0) * 30;
  content.innerHTML = `<h2>Tables</h2><label>League <select class="live-tv-button" data-standings="league">${leagues.filter(item => /^[a-z.-]+\/[a-z0-9.-]+$/i.test(item.id)).map(item =>
    `<option value="${escape(item.id)}"${item.id === league.id ? " selected" : ""}>${escape(item.name)}</option>`).join("")}</select></label>
    ${groups.length > 1 ? `<label>Group <select class="live-tv-button" data-standings="group">${groups.map((item,index) =>
      `<option value="${index}"${index === (state.tableGroup || 0) ? " selected" : ""}>${escape(item.name)}</option>`).join("")}</select></label>` : ""}
    ${state.tableStatus ? `<p role="status">${escape(state.tableStatus)}</p>` : group ? `<h3>${escape(group.name)}</h3>
      <div style="overflow-x:auto"><table style="width:100%;border-spacing:18px"><thead><tr><th scope="col">Team</th>${group.columns.map(column => `<th scope="col">${escape(column.label)}</th>`).join("")}</tr></thead>
      <tbody>${group.rows.slice(start,start+30).map(row => `<tr><th scope="row">${escape(row.name)}</th>${group.columns.map(column => `<td>${escape(row.stats[column.key] || "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
      ${start ? '<button class="live-tv-button" data-table-page="previous">Previous teams</button>' : ""}
      ${start+30 < group.rows.length ? '<button class="live-tv-button" data-table-page="next">More teams</button>' : ""}` : ""}`;
  content.querySelector('[data-standings="league"]').onchange = event => loadStandings(screen, leagues.find(item => item.id === event.target.value));
  const picker = content.querySelector('[data-standings="group"]');
  if (picker) picker.onchange = event => {
    state.tableGroup = Number(event.target.value); state.tablePage = 0;
    screen.renderContent();
    content.querySelector('[data-standings="group"]')?.focus();
  };
  content.querySelectorAll('[data-table-page]').forEach(button => {
    button.onclick = () => {
      state.tablePage = Math.max(0, (state.tablePage || 0) + (button.dataset.tablePage === "next" ? 1 : -1));
      screen.renderContent();
      content.querySelector('[data-standings="league"]')?.focus();
    };
  });
}
