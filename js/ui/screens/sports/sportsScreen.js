import {SportsPreview} from "./sportsPreview.js";
import { matchSportsChannels as matchChannels } from "./channelMatching.js";
import { Router } from "../../navigation/routerState.js";
import { ScreenUtils } from "../../navigation/screen.js";
import {
  bindBroadcastNavigation,
  renderBroadcastNavigation,
  broadcastKeyDown
} from "../../components/broadcastNavigation.js";
import { AuthManager } from "../../../core/auth/authManager.js";
import { SessionStore } from "../../../core/storage/sessionStore.js";
import { ProfileManager } from "../../../core/profile/profileManager.js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "../../../config.js";
import { liveHlsProxyUrl } from "../../../core/streams/liveStreamUrl.js";
import { localStations } from "../../../localStations.js";
import {discoverLocalChannels,localSearchText,readLocalCatalog} from "./localChannelDiscovery.js";
import {discoverSportsChannels,matchNetworkChannels,sportsChannelKey} from "./sportsChannelDiscovery.js";
import { importM3u } from "../../../liveTvParsers.js";
import { guestIptv } from "../../../core/profile/sourceSetup.js";
import leagues from "./sportsLeagues.json";
import networks from "./leagueNetworks.json";
import { loadStandings, renderStandings } from "./standings.js";
import {createMySportsSources} from "./mySportsSources.js";
import {renderMySports} from "./mySportsView.js";
import { activeEventLeagues, deviceSportsRegion, leagueShown, setLeagueShown, eventPage, loadEventSchedule, dueEventLeagues } from "./eventSchedule.js";
import {calendarScopeKey} from "../../../core/calendar/calendarScope.js";
import {liveChannelIdentity} from "../../../core/calendar/liveChannelIdentity.js";
import {liveGuideHistoryOwner} from "../../../core/profile/liveGuideHistory.js";

const API_BASE = `${SUPABASE_URL}/functions/v1/livetv-cloud/v1`;
const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports/";
const mySportsSources = createMySportsSources({leagues});
const HOME_FIRST_SPORTS = new Set(["Football", "Rugby", "Cricket", "Aussie Rules", "Handball"]);

function orderedSides(game) {
  return HOME_FIRST_SPORTS.has(game.sport) ? [game.home, game.away] : [game.away, game.home];
}

function gameTitle(game, short = true) {
  const names = orderedSides(game).map(side => short ? side.shortName || side.name : side.name);
  return names.join(HOME_FIRST_SPORTS.has(game.sport) ? " v " : " at ");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalize(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function colorHex(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return `#${(value & 0xffffff).toString(16).padStart(6, "0")}`;
  }
  const text = String(value ?? "").trim();
  return /^#[0-9a-f]{6}$/i.test(text) ? text : "";
}

function followFamily(leagueId) {
  const id = String(leagueId || "");
  if (id.startsWith("tsdb/")) return "tsdb";
  if (id.startsWith("soccer/")) return "soccer";
  if (id.startsWith("rugby/")) return "rugby";
  if (id.startsWith("lacrosse/")) return "lacrosse";
  return id;
}

function parseFollow(raw) {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const leagueId = String(value.l || "").trim().slice(0, 40);
  const name = String(value.n || "").trim().slice(0, 60);
  if (!leagueId || !name) return null;
  const teamId = String(value.id || "").trim().slice(0, 20);
  const abbr = String(value.a || "").trim().slice(0, 6).toUpperCase();
  return {
    key: `${followFamily(leagueId)}:${teamId || abbr || name}`,
    leagueId,
    teamId,
    name,
    abbr,
    logo: /^https:\/\//i.test(String(value.logo || "")) ? String(value.logo).slice(0, 400) : "",
    color: colorHex(value.c),
    sport: leagues.find(league=>league.id===leagueId)?.sport || String(value.s || "").slice(0, 40),
    league: String(value.k || value.league || "").slice(0, 40)
  };
}

function espnDate(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function dateLabel(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return `Today ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `Tomorrow ${time}`;
  return `${date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} ${time}`;
}

function broadcastNames(competition) {
  if (!Array.isArray(competition?.broadcasts)) return [];
  return [...new Set(
    competition.broadcasts
      .flatMap((entry) => (Array.isArray(entry?.names) ? entry.names : []))
      .map((name) => String(name || "").trim())
      .filter(Boolean)
  )];
}

function sideOf(competitor, home) {
  const team = competitor?.team || {};
  const records = Array.isArray(competitor?.records) ? competitor.records : [];
  const record = String(
    records.find((row) => /overall|total/i.test(`${row?.type || ""} ${row?.name || ""}`))?.summary ||
      records[0]?.summary ||
      ""
  ).slice(0, 24);
  return {
    home,
    id: String(team.id || ""),
    name: String(team.displayName || team.name || "Team").slice(0, 64),
    shortName: String(team.shortDisplayName || team.name || team.displayName || "Team").slice(0, 40),
    abbr: String(team.abbreviation || "").toUpperCase().slice(0, 6),
    logo: /^https:\/\//i.test(String(team.logo || "")) ? String(team.logo) : "",
    color: colorHex(team.color),
    score: competitor?.score == null ? "" : String(competitor.score).slice(0, 8),
    record,
    winner: competitor?.winner === true
  };
}

function hasFollow(side, team) {
  if (!side || !team) return false;
  if (side.id && team.teamId && side.id === team.teamId) return true;
  const abbr = side.abbr && team.abbr && side.abbr === team.abbr;
  const name = normalize(side.name) === normalize(team.name);
  return Boolean(abbr || name);
}

function eventFromEspn(event, league, follows) {
  const competition = Array.isArray(event?.competitions) ? event.competitions[0] : null;
  const competitors = Array.isArray(competition?.competitors) ? competition.competitors : [];
  let home = null;
  let away = null;
  for (const competitor of competitors) {
    const side = sideOf(competitor, competitor?.homeAway === "home");
    if (side.home && !home) home = side;
    else if (!side.home && !away) away = side;
    else if (!home) home = side;
    else if (!away) away = side;
  }
  if (!home || !away) return null;
  if (follows && !follows.some(team => team.leagueId === league.id && (hasFollow(home, team) || hasFollow(away, team)))) return null;
  const status = event?.status?.type || {};
  return {
    id: String(event?.id || competition?.id || `${league.id}:${event?.date}`),
    leagueId: league.id,
    leagueName: league.name,
    leagueShort: league.short,
    sport: league.sport,
    start: String(event?.date || competition?.date || ""),
    state: String(status.state || "pre"),
    status: String(status.shortDetail || status.detail || ""),
    broadcast: broadcastNames(competition),
    venue: String(competition?.venue?.fullName || "").slice(0, 80),
    home,
    away,
    teams: [home, away]
  };
}

export const SportsScreen = {
  ...SportsPreview,
  container: null,
  state: null,
  clickHandler: null,

  getRouteStateKey() {return "route:rooster-broadcast:"+Router.getCurrent();},

  captureRouteState() {
    const state=this.state;if(!state||state.loading)return null;
    const fields=["sources","follows","games","channels","hiddenGroups","hiddenChannels","gameMatches","gameMatchFailures",
      "market","localMatchedChannels","localSelected","localQuery","localPage","localStationPage","localDiscoveryWarning","localDiscoveryFailed",
      "allEvents","eventSport","eventLeague","eventDay","eventPage","events","eventCache","eventChecked","eventSettings",
      "teamKey","mySport","networks","calendarReturn","myTeamPage","myRowStarts","myRowPages","myHeroIndex","tableLeague","standings","tableStatus","gameReturnFocus"];
    const data={};for(const field of fields)if(state[field]!==undefined)data[field]=state[field];
    const focus=document.activeElement?.dataset||{};
    return {scope:calendarScopeKey(),savedAt:Date.now(),data,game:this.container?.querySelector("#sports-game-dialog")?.dataset.game,
      focus:{sportsAction:focus.sportsAction,source:focus.source,channel:focus.channel,game:focus.game,localStation:focus.localStation,myFocus:focus.myFocus}};
  },

  async mount(params={},context={}) {
    const localMode = Router.getCurrent() === "local";
    this.container = document.getElementById(localMode ? "local" : "sports");
    if (!this.container) return;
    ScreenUtils.show(this.container);
    this.state = {
      authState: AuthManager.getAuthState(),
      localMode,
      guest: AuthManager.isAuthenticated ? null : guestIptv(ProfileManager.getActiveProfileId()),
      guestTeamKey: "roostertv:guest:sports:" + ProfileManager.getActiveProfileId(),
      loading: true,
      error: "",
      follows: [],
      games: [],
      channels: [],
      sources: [],
      hiddenGroups: new Set(),
      hiddenChannels: new Set(),
      hideScores: localStorage.getItem("roostertv:sports:hideScores:" + ProfileManager.getActiveProfileId()) === "true",
      eventSport: "all",
      eventLeague: "all",
      eventDay: 0,
      eventPage: 0,
      eventCache: new Map(),
      eventChecked: new Map(),
      teamKey: "all",
      mySport: "all",
      myRowPages: {},
      myTeamPage: 0,
      myRowStarts: {},
      myHeroIndex: 0,
      status: "",
      warnings: []
    };
    this.state.eventSettingsKey = "roostertv:sports:leagues:" + ProfileManager.getActiveProfileId();
    try { this.state.eventSettings = JSON.parse(localStorage.getItem(this.state.eventSettingsKey)); } catch { /* Use device region. */ }
    if (!this.state.eventSettings || !Array.isArray(this.state.eventSettings.hiddenLeagues)) {
      this.state.eventSettings = {region:deviceSportsRegion(navigator.language), hiddenLeagues:[]};
    }
    this.clickHandler = (event) => this.onClick(event);
    this.container.addEventListener("click", this.clickHandler);
    this.sportsBlurHandler=()=>{this.cancelSportsOkPress();this.quickWatchSequence=(this.quickWatchSequence||0)+1;};
    window.addEventListener("blur",this.sportsBlurHandler);
    this.visibilityHandler = () => {
      if (document.hidden) {this.sportsBlurHandler();this.cancelEventSchedule();this.stopSportsPreview();}
      else this.scheduleEventPoll();
    };
    document.addEventListener("visibilitychange", this.visibilityHandler);
    this.renderShell();
    bindBroadcastNavigation(this.container);
    const saved=context.restoredState;
    if(context.isBackNavigation&&context.previousRoute==="player"&&saved?.scope===calendarScopeKey()&&Date.now()-saved.savedAt<120000){
      Object.assign(this.state,saved.data,{loading:false});this.renderContent();
      if(saved.game)this.openGame(saved.game);
      const focus=saved.focus||{};
      [...this.container.querySelectorAll("button")].find(button=>Object.entries(focus).every(([key,value])=>value===undefined||button.dataset[key]===value))?.focus();
      this.scheduleEventPoll();return;
    }
    if (localMode && this.state.guest) {
      this.state.loading = false;
      this.renderContent();
      return;
    }
    if (localMode) await this.requestLocal("",false);
    const mountedState=this.state;
    await this.load();
    if(this.state===mountedState&&this.state&&params.calendarReturn&&params.calendarScope===calendarScopeKey()){
      this.state.calendarReturn=true;
      if(params.calendarGame){this.state.events=[...(this.state.events||[]),params.calendarGame];this.openGame(params.calendarGame.id)}
      else if(params.calendarTeam){const team=this.state.follows.find(row=>row.leagueId===params.calendarTeam.leagueId&&row.teamId===params.calendarTeam.id);if(team)this.state.teamKey=team.key;this.renderContent()}
    }
  },

  onKeyDown(event) {
    const active=document.activeElement;
    if(event.keyCode===13&&this.sportsOkPress?.triggered){event.preventDefault();return;}
    if(event.keyCode===13&&active?.matches('[data-sports-action="game"]')){
      event.preventDefault();
      if(!event.repeat&&!this.sportsOkPress){
        const press={node:active,state:this.state,owner:calendarScopeKey(),token:SessionStore.accessToken};this.sportsOkPress=press;
        this.sportsOkTimer=setTimeout(()=>{
          if(this.sportsOkPress!==press||press.state!==this.state||!press.node.isConnected||document.activeElement!==press.node||press.owner!==calendarScopeKey()||press.token!==SessionStore.accessToken)return;
          press.triggered=true;void this.quickWatchSports(press.node.dataset.game);
        },550);
      }
      return;
    }
    if(event.keyCode!==13)this.cancelSportsOkPress();
    const row=active?.closest('.sports-my-row');
    if(row && active.matches('.sports-my-card') && [37,39].includes(event.keyCode)) {
      const cards=[...row.querySelectorAll('.sports-my-card')];
      const next=cards[cards.indexOf(active)+(event.keyCode===39?1:-1)] || row.querySelector(`[data-sports-action="my-row-${event.keyCode===39?'next':'prev'}"]`);
      if(next){
        event.preventDefault();
        this.container.querySelectorAll('.focused').forEach(node=>node.classList.remove('focused'));
        next.classList.add('focused');next.focus();next.scrollIntoView({block:'nearest',inline:'nearest'});
        return;
      }
      if(event.keyCode===39){event.preventDefault();return;}
    }
    broadcastKeyDown.call(this,event);
  },

  cancelSportsOkPress(){clearTimeout(this.sportsOkTimer);this.sportsOkTimer=null;this.sportsOkPress=null;},

  onKeyUp(event){
    if(event.keyCode!==13)return;
    const press=this.sportsOkPress;this.cancelSportsOkPress();
    if(!press)return;event.preventDefault();
    if(press.triggered)return;
    if(press.state!==this.state||!press.node.isConnected||document.activeElement!==press.node||press.owner!==calendarScopeKey()||press.token!==SessionStore.accessToken)return;
    if(Number(event.keyDownDurationMs)>=550)return this.quickWatchSports(press.node.dataset.game);
    this.openGame(press.node.dataset.game);
  },

  async quickWatchSports(id){
    const state=this.state,owner=calendarScopeKey(),token=SessionStore.accessToken;
    this.openGame(id);
    const sequence=(this.quickWatchSequence||0)+1;this.quickWatchSequence=sequence;
    const overlay=this.container.querySelector('#sports-game-dialog');
    if(!overlay)return;
    await this.gameResolutionPromise?.catch(()=>{});
    if(this.state!==state||sequence!==this.quickWatchSequence||owner!==calendarScopeKey()||token!==SessionStore.accessToken||!overlay.isConnected)return;
    const game=[...state.games,...Object.values(state.myRowPages||{}).flatMap(page=>page.items),...(state.events||[])].find(item=>item.id===id);
    if(!game)return;
    const channel=(state.gameMatches?.get(sportsChannelKey(game))||matchChannels(game,state.channels))[0];
    if(!channel)return;
    if(game.state==='post')return this.playChannel(channel.sourceId,channel.id,gameTitle(game));
    return this.previewSportsChannel(channel.sourceId,channel.id,gameTitle(game));
  },

  consumeBackRequest() {
    this.cancelSportsOkPress();
    if (this.state?.localSelected) { this.closeLocalStation(); return true; }
    if (this.state?.editingEventLeagues) {
      this.state.editingEventLeagues = false;
      this.state.eventSport = "all";
      this.state.eventLeague = "all";
      this.loadEventDay("edit");
      return true;
    }
    if (!this.container?.querySelector("#sports-game-dialog")){
      if(this.sportsPreview){this.stopSportsPreview();this.restoreSportsPreviewFocus();return true;}
      return false;
    }
    const calendarReturn=this.state?.calendarReturn;
    this.closeGame();
    return calendarReturn?"history":true;
  },

  cleanup() {
    this.sportsBlurHandler?.();window.removeEventListener("blur",this.sportsBlurHandler);this.sportsBlurHandler=null;
    this.stopSportsPreview();
    this.state?.followedGamesAbort?.abort();
    this.state?.myRowAbort?.abort();
    this.state?.tableAbort?.abort();
    this.cancelLocalDiscovery();
    this.cancelSportsDiscovery();
    this.cancelEventSchedule();
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    this.visibilityHandler = null;
    this.loadToken = (this.loadToken || 0) + 1;
    if (this.container) {
      this.container.removeEventListener("click", this.clickHandler);
      ScreenUtils.hide(this.container);
      this.container.innerHTML = "";
    }
    this.container = null;
    this.state = null;
    this.clickHandler = null;
  },

  async api(path, options = {}) {
    const {localCatalog,...fetchOptions}=options;
    const guest = this.state?.guest;
    if (guest && path === "/playlists") return guest.list();
    if (guest && path.startsWith("/catalog?")) {
      const params = new URLSearchParams(path.slice(path.indexOf("?") + 1));
      return guest.catalog(params.get("playlistId"));
    }
    const token = SessionStore.accessToken;
    if (!token) throw new Error("Sign in to use Sports.");
    const response = await fetch(`${API_BASE}${path}`, {
      ...fetchOptions,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {})
      }
    });
    if (response.status === 401) throw new Error("Your session expired. Sign in again.");
    if (response.status === 404 && path === "/setup") return { data: {}, revision: 0 };
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Sports request failed (${response.status})`);
    }
    return localCatalog ? readLocalCatalog(response) : options.text ? response.text() : response.json();
  },

  renderShell() {
    const navigation = renderBroadcastNavigation({
      selectedRoute: this.state.localMode ? "local" : "sports",
      profile: { activeProfileName: "Rooster TV" }
    });
    this.container.innerHTML = `
      <div class="live-tv-shell broadcast-navigation">
        ${navigation}
        <main class="live-tv-main${this.state.localMode ? "" : " sports-hub-main"}">
          <header class="live-tv-header${this.state.localMode ? "" : " sports-hub-header"}">
            ${this.state.localMode ? `<div>
              <p class="live-tv-eyebrow">Rooster TV</p>
              <h1>Local TV</h1><p class="live-tv-intro">Stations in your area and matching channels in your playlists.</p>
            </div>` : ""}
            <div class="live-tv-header-actions">
              ${this.state.localMode ? "" : `<button class="live-tv-button" data-sports-action="my">My Sports</button>
                <button class="live-tv-button" data-sports-action="all-events">All Events</button>
                <button class="live-tv-button" data-sports-action="tables">Tables</button>
                <button class="live-tv-button" data-sports-action="networks">League Networks</button>
                <span class="sports-my-sport-shortcuts" aria-label="Followed sports"></span>
                <button class="live-tv-button sports-hub-icon" data-sports-action="choose" aria-label="Follow Teams &amp; Leagues" title="Follow Teams &amp; Leagues"><span class="material-icons" aria-hidden="true">group_add</span></button>
                <button class="live-tv-button sports-hub-icon" data-sports-action="hide" aria-label="Hide Scores" title="Hide Scores" aria-pressed="${this.state.hideScores}"><span class="material-icons" aria-hidden="true">visibility_off</span></button>`}
              
              <button type="button" class="live-tv-button${this.state.localMode ? "" : " sports-hub-icon"}" data-sports-action="refresh" aria-label="Refresh" title="Refresh">${this.state.localMode ? "Refresh" : '<span class="material-icons" aria-hidden="true">refresh</span>'}</button>
            </div>
          </header>
          <div id="sports-content" class="live-tv-content"></div>
          ${this.state.localMode?"":'<p class="sports-remote-help">OK: game details · Hold OK: quick watch</p>'}
        </main>
      </div>
    `;
    this.renderContent();
  },

  renderContent() {
    this.renderSportsContent();
    this.attachSportsPreview();
  },

  renderSportsContent() {
    const content = this.container?.querySelector("#sports-content");
    if (!content || !this.state) return;
    const shortcuts=this.container.querySelector('.sports-my-sport-shortcuts');
    if(shortcuts){
      const sports=[...new Set(this.state.follows.map(team=>team.sport).filter(Boolean))];
      const icons={Basketball:'sports_basketball',Baseball:'sports_baseball',Hockey:'sports_hockey','Ice Hockey':'sports_hockey',Football:'sports_soccer','American Football':'sports_football',Tennis:'sports_tennis',Cricket:'sports_cricket',Rugby:'sports_rugby'};
      const markup=sports.map(sport=>`<button class="live-tv-button sports-hub-icon" data-sports-action="my-sport" data-value="${escapeHtml(sport)}" aria-label="${escapeHtml(sport)}" title="${escapeHtml(sport)}" aria-pressed="${this.state.mySport===sport}"><span class="material-icons" aria-hidden="true">${icons[sport]||'sports'}</span></button>`).join('');
      if(shortcuts.innerHTML!==markup)shortcuts.innerHTML=markup;
    }
    const tab = this.state.tables ? "tables" : this.state.networks ? "networks" : this.state.allEvents ? "all-events" : "my";
    this.container.querySelectorAll(".sports-hub-header [data-sports-action]").forEach(button => {
      if (["my","all-events","tables","networks"].includes(button.dataset.sportsAction)) {
        button.setAttribute("aria-pressed", String(button.dataset.sportsAction === tab));
      }
    });
    if (this.state.localMode && this.state.guest) {
      content.innerHTML = `
        <div class="live-tv-empty">
          <span class="material-icons" aria-hidden="true">sports</span>
          <h2>Sign in to open ${this.state.localMode ? "Local TV" : "Sports"}</h2>
          <p>${this.state.localMode ? "Sign in to load your ZIP and stations." : "Your followed teams are stored on your Rooster TV account."}</p>
          <button type="button" class="live-tv-button live-tv-button-primary" data-sports-action="sign-in">Sign in</button>
        </div>`;
      return;
    }
    if (this.state.choosing) {
      const teamLeagues = leagues.filter(league => league.espnPath);
      const league = this.state.league || leagues[0];
      const sport = league.sport;
      const options = (values, selected) => values.map(([id, label]) =>
        `<option value="${escapeHtml(id)}"${selected === id ? " selected" : ""}>${escapeHtml(label)}</option>`).join("");
      const teams = this.state.availableTeams || [];
      content.innerHTML = `<h2>Follow Teams &amp; Leagues</h2>
        <label>Sport <select class="live-tv-button" data-picker="sport">${options([...new Set(teamLeagues.map(l => l.sport))].map(s => [s,s]), sport)}</select></label>
        <label>League <select class="live-tv-button" data-picker="league">${options(teamLeagues.filter(l => l.sport === sport).map(l => [l.id,l.name]), league.id)}</select></label>
        <button class="live-tv-button" data-sports-action="done">Done</button>
        <p role="status">${escapeHtml(this.state.pickerStatus || "")}</p>
        <div class="sports-team-chips">${teams.map((team,index) => {
          const saved = this.state.follows.some(f => f.key === parseFollow(team).key);
          return `<button class="sports-team-chip" data-sports-action="follow" data-index="${index}" aria-pressed="${saved}">${saved ? "✓ " : ""}${escapeHtml(team.n)}</button>`;
        }).join("")}</div>
        ${this.state.teamPage > 1 ? '<button class="live-tv-button" data-sports-action="prev-teams">Previous teams</button>' : ""}
        ${this.state.moreTeams ? '<button class="live-tv-button" data-sports-action="next-teams">More teams</button>' : ""}`;
      content.querySelector('[data-picker="sport"]').onchange = (event) => this.chooseLeague(teamLeagues.find(l => l.sport === event.target.value));
      content.querySelector('[data-picker="league"]').onchange = (event) => this.chooseLeague(leagues.find(l => l.id === event.target.value));
      return;
    }
    if (this.state.localMode && !this.state.loading) {
      content.innerHTML = this.renderLocal();
      this.bindLocalSearch();
      if(!this.state.localFocused && !this.state.editingZip && !this.state.localSelected) {
        const first=content.querySelector(".local-station-row");
        if(first) { this.state.localFocused=true; first.focus(); }
      }
      return;
    }
    if (this.state.loading) {
      content.innerHTML = `<div class="live-tv-loading"><span class="live-tv-spinner"></span><p>${this.state.localMode?"Finding matching channels in your sources…":"Loading your teams and games…"}</p></div>`;
      return;
    }
    if (this.state.error) {
      content.innerHTML = `
        <div class="live-tv-empty">
          <span class="material-icons" aria-hidden="true">error_outline</span>
          <h2>Sports could not load</h2>
          <p>${escapeHtml(this.state.error)}</p>
          <button type="button" class="live-tv-button" data-sports-action="refresh">Try again</button>
        </div>`;
      return;
    }
    if (this.state.tables) {
      renderStandings(this, content, leagues.filter(league => league.espnPath));
      return;
    }
    if (this.state.networks) {
      content.innerHTML = `<h2>League Networks</h2><div class="sports-game-grid">${networks.map(network => {
        const matches = matchNetworkChannels(network,this.state.channels);
        return `<article class="sports-game"><h3>${escapeHtml(network.name)}</h3>
          <p>${escapeHtml(network.sport)}</p><div class="sports-game-channels">${matches.length
            ? matches.map(channel => `<button class="sports-channel-button" data-sports-action="play"
                data-source="${escapeHtml(channel.sourceId)}" data-channel="${escapeHtml(channel.id)}"
                data-title="${escapeHtml(network.name)}">${escapeHtml(channel.name)}</button>`).join("")
            : '<button class="sports-channel-button is-missing" data-sports-action="open-guide">No channel in your sources</button>'}</div></article>`;
      }).join("")}</div>`;
      return;
    }
    if (this.state.allEvents) {
      if (this.state.editingEventLeagues) this.renderEventLeagueEditor(content);
      else this.renderEventSchedule(content);
      return;
    }
    if (!this.state.follows.length) {
      content.innerHTML = `
        <div class="live-tv-empty">
          <span class="material-icons" aria-hidden="true">groups</span>
          <h2>No followed teams yet</h2>
          <p>Choose a team to see its games and the channels showing them.</p>
          <div class="sports-empty-actions">
            <button class="live-tv-button live-tv-button-primary" data-sports-action="choose">Choose teams</button>
            <button type="button" class="live-tv-button" data-sports-action="refresh">Refresh</button>
          </div>
        </div>`;
      return;
    }
    const games = this.visibleGames();
    const mySports = renderMySports(this.state,dateLabel);
    this.state.myModel = mySports.model;
    const warnings = this.state.warnings.length
      ? `<div class="live-tv-warning" role="status">${this.state.warnings.map((warning) => `<p>${escapeHtml(warning)}</p>`).join("")}</div>`
      : "";
    content.innerHTML = `
      <details class="sports-team-bar sports-my-team-filter"><summary tabindex="0">Filter by team</summary>
        <div class="sports-team-chips" role="tablist" aria-label="Followed teams">
          <button type="button" role="tab" aria-selected="${this.state.teamKey === "all" ? "true" : "false"}" class="sports-team-chip${this.state.teamKey === "all" ? " is-active" : ""}" data-sports-action="team" data-team="all">All teams <span>${this.state.follows.length}</span></button>
          ${this.state.follows.map((team) => `<button type="button" role="tab" aria-selected="${this.state.teamKey === team.key ? "true" : "false"}" class="sports-team-chip${this.state.teamKey === team.key ? " is-active" : ""}" data-sports-action="team" data-team="${escapeHtml(team.key)}">
            <span class="sports-team-chip-logo"${team.color ? ` style="--team-color:${escapeHtml(team.color)}"` : ""}>${team.logo ? `<img src="${escapeHtml(team.logo)}" alt="" loading="lazy" />` : escapeHtml((team.abbr || team.name).slice(0, 3))}</span>
            <span>${escapeHtml(team.name)}</span>
          </button>`).join("")}
        </div>
      </details>
      ${warnings}
      ${mySports.model.rows.length ? mySports.html : `
        <div class="live-tv-empty">
          <span class="material-icons" aria-hidden="true">event_busy</span>
          <h2>No games for your teams</h2>
          <p>No games were found in the available team schedules.</p>
          <button type="button" class="live-tv-button" data-sports-action="refresh">Refresh</button>
        </div>`}
      ${this.state.status ? `<p class="live-tv-status">${escapeHtml(this.state.status)}</p>` : ""}
    `;
    const heroLeague = leagues.find(league=>league.id===mySports.hero?.leagueId);
    if (heroLeague && this.state.tableLeague?.id!==heroLeague.id) void loadStandings(this,heroLeague);
  },

  visibleGames() {
    const team = this.state.follows.find((entry) => entry.key === this.state.teamKey);
    return this.state.games.filter((game) => {
      if (!team) return true;
      return game.teams.some((side) => hasFollow(side, team));
    });
  },

  renderGames(games) {
    const order = { in: 0, pre: 1, post: 2 };
    const sorted = [...games].sort((left, right) => {
      const state = (order[left.state] ?? 3) - (order[right.state] ?? 3);
      if (state) return state;
      return new Date(left.start) - new Date(right.start);
    });
    const live = sorted.filter((game) => game.state === "in");
    const upcoming = sorted.filter((game) => game.state === "pre");
    const recent = sorted.filter((game) => game.state === "post");
    const section = (title, list) => (list.length ? `
      <section class="sports-game-section">
        <header class="sports-game-section-head"><h2>${escapeHtml(title)}</h2><span>${list.length}</span></header>
        <div class="sports-game-grid">${list.map((game) => this.renderGame(game)).join("")}</div>
      </section>` : "");
    return `${section("Live now", live)}${section("Upcoming", upcoming)}${section("Finished", recent)}`;
  },

  renderGame(game) {
    const sides = orderedSides(game);
    const date = new Date(game.start);
    const when = game.state === "in" ? "LIVE" : game.state === "post" ? "Final" : date.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"});
    const team = side => `<span class="sports-match-team"><span class="sports-match-logo">${side.logo ? `<img src="${escapeHtml(side.logo)}" alt="" loading="lazy">` : escapeHtml(side.abbr)}</span><span class="sports-match-copy"><strong>${escapeHtml(side.shortName || side.name)}</strong><small>${escapeHtml(side.record)}</small></span>${game.state !== "pre" && !this.state.hideScores ? `<b class="sports-match-score">${escapeHtml(side.score)}</b>` : ""}</span>`;
    return `<button class="sports-match-row${game.state === "in" ? " is-live" : ""}" data-sports-action="game" data-game="${escapeHtml(game.id)}">
      <span class="sports-match-time">${escapeHtml(when)}</span><span class="sports-match-league">${escapeHtml(game.leagueShort || game.leagueName)}</span>
      ${team(sides[0])}<span class="sports-match-at">${HOME_FIRST_SPORTS.has(game.sport) ? "v" : "@"}</span>${team(sides[1])}
      <span class="sports-match-network">${escapeHtml(game.broadcast[0] || "")}</span><span aria-hidden="true">›</span></button>`;
  },

  closeGame() {
    this.quickWatchSequence=(this.quickWatchSequence||0)+1;
    this.cancelSportsDiscovery();
    if(this.state?.calendarReturn){this.state.calendarReturn=false;this.container?.querySelector("#sports-game-dialog")?.remove();Router.back({skipConsume:true});return}
    const id = this.container?.querySelector("#sports-game-dialog")?.dataset.game;
    this.container?.querySelector("#sports-game-dialog")?.remove();
    const buttons=Array.from(this.container?.querySelectorAll('[data-sports-action="game"]') || []);
    (buttons.find(button=>button.dataset.myFocus===this.state.gameReturnFocus && button.dataset.game===id) || buttons.find(button=>button.dataset.game===id))?.focus();
    this.scheduleEventPoll();
  },

  openGame(id) {
    const game = [...this.state.games, ...Object.values(this.state.myRowPages||{}).flatMap(page=>page.items), ...(this.state.events || [])].find(item => item.id === id);
    if (!game) return;
    const origin=document.activeElement;
    if (origin?.dataset.game===id) this.state.gameReturnFocus=origin.dataset.myFocus;
    this.cancelSportsDiscovery();
    this.cancelEventSchedule();
    this.container.querySelector("#sports-game-dialog")?.remove();
    const overlay = document.createElement("div");
    overlay.id = "sports-game-dialog";
    overlay.dataset.game = id;
    overlay.className = "live-tv-manager";
    overlay.innerHTML = `<section class="live-tv-manager-panel" role="dialog" aria-modal="true" aria-label="${escapeHtml(gameTitle(game, false))}"><header><h2>${escapeHtml(gameTitle(game))}</h2><button class="live-tv-button" data-sports-action="close-game">Back</button></header><div class="live-tv-manager-body">${this.renderGameDetails(game)}</div></section>`;
    this.container.appendChild(overlay);
    overlay.querySelector("button")?.focus();
    this.gameResolutionPromise=null;
    if(!this.state.gameMatches?.has(sportsChannelKey(game))||this.state.gameMatchFailures?.has(sportsChannelKey(game)))this.gameResolutionPromise=this.resolveGameChannels(game,overlay);
  },

  renderGameDetails(game) {
    const channels = this.state.gameMatches?.get(sportsChannelKey(game))||matchChannels(game, this.state.channels);
    const stateLabel = game.state === "in" ? "LIVE" : game.state === "post" ? "Final" : dateLabel(game.start);
    const status = game.status && game.state === "in" ? game.status : "";
    return `
      <article class="sports-game${game.state === "in" ? " is-live" : ""}">
        <header class="sports-game-head">
          <span class="sports-game-state${game.state === "in" ? " is-live" : ""}">${escapeHtml(stateLabel)}</span>
          ${status ? `<span class="sports-game-status">${escapeHtml(status)}</span>` : ""}
          <span class="sports-game-league">${escapeHtml(game.leagueShort || game.leagueName)}</span>
        </header>
        <div class="sports-game-teams">
          ${orderedSides(game).map((team) => `
            <div class="sports-game-team${team.winner && !this.state.hideScores ? " is-winner" : ""}">
              <span class="sports-game-team-logo"${team.color ? ` style="--team-color:${escapeHtml(team.color)}"` : ""}>${team.logo ? `<img src="${escapeHtml(team.logo)}" alt="" loading="lazy" />` : escapeHtml((team.abbr || team.name).slice(0, 3))}</span>
              <span class="sports-game-team-copy"><strong>${escapeHtml(team.shortName || team.name)}</strong><small>${escapeHtml([team.home ? "Home" : "Away", team.record].filter(Boolean).join(" · "))}</small></span>
              <span class="sports-game-score">${game.state === "pre" || this.state.hideScores ? "" : escapeHtml(team.score)}</span>
            </div>`).join("")}
        </div>
        <div class="sports-game-channels">
          <span class="sports-game-broadcast">${game.broadcast.length ? escapeHtml(game.broadcast.join(", ")) : "Broadcast not listed"}</span>
          ${this.state.gameChannelLoading===game.id?'<span role="status">Finding channels in your sources…</span>':""}
          ${channels.length ? channels.map((channel) => `
            <button type="button" class="sports-channel-button" data-sports-action="play" data-source="${escapeHtml(channel.sourceId)}" data-channel="${escapeHtml(channel.id)}" data-title="${escapeHtml(gameTitle(game))}">
              <span class="material-icons" aria-hidden="true">play_circle</span>
              <span>${escapeHtml(channel.name)}</span>
            </button>${!this.state.localMode?`<button type="button" class="sports-channel-button" data-sports-action="preview" data-source="${escapeHtml(channel.sourceId)}" data-channel="${escapeHtml(channel.id)}" data-title="${escapeHtml(gameTitle(game))}">Watch in window · ${escapeHtml(channel.name)}</button>`:''}`).join("") : `
            ${this.state.gameChannelLoading===game.id?"":`<button type="button" class="sports-channel-button is-missing" data-sports-action="open-guide">
              <span class="material-icons" aria-hidden="true">tv</span>
              <span>No channel in your sources</span>
            </button>`}`}
        </div>
      </article>`;
  },

  async requestLocal(zip,reload=true) {
    const state = this.state;
    if (!state || state.localBusy) return;
    state.localBusy = true;
    state.localError = "";
    this.renderContent();
    try {
      const profile = Number(ProfileManager.getActiveProfileId() || 1);
      const response = await fetch("https://webapp.roostertv.app/api/local-channels?profile=" + profile, {
        method: zip ? "PUT" : "GET", cache: "no-store", redirect:"error",
        headers: { Authorization: "Bearer " + SessionStore.accessToken, "Content-Type":"application/json" },
        body: zip ? JSON.stringify({zip}) : undefined
      });
      const result = await response.json();
      if (!response.ok || result.saved === false) throw new Error(result.error || result.saveError || "Could not load your stations.");
      if (this.state === state && profile === Number(ProfileManager.getActiveProfileId() || 1)) {
        state.market = result; state.editingZip = false; state.localSelected = null; state.localPage = 0;
        if(reload)await this.load();
      }
    } catch (error) { state.localError = error.message || "Local channels unavailable."; }
    finally { state.localBusy = false; if (this.state === state) this.renderContent(); }
  },

  localRows() {
    const state=this.state;
    if(state.localMarketSnapshot!==state.market || state.localChannelSnapshot!==state.channels) {
      state.localModels=localStations(state.market||{},state.channels||[]);
      state.localMarketSnapshot=state.market;state.localChannelSnapshot=state.channels;
    }
    return state.localModels||[];
  },

  closeLocalStation() {
    this.cancelLocalDiscovery();
    const selected=this.state.localSelected;
    this.state.channels=this.state.localMatchedChannels||this.state.channels;
    this.state.localSelected=null;this.state.localQuery="";this.state.localPage=this.state.localStationPage||0;
    this.renderContent();
    [...this.container.querySelectorAll("[data-local-station]")].find(button=>button.dataset.localStation===selected)?.focus();
  },

  bindLocalSearch() {
    const input=this.container?.querySelector("#local-feed-search");
    if(!input)return;
    input.oninput=event=>{
      const value=event.target.value;
      this.state.localQuery=value;this.state.localPage=0;this.renderContent();
      const next=this.container.querySelector("#local-feed-search");next?.focus();next?.setSelectionRange(value.length,value.length);
      this.cancelLocalDiscovery();
      this.localSearchTimer=setTimeout(()=>this.searchLocalChannels(value),200);
    };
  },

  renderLocal() {
    const state=this.state,market=state.market||{},rows=this.localRows(),e=escapeHtml;
    const selected=rows.find(row=>row.key===state.localSelected);
    const rowButton=(logo,number,title,location,action,attributes)=>`<button type="button" class="local-station-row" ${attributes}>
      <span class="local-station-logo">${logo?`<img src="${e(logo)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:e(number)}</span>
      <span class="local-station-copy"><strong>${e(title)}</strong><small>${e(location)}</small></span><span class="local-station-action">${e(action)}</span></button>`;
    let list=rows;
    if(selected) {
      const query=String(state.localQuery||"").trim().toUpperCase();
      list=query ? (state.channels||[]).filter(channel=>localSearchText(channel).includes(query)).slice(0,150) : selected.hits;
    }
    const page=Math.max(0,Math.min(state.localPage||0,Math.ceil(list.length/30)-1));state.localPage=page;
    const visible=list.slice(page*30,page*30+30);
    const pages=`<div class="sports-event-pages">${page>0?'<button class="live-tv-button" data-sports-action="local-previous">Previous channels</button>':""}${list.length>30?`<span>${page*30+1}–${Math.min((page+1)*30,list.length)} of ${list.length}</span>`:""}${(page+1)*30<list.length?'<button class="live-tv-button" data-sports-action="local-next">More channels</button>':""}</div>`;
    if(selected)return `<div class="local-station-heading"><button class="live-tv-button" data-sports-action="local-back">Back</button><div><h2>${e(selected.call+"  "+selected.network)}</h2><p>Choose a channel from your lineup</p></div></div>
      <input id="local-feed-search" class="live-tv-button" aria-label="Search all my channels" placeholder="Search all my channels" value="${e(state.localQuery||"")}">
      ${state.localSearching?'<p class="live-tv-status" role="status">Searching your channel categories…</p>':state.localDiscoveryWarning?`<p class="live-tv-status" role="status">${e(state.localDiscoveryWarning)}</p>`:""}
      ${state.localDiscoveryFailed?'<button class="live-tv-button" data-sports-action="local-retry">Retry channels</button>':""}
      ${!list.length?'<p class="live-tv-status">No match yet. Search by call sign, network or city.</p>':""}
      <div class="local-station-list">${visible.map(channel=>rowButton(/^https:\/\//i.test(channel.logo||"")?channel.logo:"",selected.number,channel.name,selected.call,"Play",`data-sports-action="play" data-source="${e(channel.sourceId)}" data-channel="${e(String(channel.id))}" data-title="${e(selected.title)}"`)).join("")}</div>${pages}`;
    return `<div class="local-market-title"><h2>Local</h2><p>${e(market.area||"Find nearby stations by US ZIP code")}</p></div>
      <div class="local-zip-controls">${market.zip&&!state.editingZip?`<span>ZIP ${e(market.zip)}</span><button class="live-tv-button" data-sports-action="edit-zip">Edit ZIP</button>`:state.localBusy?"":`<input id="local-zip" class="live-tv-button" aria-label="ZIP code" placeholder="ZIP code" inputmode="numeric" maxlength="5" value="${e(market.zip||"")}"><button class="live-tv-button" data-sports-action="save-zip">Save ZIP</button>${market.zip?'<button class="live-tv-button" data-sports-action="cancel-zip">Cancel</button>':""}`}</div>
      <p class="live-tv-status" role="status">${state.localBusy?"Loading stations…":e(state.localError||`${rows.filter(row=>row.hits.length).length} matched · ${rows.length} stations and subchannels`)}</p>
      ${state.localError||state.localDiscoveryFailed?'<button class="live-tv-button" data-sports-action="local-retry">Retry</button>':""}
      ${!state.sources.length?'<p class="live-tv-status">Add a Live TV source to watch these stations.</p>':""}
      ${state.localDiscoveryWarning?`<p class="live-tv-status">${e(state.localDiscoveryWarning)}</p>`:""}
      <div class="local-station-list">${visible.map(row=>rowButton(row.logo,row.number,row.title,row.location,row.hits.length===1?"Play":row.hits.length?row.hits.length+" feeds":"Search",`data-sports-action="local-station" data-local-station="${e(row.key)}"`)).join("")}</div>
      ${!rows.length&&!state.localBusy?'<p class="live-tv-status">No starred channels for this ZIP. Star channels in the account dashboard.</p>':""}${pages}`;
  },

  async load({force=false}={}) {
    if (!this.state) return;
    this.stopSportsPreview();
    this.state.followedGamesAbort?.abort();
    this.state.myRowAbort?.abort();this.state.myRowPages={};this.state.myRowStatus=null;
    if(force){this.state.tableAbort?.abort();this.state.tableRequest=(this.state.tableRequest||0)+1;this.state.tableLeague=null;}
    this.cancelLocalDiscovery();
    this.cancelSportsDiscovery();
    const loadToken = (this.loadToken || 0) + 1;
    this.loadToken = loadToken;
    const owner=calendarScopeKey(),state=this.state;
    const isCurrent = () => this.state===state && this.loadToken === loadToken && owner===calendarScopeKey();
    this.state.loading = true;
    this.state.error = "";
    this.state.warnings = [];
    this.renderContent();
    try {
      const [playlists, follows] = await Promise.all([
        this.api("/playlists").catch((error) => {
          if (isCurrent()) this.state.warnings.push(error?.message || "Your sources could not load.");
          return { playlists: [] };
        }),
        this.state.localMode ? [] : this.loadFollowedTeams().catch(() => [])
      ]);
      if (!isCurrent()) return;
      this.state.sources = Array.isArray(playlists?.playlists) ? playlists.playlists : [];
      this.state.hiddenGroups = new Set(Array.isArray(playlists?.hiddenGroups) ? playlists.hiddenGroups : []);
      this.state.hiddenChannels = new Set(
        Array.isArray(playlists?.hiddenChannels) ? playlists.hiddenChannels.map(String) : []
      );
      this.state.follows = follows;

      const games=await (this.state.localMode ? Promise.resolve([]) : this.loadGames(follows,isCurrent,force)).catch((error) => {
          if (isCurrent()) this.state.warnings.push(error?.message || "ESPN games could not load.");
          return [];
      });
      if(!isCurrent())return;
      this.state.games=games;
      const channels=await this.loadChannels(this.state.sources).catch((error)=>{
        if(isCurrent())this.state.warnings.push(error?.message||"Channels could not load.");return [];
      });
      if (!isCurrent()) return;
      this.state.channels = channels;
      if(this.state.localMode)this.state.localMatchedChannels=channels;
      this.state.games = games;
    } catch (error) {
      if (!isCurrent()) return;
      this.state.error = error?.message || "Sports is unavailable.";
    } finally {
      if (isCurrent()) {
        this.state.loading = false;
        this.renderContent();
      }
    }
  },

  async chooseLeague(league, page = 1) {
    this.cancelEventSchedule();
    const state = this.state;
    const request = (state.pickerRequest || 0) + 1;
    state.pickerRequest = request;
    state.networks = false;
    state.tables = false;
    Object.assign(state, { league, choosing: true, teamPage: page, availableTeams: [], moreTeams: false, pickerStatus: "Loading teams…" });
    this.renderContent();
    try {
      const response = await fetch(`${ESPN_BASE}${league.id}/teams?limit=40&page=${page}`);
      if (!response.ok) throw new Error("Teams could not be loaded.");
      const data = await response.json();
      if (this.state !== state || state.pickerRequest !== request) return;
      const entries = data.sports?.[0]?.leagues?.[0]?.teams || [];
      state.availableTeams = entries.map(({ team }) => ({
        id: String(team.id), n: team.displayName, a: team.abbreviation || "", l: league.id,
        k: league.short, s: league.sport, logo: team.logos?.[0]?.href || ""
      })).filter(team => team.n);
      state.moreTeams = data.pageCount ? page < data.pageCount : entries.length === 40;
      state.pickerStatus = state.availableTeams.length ? "" : "No teams available.";
    } catch {
      if (this.state !== state || state.pickerRequest !== request) return;
      state.pickerStatus = "Could not load teams. Choose the league again to retry.";
    }
    this.renderContent();
  },

  async toggleTeam(index) {
    const state = this.state;
    const team = state.availableTeams?.[index];
    if (!team || state.savingFollow) return;
    state.savingFollow = true;
    const profile = Number(ProfileManager.getActiveProfileId() || 1);
    const session = AuthManager.sessionGeneration;
    const current = () => this.state === state && session === AuthManager.sessionGeneration && profile === Number(ProfileManager.getActiveProfileId() || 1);
    try {
      const setup = state.guest ? null : await this.api("/setup");
      if (!current()) return;
      const data = setup?.data || {};
      const profileKey = profile === 1 ? "sports_mine" : "sports_mine_p" + profile;
      const slot = !(profileKey in data) && "sports_mine_all" in data ? "sports_mine_all" : profileKey;
      const value = data[slot]?.v ?? data[slot] ?? {};
      const saved = typeof value === "string" ? JSON.parse(value) : value;
      const raw = state.guest ? JSON.parse(localStorage.getItem(state.guestTeamKey) || "[]") : (saved.teams || []);
      const key = parseFollow(team).key;
      const add = !state.follows.some(entry => entry.key === key);
      const updated = raw.filter(entry => parseFollow(entry)?.key !== key);
      if (add) updated.push(team);
      if (state.guest) localStorage.setItem(state.guestTeamKey, JSON.stringify(updated));
      else {
        data[slot] = { t: "str", v: JSON.stringify({ ...saved, teams: updated }) };
        await this.api("/setup", { method: "PUT", body: JSON.stringify({ data, baseRevision: setup.revision, device: "smart-tv" }) });
      }
      if (!current()) return;
      state.follows = updated.map(parseFollow).filter(Boolean);
      state.pickerStatus = add ? "Following " + team.n : "Unfollowed " + team.n;
    } catch {
      if (!current()) return;
      state.pickerStatus = "Could not update followed teams. Refresh and try again.";
    } finally {
      state.savingFollow = false;
      if (current() && state.choosing) {
        this.renderContent();
        this.container.querySelector(`[data-sports-action="follow"][data-index="${index}"]`)?.focus();
      }
    }
  },

  async loadFollowedTeams() {
    if (this.state.guest) return JSON.parse(localStorage.getItem(this.state.guestTeamKey) || "[]").map(parseFollow).filter(Boolean);
    const profileId = Number(ProfileManager.getActiveProfileId() || 1);
    const token = SessionStore.accessToken;
    if (!token) throw new Error("Sign in to open Sports.");
    const response = await fetch(`https://webapp.roostertv.app/api/sports/follows?profile=${encodeURIComponent(profileId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store"
    });
    if (response.status === 401) throw new Error("Your session expired. Sign in again.");
    if (!response.ok) throw new Error("Your followed teams could not load.");
    const data = await response.json().catch(() => ({}));
    const teams = [];
    const seen = new Set();
    (Array.isArray(data.teams) ? data.teams : []).forEach((raw) => {
      const team = parseFollow(raw);
      if (!team || seen.has(team.key)) return;
      seen.add(team.key);
      teams.push(team);
    });
    return teams;
  },

  cancelEventSchedule() {
    clearTimeout(this.state?.eventPollTimer);
    this.state?.eventAbort?.abort();
    if (this.state) {
      this.state.eventRequest = (this.state.eventRequest || 0) + 1;
      this.state.eventRefreshing = false;
      this.state.eventLoading = false;
    }
  },

  scheduleEventPoll() {
    const state = this.state;
    clearTimeout(state?.eventPollTimer);
    if (!state?.allEvents || state.editingEventLeagues || document.hidden || !this.container || this.container.querySelector("#sports-game-dialog")) return;
    state.eventPollTimer = setTimeout(async () => {
      try { await this.pollEventDay(); }
      finally { if (this.state === state) this.scheduleEventPoll(); }
    }, 10000);
  },

  async pollEventDay() {
    const state = this.state;
    if (!state?.allEvents || state.editingEventLeagues || state.eventLoading || state.eventRefreshing || document.hidden || !this.container || this.container.querySelector("#sports-game-dialog")) return;
    const date = espnDate(state.eventDay);
    if (state.eventDate !== date) return this.loadEventDay();
    const selected = activeEventLeagues(leagues, state.eventSettings, state.follows);
    const due = dueEventLeagues(selected, state.events || [], state.eventChecked, date);
    if (!due.length) return;
    const token = state.eventRequest;
    const current = () => this.state === state && state.allEvents && !state.editingEventLeagues && !document.hidden && token === state.eventRequest;
    state.eventAbort = typeof AbortController === "function" ? new AbortController() : null;
    state.eventRefreshing = true;
    try {
      await loadEventSchedule({leagues:due,date,current,cache:state.eventCache,checked:state.eventChecked,initialEvents:state.events,force:true,signal:state.eventAbort?.signal,
        mapEvent:(event,league)=>{const game=eventFromEspn(event,league,null);return game ? {...game,id:league.id+":"+game.id}:null;},
        onUpdate:({events,failures})=>{
          state.events=events;
          state.eventStatus=failures ? "Some scores could not update. Retrying automatically." : "";
          this.renderEventResults();
        }
      });
    } finally { if (current()) state.eventRefreshing=false; }
  },

  renderEventSchedule(content) {
    const state = this.state;
    const selected = activeEventLeagues(leagues, state.eventSettings, state.follows);
    const sports = [...new Set(selected.map(league => league.sport))];
    const chip = (action, value, title, active) => `<button class="sports-team-chip${active ? " is-active" : ""}" aria-pressed="${active}" data-sports-action="${action}" data-value="${escapeHtml(value)}">${escapeHtml(title)}</button>`;
    const days = Array.from({length:15}, (_, i) => {
      const day = i - 7, date = new Date(); date.setDate(date.getDate() + day);
      return chip("event-day", day, day === 0 ? "Today" : day === -1 ? "Yesterday" : day === 1 ? "Tomorrow" : date.toLocaleDateString(undefined,{weekday:"short",day:"numeric"}), day === state.eventDay);
    }).join("");
    const sportLeagues = selected.filter(league => league.sport === state.eventSport);
    content.innerHTML = `<div class="sports-event-days" aria-label="Event day">${days}</div>
      <div class="sports-team-chips sports-event-sports" aria-label="Sport">${chip("event-sport","all","All",state.eventSport === "all")}${sports.map(sport => chip("event-sport",sport,sport,state.eventSport === sport)).join("")}</div>
      ${state.eventSport === "all" ? "" : `<div class="sports-team-chips sports-event-leagues" aria-label="League">${chip("event-league","all","All leagues",state.eventLeague === "all")}${sportLeagues.map(league => chip("event-league",league.id,league.name,state.eventLeague === league.id)).join("")}</div>`}
      <button class="sports-event-edit live-tv-button" data-sports-action="event-edit"><span>Showing ${selected.length} leagues</span><strong>Edit League List ›</strong></button>
      ${!state.sources.length ? '<p class="live-tv-status">No playlist yet: add one in Settings › Live TV to watch games from here. Scores and times still show.</p>' : ""}
      <p id="sports-event-progress" role="status"></p><div id="sports-event-results"></div>`;
    const dayRow = content.querySelector(".sports-event-days");
    const selectedDay = dayRow.querySelector(".is-active");
    if (selectedDay) dayRow.scrollLeft = Math.max(0, selectedDay.offsetLeft - dayRow.offsetLeft - (dayRow.clientWidth - selectedDay.clientWidth) / 2);
    this.renderEventResults();
  },

  renderEventResults() {
    const state = this.state;
    if (!state?.allEvents || state.editingEventLeagues) return;
    const results = this.container?.querySelector("#sports-event-results");
    if (!results) return;
    const active = results.contains(document.activeElement) ? document.activeElement : null;
    const game = active?.dataset.game;
    const action = active?.dataset.sportsAction;
    const oldIndex = game ? [...results.querySelectorAll("[data-game]")].indexOf(active) : -1;
    const page = eventPage(state.events || [], {sport:state.eventSport,league:state.eventLeague,page:state.eventPage,focusId:game});
    state.eventPage = page.start / 30;
    const progress = this.container.querySelector("#sports-event-progress");
    progress.textContent = state.eventStatus || "";
    results.innerHTML = `${page.total ? this.renderGames(page.items) : state.eventLoading ? "" : '<p class="live-tv-status">No events scheduled for this selection.</p>'}
      <div class="sports-event-pages">${page.start > 0 ? '<button class="live-tv-button" data-sports-action="event-previous">Previous games</button>' : ""}
      ${page.total ? `<span>${page.start + 1}–${page.start + page.items.length} of ${page.total} games</span>` : ""}
      ${page.start + page.items.length < page.total ? '<button class="live-tv-button" data-sports-action="event-next">Next games</button>' : ""}</div>`;
    if (game) {
      const rows=[...results.querySelectorAll("[data-game]")];
      (rows.find(button=>button.dataset.game===game) || rows[Math.min(oldIndex,rows.length-1)] || results.querySelector("button") || this.container.querySelector('[data-sports-action="event-edit"]'))?.focus();
    } else if (action) [...results.querySelectorAll("button")].find(button=>button.dataset.sportsAction===action)?.focus();
  },

  renderEventLeagueEditor(content) {
    const state = this.state, settings = state.eventSettings;
    const followed = new Set(state.follows.map(team => team.leagueId));
    const search = state.eventLeagueSearch || "";
    const groups = [...new Set(leagues.map(league => league.sport))];
    const matches = leagues.filter(league => (!state.eventEditorSport || league.sport === state.eventEditorSport) && (!search || `${league.name} ${league.sport}`.toLowerCase().includes(search.toLowerCase())));
    const start = Math.max(0, Math.min(state.eventEditorPage || 0, Math.ceil(matches.length/30)-1))*30;
    state.eventEditorPage = start/30;
    content.innerHTML = `<h2>Edit League List</h2><p>Leagues you follow always show.</p>
      <label>Region <select class="live-tv-button" data-events="region">${[["US","United States"],["UK","United Kingdom"],["IE","Ireland"],["CA","Canada"],["AU","Australia & New Zealand"],["OTHER","Somewhere else"]].map(([id,name])=>`<option value="${id}"${settings.region===id?" selected":""}>${name}</option>`).join("")}</select></label>
      <label>Search leagues <input class="live-tv-button" data-events="search" value="${escapeHtml(search)}"></label>
      <button class="live-tv-button" data-sports-action="event-edit-done">Done</button>
      <div class="sports-team-chips">${groups.map(sport=>`<button class="sports-team-chip${state.eventEditorSport===sport?" is-active":""}" data-sports-action="event-edit-sport" data-value="${escapeHtml(sport)}">${escapeHtml(sport)}</button>`).join("")}</div>
      <div class="sports-team-chips sports-event-editor-tools"><button class="live-tv-button" data-sports-action="event-edit-on">Turn all on</button><button class="live-tv-button" data-sports-action="event-edit-off">Turn all off</button></div>
      <div class="sports-event-editor-list">${matches.slice(start,start+30).map(league=>{
        const locked=followed.has(league.id), on=locked||leagueShown(league,settings);
        return `<button class="live-tv-button" data-sports-action="event-edit-toggle" data-value="${escapeHtml(league.id)}" aria-pressed="${on}"${locked?" disabled":""}><span>${escapeHtml(league.name)}</span><span>${locked?"Following":on?"On":"Off"}</span></button>`;
      }).join("")}</div><div class="sports-event-pages">${start>0?'<button class="live-tv-button" data-sports-action="event-edit-previous">Previous leagues</button>':""}<span>${matches.length ? start+1:0}–${Math.min(start+30,matches.length)} of ${matches.length} leagues</span>${start+30<matches.length?'<button class="live-tv-button" data-sports-action="event-edit-next">Next leagues</button>':""}</div>`;
    content.querySelector('[data-events="region"]').onchange = event => {
      settings.region = event.target.value; this.saveEventSettings(); this.renderContent(); content.querySelector('[data-events="region"]')?.focus();
    };
    content.querySelector('[data-events="search"]').oninput = event => {
      state.eventLeagueSearch = event.target.value; state.eventEditorPage = 0; this.renderContent();
      const input=content.querySelector('[data-events="search"]'); input.focus(); input.setSelectionRange(input.value.length,input.value.length);
    };
  },

  saveEventSettings() {
    localStorage.setItem(this.state.eventSettingsKey, JSON.stringify(this.state.eventSettings));
  },

  async loadEventDay(focus, force = false) {
    const state = this.state;
    this.cancelEventSchedule();
    const token = state.eventRequest;
    const current = () => this.state === state && state.allEvents && token === state.eventRequest;
    state.eventAbort = typeof AbortController === "function" ? new AbortController() : null;
    state.eventLoading = true;
    state.eventStatus = "Loading events…";
    state.events = [];
    state.eventPage = 0;
    state.eventChecked = new Map();
    state.eventDate = espnDate(state.eventDay);
    this.renderContent();
    const selected = activeEventLeagues(leagues, state.eventSettings, state.follows);
    await loadEventSchedule({leagues:selected,date:state.eventDate,current,cache:state.eventCache,checked:state.eventChecked,force,signal:state.eventAbort?.signal,
      mapEvent:(event,league)=>{const game=eventFromEspn(event,league,null);return game ? {...game,id:league.id+":"+game.id,sport:league.sport}:null;},
      onUpdate:({events,completed,total,failures})=>{
        state.events=events; state.eventLoading=completed<total;
        state.eventStatus=completed<total ? `Loading events… ${completed} of ${total} leagues` : failures ? `${failures} league schedules could not load. Select Refresh to try again.` : "";
        this.renderEventResults();
      }
    });
    if (current() && focus) this.container.querySelector(`[data-sports-action="event-${focus}"]`)?.focus();
    if (current()) this.scheduleEventPoll();
  },

  async loadMyTeamPage(key,start=0,force=false) {
    const state=this.state,owner=calendarScopeKey();
    const team=state.follows.find(team=>team.key===key);if(!team)return;
    state.myRowAbort?.abort();const controller=new AbortController();state.myRowAbort=controller;
    const current=()=>this.state===state&&state.myRowAbort===controller&&!controller.signal.aborted&&owner===calendarScopeKey();
    state.myRowStatus={key,text:'Loading full team schedule…'};this.renderContent();
    try{
      const page=await mySportsSources.loadTeamPage(team,{start,force,signal:controller.signal,current});
      if(!current())return;
      delete state.myRowPages[key];state.myRowPages[key]=page;
      while(Object.keys(state.myRowPages).length>8)delete state.myRowPages[Object.keys(state.myRowPages)[0]];
      state.myRowStatus=null;
    }catch(error){if(!current())return;state.myRowStatus={key,text:'The full schedule could not load. Select Full schedule to retry.'};}
    finally{if(state.myRowAbort===controller)state.myRowAbort=null;}
    if(this.state!==state||owner!==calendarScopeKey())return;
    this.renderContent();
    const row=[...this.container.querySelectorAll('[data-my-row]')].find(node=>node.dataset.myRow===key);
    (row?.querySelector('[data-game]')||row?.querySelector('button'))?.focus();
  },

  async loadGames(follows,current=()=>Boolean(this.state),force=false) {
    const state=this.state,controller=new AbortController();
    state.followedGamesAbort?.abort();state.followedGamesAbort=controller;
    try {
      const result=await mySportsSources.load(follows,{signal:controller.signal,force,current});
      if(!current())return [];
      if(result.failures)state.warnings.push(`${result.failures} team schedules could not fully load. Refresh to retry.`);
      return result.games;
    } finally {
      if(state.followedGamesAbort===controller)state.followedGamesAbort=null;
    }
  },

  async loadChannels(sources) {
    if(this.state.localMode)return this.discoverLocal(sources);
    const result=await this.discoverSports(sources,this.state.games,networks);
    if(result.current){this.state.gameMatches=result.matches;this.state.gameMatchFailures=new Set(result.failures?[...result.matches.keys()]:[]);if(result.failures)this.state.warnings.push("Some channel categories could not load. Refresh to retry.");}
    return result.channels;
  },

  cancelSportsDiscovery() {
    this.sportsController?.abort();this.sportsController=null;
    if(this.state)this.state.gameChannelLoading=null;
  },

  async channelCategoryRequest(path,controller,current) {
    if(!current())throw new Error("Search cancelled");
    const reading=new AbortController(),cancel=()=>reading.abort();
    controller.signal.addEventListener("abort",cancel,{once:true});
    const timer=setTimeout(cancel,20000);
    try{return await this.api(path,{signal:reading.signal,localCatalog:true});}
    finally{clearTimeout(timer);controller.signal.removeEventListener("abort",cancel);}
  },

  async discoverSports(sources,games,networkRows=[]) {
    this.cancelSportsDiscovery();
    const state=this.state,owner=calendarScopeKey(),token=SessionStore.accessToken;
    const controller=new AbortController();this.sportsController=controller;
    const current=()=>this.state===state&&!controller.signal.aborted&&owner===calendarScopeKey()&&token===SessionStore.accessToken;
    const result=await discoverSportsChannels({sources,games,networks:networkRows,current,parsePlaylist:importM3u,
      hidden:channel=>this.isHiddenChannel(channel),request:path=>this.channelCategoryRequest(path,controller,current)});
    return {...result,current:current()};
  },

  async resolveGameChannels(game,overlay) {
    const state=this.state,promise=this.discoverSports(state.sources,[game]);
    state.gameChannelLoading=game.id;
    overlay.querySelector(".live-tv-manager-body").innerHTML=this.renderGameDetails(game);
    const result=await promise;
    if(!result.current||!overlay.isConnected||this.state!==state)return;
    state.gameChannelLoading=null;
    if(!state.gameMatches)state.gameMatches=new Map();
    const key=sportsChannelKey(game);state.gameMatches.set(key,result.matches.get(key)||[]);
    while(state.gameMatches.size>64)state.gameMatches.delete(state.gameMatches.keys().next().value);
    const body=overlay.querySelector(".live-tv-manager-body"),focused=document.activeElement;
    const channel=focused?.dataset?.channel,source=focused?.dataset?.source;
    body.innerHTML=this.renderGameDetails(game);
    if(!state.gameMatchFailures)state.gameMatchFailures=new Set();
    if(result.failures){const warning=document.createElement("p");warning.setAttribute("role","status");warning.textContent="Some channel categories could not load. Close and reopen to retry.";body.appendChild(warning);state.gameMatchFailures.add(key);}else state.gameMatchFailures.delete(key);
    if(channel)[...body.querySelectorAll("[data-channel]")].find(button=>button.dataset.channel===channel&&button.dataset.source===source)?.focus();
  },

  cancelLocalDiscovery() {
    clearTimeout(this.localSearchTimer);this.localSearchTimer=null;
    this.localController?.abort();this.localController=null;
    if(this.state)this.state.localSearching=false;
  },

  async discoverLocal(sources,query="") {
    this.cancelLocalDiscovery();
    const state=this.state,owner=calendarScopeKey(),token=SessionStore.accessToken;
    const controller=new AbortController();this.localController=controller;
    const current=()=>this.state===state&&!controller.signal.aborted&&owner===calendarScopeKey()&&token===SessionStore.accessToken;
    const result=await discoverLocalChannels({sources,query,market:state.market||{},current,
      parsePlaylist:importM3u,hidden:channel=>this.isHiddenChannel(channel),
      request:path=>this.channelCategoryRequest(path,controller,current)
    });
    if(current()){state.localDiscoveryFailed=result.failures>0;state.localDiscoveryWarning=result.failures?"Some channel categories could not load. Retry to refresh your sources.":result.limited?"Showing the first matching feeds. Search by call sign, network or city to narrow the results.":"";}
    return current()?result.channels:[];
  },

  async searchLocalChannels(query) {
    const state=this.state;
    if(!state?.localSelected)return;
    if(!query.trim()){
      const focused=this.container?.querySelector("#local-feed-search")===document.activeElement;
      state.channels=state.localMatchedChannels||[];this.renderContent();
      if(focused)this.container.querySelector("#local-feed-search")?.focus();return;
    }
    const promise=this.discoverLocal(state.sources,query),controller=this.localController;
    const wasFocused=this.container?.querySelector("#local-feed-search")===document.activeElement;
    state.localSearching=true;this.renderContent();
    if(wasFocused){const input=this.container.querySelector("#local-feed-search");input?.focus();input?.setSelectionRange(query.length,query.length);}
    const channels=await promise;
    if(this.state!==state||controller!==this.localController||controller.signal.aborted||state.localQuery!==query)return;
    const unique=new Map([...(state.localMatchedChannels||[]),...channels].map(channel=>[JSON.stringify([channel.sourceId,channel.id]),channel]));
    state.channels=[...unique.values()];state.localSearching=false;
    const focused=this.container?.querySelector("#local-feed-search")===document.activeElement;
    this.renderContent();
    if(focused){const input=this.container.querySelector("#local-feed-search");input?.focus();input?.setSelectionRange(query.length,query.length);}
  },

  isHiddenChannel(channel) {
    const hiddenGroups = this.state?.hiddenGroups;
    const hiddenChannels = this.state?.hiddenChannels;
    if (!hiddenGroups || !hiddenChannels) return false;
    if (hiddenGroups.has(channel.groupId) || hiddenGroups.has(channel.group)) return true;
    return hiddenChannels.has(`${channel.sourceId}:${channel.id}`);
  },

  async playChannel(sourceId, channelId, title, resolvedUrl="") {
    this.stopSportsPreview();
    const screenState = this.state;
    if (!screenState) return;
    const owner = calendarScopeKey(), historyOwner = liveGuideHistoryOwner();
    const current = () => this.state === screenState && owner === calendarScopeKey()
      && historyOwner.session === liveGuideHistoryOwner().session;
    const channel = [...screenState.channels,...[...(screenState.gameMatches?.values()||[])].flat()].find(
      (entry) => String(entry.sourceId) === String(sourceId) && String(entry.id) === String(channelId)
    );
    if (!channel) return;
    try {
      let url = resolvedUrl || channel.url;
      if (!resolvedUrl && channel.sourceType === "xtream") {
        const data = await this.api(
          `/stream-ticket?playlistId=${encodeURIComponent(channel.sourceId)}&kind=live&id=${encodeURIComponent(channel.id)}&ext=m3u8`
        );
        if (!current()) return;
        url = liveHlsProxyUrl(SUPABASE_URL, data.ticket);
      }
      if (!current()) return;
      if (!url) throw new Error("This channel has no playable link.");
      const isRawTs = /\.ts(\?|$)/i.test(url);
      const mimeType = isRawTs ? "video/mp2t" : "application/vnd.apple.mpegurl";
      Router.navigate("player", {
        streamUrl: url,
        itemType: "live",
        liveChannelKey: liveChannelIdentity(channel.sourceId, channel),
        liveHistoryOwner: historyOwner,
        liveAddToRecent: !/(?:\bxxx\b|\badult\b|\bporn)/i.test([channel.group, channel.name].join(" ")),
        liveReturnRoute:screenState.localMode?"local":"sports",
        playerTitle: title || channel.name,
        streamCandidates: [{
          id: `rooster-sports-${Date.now()}`,
          url,
          title: title || channel.name,
          addonName: "Rooster TV",
          mimeType,
          sourceType: mimeType
        }],
        playbackSourceContext: { providerName: "Rooster TV Sports", addonName: "Rooster TV" }
      });
    } catch (error) {
      if (!current()) return;
      this.state.status = error?.message || "This channel could not be opened.";
      this.renderContent();
    }
  },

  onClick(event) {
    if (!this.state) return;
    const button = event.target.closest("[data-sports-action]");
    if (!button) return;
    const action = button.dataset.sportsAction;
    this.cancelSportsOkPress();
    this.quickWatchSequence=(this.quickWatchSequence||0)+1;
    if(action==='preview')return this.previewSportsChannel(button.dataset.source,button.dataset.channel,button.dataset.title);
    if(action==='preview-fullscreen')return this.sportsPreview?.fullscreen();
    if(action==='preview-stop'){this.stopSportsPreview();this.restoreSportsPreviewFocus();return;}
    if(action==='preview-retry'){const preview=this.sportsPreview;return preview?.select(preview.state.channel,preview.state.key);}
    if(['my','all-events','networks','tables','choose','my-sport','refresh'].includes(action))this.stopSportsPreview();
    if(this.state.myRowAbort){this.state.myRowAbort.abort();this.state.myRowAbort=null;this.state.myRowStatus=null;}
    if(action==="local-station") {
      const row=this.localRows().find(item=>item.key===button.dataset.localStation);
      if(!row)return;
      if(row.hits.length===1)return this.playChannel(row.hits[0].sourceId,row.hits[0].id,row.title);
      this.state.localStationPage=this.state.localPage||0;this.state.localSelected=row.key;this.state.localQuery="";this.state.localPage=0;
      this.renderContent();this.container.querySelector("#local-feed-search")?.focus();return;
    }
    if(action==="local-back")return this.closeLocalStation();
    if(action==="local-retry")return this.requestLocal();
    if(action==="local-next"||action==="local-previous") {
      this.state.localPage+=(action==="local-next"?1:-1);this.renderContent();this.container.querySelector(".local-station-row")?.focus();return;
    }
    if (action === "my-sport") {
      this.state.mySport=this.state.mySport===button.dataset.value?'all':button.dataset.value;
      this.state.teamKey='all';this.state.myTeamPage=0;this.state.myHeroIndex=0;this.state.myRowStarts={};
      this.cancelEventSchedule();this.state.tables=false;this.state.networks=false;this.state.allEvents=false;this.state.choosing=false;
      this.renderContent();this.container.querySelector('.sports-my-hero')?.focus();return;
    }
    if(action==="my-full-schedule")return this.loadMyTeamPage(button.dataset.row,0,true);
    if (action.startsWith("my-row-")) {
      const key=button.dataset.row;
      const row=key==="upcoming"?this.state.myModel?.upcoming:this.state.myModel?.rows.find(row=>row.key===key);
      if(!row)return;
      if(row.fullSchedule)return this.loadMyTeamPage(key,Math.max(0,row.start+(action==="my-row-next"?6:-6)));
      this.state.myRowStarts[key]=Math.max(0,row.start+(action==="my-row-next"?6:-6));
      this.renderContent();
      [...this.container.querySelectorAll('[data-my-row]')].find(node=>node.dataset.myRow===key)?.querySelector('[data-sports-action="game"]')?.focus();
      return;
    }
    if (action==="my-hero-prev" || action==="my-hero-next") {
      this.state.myHeroIndex=Math.max(0,(this.state.myModel?.heroIndex||0)+(action==="my-hero-next"?1:-1));
      this.renderContent();this.container.querySelector('.sports-my-hero')?.focus();return;
    }
    if (action==="my-teams-prev" || action==="my-teams-next") {
      this.state.myTeamPage=Math.max(0,(this.state.myModel?.teamPage||0)+(action==="my-teams-next"?1:-1));
      this.renderContent();this.container.querySelector('.sports-my-row:not([data-my-row="upcoming"]) [data-game]')?.focus();return;
    }
    if (action === "game") return this.openGame(button.dataset.game);
    if (action === "close-game") return this.closeGame();
    if (action === "event-edit") {
      this.cancelEventSchedule(); this.state.editingEventLeagues=true; this.renderContent(); return;
    }
    if (action === "event-edit-done") {
      this.state.editingEventLeagues=false; this.state.eventSport="all"; this.state.eventLeague="all"; return this.loadEventDay("edit");
    }
    if (action.startsWith("event-edit-")) {
      const state=this.state, id=button.dataset.value;
      if(action==="event-edit-sport") {state.eventEditorSport=state.eventEditorSport===id?null:id;state.eventEditorPage=0;}
      if(action==="event-edit-next") state.eventEditorPage++;
      if(action==="event-edit-previous") state.eventEditorPage--;
      if(action==="event-edit-toggle") {const league=leagues.find(item=>item.id===id);state.eventSettings=setLeagueShown(league,state.eventSettings,!leagueShown(league,state.eventSettings));}
      if(action==="event-edit-on" || action==="event-edit-off") {
        const followed=new Set(state.follows.map(team=>team.leagueId));
        for(const league of leagues.filter(item=>(!state.eventEditorSport||item.sport===state.eventEditorSport)&&(!state.eventLeagueSearch||`${item.name} ${item.sport}`.toLowerCase().includes(state.eventLeagueSearch.toLowerCase())))) {
          if(!followed.has(league.id)) state.eventSettings=setLeagueShown(league,state.eventSettings,action==="event-edit-on");
        }
      }
      this.saveEventSettings();this.renderContent();
      [...this.container.querySelectorAll("[data-sports-action]")].find(item=>item.dataset.sportsAction===action&&item.dataset.value===id)?.focus();return;
    }
    if (action === "event-day") {this.state.eventDay=Number(button.dataset.value);return this.loadEventDay();}
    if (action === "event-sport") {this.state.eventSport=button.dataset.value;this.state.eventLeague="all";this.state.eventPage=0;this.renderContent();return;}
    if (action === "event-league") {this.state.eventLeague=button.dataset.value;this.state.eventPage=0;this.renderContent();return;}
    if (action === "event-next" || action === "event-previous") {
      this.state.eventPage += action==="event-next"?1:-1;this.renderEventResults();
      this.container.querySelector("#sports-event-results [data-game]")?.focus();return;
    }
    if (["my", "all-events", "networks", "tables"].includes(action)) {
      this.cancelEventSchedule();
      this.state.editingEventLeagues = false;
      if(action==="my"){this.state.mySport="all";this.state.teamKey="all";}
      this.state.tables = action === "tables";
      this.state.networks = action === "networks";
      this.state.choosing = false;
      this.state.allEvents = action === "all-events";
      if (this.state.tables) loadStandings(this, this.state.tableLeague || leagues[0]);
      else if (this.state.allEvents) this.loadEventDay();
      else this.renderContent();
      return;
    }
    if (action === "hide") {
      this.state.hideScores = !this.state.hideScores;
      localStorage.setItem("roostertv:sports:hideScores:" + ProfileManager.getActiveProfileId(), String(this.state.hideScores));
      button.setAttribute("aria-pressed", String(this.state.hideScores));
      this.renderContent();
      return;
    }
    if (action === "choose") return this.chooseLeague(this.state.league || leagues[0]);
    if (action === "prev-teams") return this.chooseLeague(this.state.league, this.state.teamPage - 1);
    if (action === "next-teams") return this.chooseLeague(this.state.league, this.state.teamPage + 1);
    if (action === "follow") return this.toggleTeam(Number(button.dataset.index));
    if (action === "done") {
      this.state.choosing = false;
      this.load();
      return;
    }
    if (action === "sign-in") {
      Router.navigate("authSignIn");
      return;
    }
    if (action === "edit-zip" || action === "cancel-zip") {
      this.state.editingZip = action === "edit-zip";
      this.state.localError = "";
      this.renderContent();
      this.container.querySelector("#local-zip")?.focus();
      return;
    }
    if (action === "save-zip") {
      const zip = this.container.querySelector("#local-zip")?.value.trim() || "";
      if (/^[0-9]{5}$/.test(zip)) this.requestLocal(zip);
      else { this.state.localError = "Enter a five-digit ZIP."; this.renderContent(); }
      return;
    }
    if (action === "refresh") {
      if (this.state.tables) loadStandings(this, this.state.tableLeague || leagues[0]);
      if (this.state.allEvents) return this.loadEventDay(null, true);
      if (this.state.localMode) return this.requestLocal();
      this.load({force:true});
      return;
    }
    if (action === "team") {
      this.state.teamKey = button.dataset.team || "all";
      this.state.myTeamPage=0;this.state.myHeroIndex=0;
      this.renderContent();
      return;
    }
    if (action === "open-guide") {
      Router.navigate("live");
      return;
    }
    if (action === "play") {
      this.playChannel(button.dataset.source || "", button.dataset.channel || "", button.dataset.title || "");
    }
  }
};
