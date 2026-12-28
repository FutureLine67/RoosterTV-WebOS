import {LiveGuideDisplay} from './liveGuideDisplay.js';
import {LiveGuideSources} from './liveGuideSources.js';
import {visibilityForState,createGuideVisibility} from '../../../core/profile/liveGuideVisibility.js';
import {LiveGuidePreferences} from '../../../core/profile/liveGuidePreferences.js';
import {LiveGuideSettings} from './liveGuideSettings.js';
import { sourceTitleKey, yearFromValue } from "../../../core/streams/iptvVodSource.js";
import { TmdbService } from "../../../core/tmdb/tmdbService.js";
import { readXmltvGuide } from "./xmltvGuide.js";
import { channelGuidePage } from "./xtreamGuide.js";
import { LiveChannelLoading } from "./liveChannelLoading.js";
import { LiveGuidePreview } from "./liveGuidePreview.js";
import { LiveGuideFavorites } from "./liveGuideFavorites.js";
import { LiveGuideSearch } from "./liveGuideSearch.js";
import { LiveSavedGuide } from "./liveSavedGuide.js";
import { LiveGuideCalendar } from "./liveGuideCalendar.js";
import { liveChannelIdentity } from "../../../core/calendar/liveChannelIdentity.js";
import { liveGuideHistoryOwner } from "../../../core/profile/liveGuideHistory.js";
import { guestIptv } from "../../../core/profile/sourceSetup.js";
import { ProfileManager } from "../../../core/profile/profileManager.js";
import { Router } from "../../navigation/routerState.js";
import { ScreenUtils } from "../../navigation/screen.js";
import {
  bindBroadcastNavigation,
  renderBroadcastNavigation,
  broadcastKeyDown
} from "../../components/broadcastNavigation.js";
import { initPasswordReveals } from "../../components/passwordReveal.js";
import { AuthManager } from "../../../core/auth/authManager.js";
import { SessionStore } from "../../../core/storage/sessionStore.js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "../../../config.js";
import { liveHlsProxyUrl } from "../../../core/streams/liveStreamUrl.js";
import { mediaMimeType, parseM3u } from "../../../liveTvParsers.js";

export { mediaMimeType, parseM3u };

// Signed-in playlists use the shared encrypted livetv-cloud record. A guest
// can store an M3U URL in this TV, separately from any account.

const API_BASE = `${SUPABASE_URL}/functions/v1/livetv-cloud/v1`;
const GUIDE_WINDOW_MS = 2 * 60 * 60 * 1000;
const GUIDE_SLOT_MS = 30 * 60 * 1000;
// The guide can move two hours per press, within one day of now. Keep enough
// programmes for the furthest visible window instead of every day the provider
// sends; an XMLTV file with a week of data otherwise stays in memory all session.

const GUIDE_MAX_OFFSET_MS = 24 * 60 * 60 * 1000;
export const VOD_PAGE_SIZE = 60;
const TABS = [
  { id: "guide", label: "Guide" },
  { id: "movies", label: "Movies" },
  { id: "series", label: "TV Shows" }
];
const GUIDE_PAGE_SIZE = 30;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function guideKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function liveChannelKey(sourceId, channel) {
  return `${sourceId}:${channel?.id || channel?.name || ""}`;
}

// A flat slice can put every card in the first category. Take one card from
// each category in turn, then the next round, so the first page still shows
// what the library contains.
function spreadVodPage(items, limit, groupOf) {
  const all = Array.isArray(items) ? items : [];
  if (all.length <= limit) return all;
  const groups = new Map();
  all.forEach((item) => {
    const key = String(groupOf(item) || "");
    const list = groups.get(key) || [];
    list.push(item);
    groups.set(key, list);
  });
  const picked = [];
  let index = 0;
  while (picked.length < limit) {
    let added = false;
    for (const list of groups.values()) {
      if (index >= list.length) continue;
      picked.push(list[index]);
      added = true;
      if (picked.length >= limit) break;
    }
    if (!added) break;
    index += 1;
  }
  return picked;
}

export const LiveTvScreen = {
  ...LiveChannelLoading,
  ...LiveGuidePreview,
  ...LiveGuideFavorites,
  ...LiveGuideCalendar,
  ...LiveSavedGuide,
  ...LiveGuideSearch,
  ...LiveGuideSettings,
  ...LiveGuideSources,
  ...LiveGuideDisplay,
  container: null,
  state: null,
  clickHandler: null,
  changeHandler: null,
  submitHandler: null,

  async mount({ manageSources = false, calendarChannel = "", calendarTime = 0 } = {}, context = {}) {
    this.container = document.getElementById("live");
    if (!this.container) return;
    ScreenUtils.show(this.container);
    this.state = {
      guest: AuthManager.isAuthenticated ? null : guestIptv(ProfileManager.getActiveProfileId()),
      session: AuthManager.sessionGeneration,
      profile: ProfileManager.getActiveProfileId(),
      calendarTarget: calendarChannel,
      guideAllSources:!calendarChannel,
      sourceGroupCollapsed:false,
      sources: [],
      hiddenGroups: new Set(),
      hiddenChannels: new Set(),
      sourceId: calendarChannel.split("|")[0],
      tab: "guide",
      category: "all",
      channels: [],
      movies: [],
      moviePage: null,
      series: [],
      guide: new Map(),
      guideLoaded: false,
      guideLoading: false,
      guideOffset: 0,
      epgError: "",
      liveCategoryOrder: [],
      movieCategoryOrder: [],
      seriesCategoryOrder: [],
      loading: false,
      error: "",
      managerOpen: false,
      seriesDetail: null,
      seriesLoading: false,
      moviesLoading: false,
      seriesCatalogLoading: false,
      moviesLoaded: false,
      seriesLoaded: false,
      movieLimit: VOD_PAGE_SIZE,
      seriesLimit: VOD_PAGE_SIZE,
      catalogWarnings: [],
      status: ""
    };
    this.clickHandler = (event) => this.onClick(event);
    this.changeHandler = (event) => this.onChange(event);
    this.submitHandler = (event) => this.onSubmit(event);
    this.container.addEventListener("click", this.clickHandler);
    this.container.addEventListener("change", this.changeHandler);
    this.container.addEventListener("submit", this.submitHandler);
    this.renderShell();
    this.bindGuidePreview();
    void this.loadGuideDisplay();
    bindBroadcastNavigation(this.container);
    if (this.restoreChannelRoute(context)) return;
    const state = this.state;
    await this.refreshSources();
    if (calendarChannel && this.state === state) {
      const channel = this.channelPages
        ? await this.findCalendarChannel(calendarChannel)
        : state.channels.find(item => liveChannelIdentity(state.sourceId, item) === calendarChannel);
      if (this.state !== state) return;
      if (channel) {
        state.category = channel.groupId || "all";
        state.guideOffset = this.clampGuideOffset(calendarTime - Date.now());
        this.renderContent();
        const channels = this.container.querySelectorAll(".live-guide-channel");
        Array.from(channels).find(node => node.dataset.id === String(channel.id))?.focus();
      }
    }
    if (this.state === state) state.calendarTarget = "";
    if (manageSources && this.state === state) {
      this.state.managerOpen = true;
      this.renderManager();
    }
  },

  onKeyDown: broadcastKeyDown,

  consumeBackRequest() {
    if(this.state?.displayOpen){void this.displayAction('display-close');return true;}
    if(this.state?.guideSearch){this.closeGuideSearch();this.renderContent();this.container.querySelector('[data-live-action="search-guide"]')?.focus();return true;}
    if (this.state?.selectedProgramme) {
      const selected=this.state.selectedProgramme;
      this.favoriteController?.abort();
      this.state.selectedProgramme = null;
      this.renderContent();
      const choices=[...this.container.querySelectorAll('[data-live-action="programme"], .live-guide-channel')];
      (choices.find(node=>node.dataset.id===selected.channel.id&&Number(node.dataset.start)===selected.programme.start.getTime())||choices.find(node=>node.dataset.id===selected.channel.id))?.focus();
      return true;
    }
    if (this.state?.managerOpen) {
      this.state.managerOpen = false;
      this.renderContent();
      this.container.querySelector(this.state.tab==='guide'?'[data-live-action="guide-options"]':'[data-live-action="manage"]')?.focus();
      return true;
    }
    if (this.state?.guideOptionsOpen&&this.state.tab==='guide') {
      this.state.guideOptionsOpen=false;this.renderContent();
      this.container.querySelector('[data-live-action="guide-options"]')?.focus();return true;
    }
    if (this.state?.seriesDetail) {
      this.state.seriesDetail = null;
      this.renderContent();
      return true;
    }
    return false;
  },

  cleanup() {
    this.displayController?.abort();
    this.guidePreferencesController?.abort();this.categoryPreferencesController?.abort();
    this.closeGuideSearch();
    this.stopGuidePreview();
    this.clearChannelPages();
    this.guideController?.abort();
    this.loadToken = (this.loadToken || 0) + 1;
    if (this.container) {
      this.container.removeEventListener("click", this.clickHandler);
      this.container.removeEventListener("change", this.changeHandler);
      this.container.removeEventListener("submit", this.submitHandler);
      this.container.removeEventListener("focusin", this.guideFocusHandler);
      ScreenUtils.hide(this.container);
      this.container.innerHTML = "";
    }
    if (this.state) {
      this.state.guide?.clear?.();
      this.state.sources = [];
      this.state.channels = [];
      this.state.movies = [];
      this.state.series = [];
      this.state.seriesDetail = null;
    }
    this.container = null;
    this.state = null;
    this.clickHandler = null;
    this.changeHandler = null;
    this.submitHandler = null;
  },

  async api(path, options = {}) {
    if (this.state.session !== AuthManager.sessionGeneration) throw new Error("Session changed.");
    const guest = this.state.guest;
    if (guest) {
      const query = new URLSearchParams(path.split("?")[1]);
      if (path === "/playlists") return options.method === "POST" ? guest.add(JSON.parse(options.body)) : guest.list();
      if (path.startsWith("/playlists?") && options.method === "DELETE") return guest.remove(query.get("id"));
      if (path.startsWith("/catalog?") && query.get("kind") === "m3u") return guest.catalog(query.get("playlistId"), options.signal, options.raw);
      if (path === "/preferences") return guest.hide(JSON.parse(options.body).hiddenGroups);
      throw new Error("Sign in for Xtream sources.");
    }
    const token = SessionStore.accessToken;
    if (!token) throw new Error("Sign in to use Live TV.");
    const headers = {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    };
    const response = await fetch(`${API_BASE}${path}`, { ...options, headers, redirect: "error", cache: "no-store" });
    if (response.status === 401) throw new Error("Your session expired. Sign in again.");
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Live TV request failed (${response.status})`);
    }
    return options.raw ? response : options.text ? response.text() : response.json();
  },

  renderShell() {
    const navigation = renderBroadcastNavigation({
      selectedRoute: "live",
      profile: { activeProfileName: "Rooster TV" }
    });
    this.container.innerHTML = `
      <div class="live-tv-shell broadcast-navigation">
        ${navigation}
        <main class="live-tv-main">
          <div id="live-guide-options" class="live-guide-options">
          <button type="button" class="live-tv-button" data-live-action="display-open">Guide display</button>
          <button type="button" class="live-tv-button live-guide-options-close" data-live-action="guide-options-close">Back to Guide</button>
          <header class="live-tv-header">
            <div>
              <p class="live-tv-eyebrow">Rooster TV</p>
              <h1>Live TV</h1>
              <p class="live-tv-intro">${this.state.guest ? "Guest playlists are saved only in this TV." : "Your playlists, guide and on-demand library, synced to this account."}</p>
            </div>
            <div class="live-tv-header-actions">
              <label class="live-tv-source-picker">
                <span>Source</span>
                <select id="live-source-select" aria-label="Playlist source"></select>
              </label>
              <button type="button" class="live-tv-button" data-live-action="refresh">Refresh</button>
              <button type="button" class="live-tv-button live-tv-button-primary" data-live-action="manage">Manage sources</button>
            </div>
          </header>
          <div class="live-tv-tabs" role="tablist" aria-label="Live TV views">
            ${TABS.map((tab) => `<button type="button" role="tab" class="live-tv-tab" data-live-action="tab" data-tab="${tab.id}">${tab.label}</button>`).join("")}
          </div>
          </div>
          <section id="live-guide-header" class="live-guide-info-header" aria-label="Selected programme">
            <div class="live-guide-info-poster"><img id="live-guide-header-logo" alt="" hidden /></div>
            <button type="button" class="live-guide-options-toggle" data-live-action="guide-options" aria-label="Guide options" aria-controls="live-guide-options" aria-expanded="false"><span aria-hidden="true">⚙</span></button>
            <div class="live-guide-info-copy">
              <p id="live-guide-header-channel"></p><h2 id="live-guide-header-title">Choose a channel</h2>
              <p id="live-guide-header-category"></p><p id="live-guide-header-time"></p><progress max="1" value="0" hidden></progress>
              <p id="live-guide-header-description">No program information</p>
            </div>
            <div class="live-guide-preview-column">
              <button id="live-guide-preview" class="live-guide-preview" data-live-action="preview-fullscreen" aria-label="Channel preview; OK for fullscreen">
                <span id="live-guide-preview-status">Press OK on a channel to preview</span>
              </button>
              <button id="live-guide-stop-preview" class="live-tv-button" data-live-action="stop-preview" hidden>Stop preview</button>
            </div>
          </section>
          <div id="live-tv-content" class="live-tv-content"></div>
        </main>
        <div id="live-tv-manager" class="live-tv-manager" hidden></div>
      </div>
    `;
    this.renderContent();
  },

  renderContent() {
    const content = this.container?.querySelector("#live-tv-content");
    if (!content || !this.state) return;
    this.paintGuideDisplay();
    this.paintGuideHeader();
    const guideMode=this.state.tab==='guide',optionsOpen=Boolean(this.state.guideOptionsOpen);
    this.container.classList.toggle('live-guide-options-open',guideMode&&optionsOpen);
    const options=this.container.querySelector('#live-guide-options');
    options?.setAttribute('aria-hidden',String(guideMode&&!optionsOpen));
    if(guideMode&&optionsOpen){options?.setAttribute('role','dialog');options?.setAttribute('aria-label','Guide options');}else options?.removeAttribute('role');
    this.container.querySelector('[data-live-action="guide-options"]')?.setAttribute('aria-expanded',String(optionsOpen));
    const categoryScroll = content.querySelector('.live-guide-categories')?.scrollTop || 0;
    const focused = document.activeElement;
    const focus = !this.state.selectedProgramme && !this.state.managerOpen && content.contains(focused) && focused.dataset.liveAction
      ? {liveAction:focused.dataset.liveAction, id:focused.dataset.id, category:focused.dataset.category, group:focused.dataset.group, source:focused.dataset.source, start:focused.dataset.start}
      : null;
    this.container.querySelectorAll(".live-tv-tab").forEach((button) => {
      const active = button.dataset.tab === this.state.tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    const visibleSources=this.state.tab==='guide'?this.visibleGuideSources():this.state.sources.filter(source=>source.enabled!==false&&!this.state.hiddenPlaylists?.has(source.id));
    const select = this.container.querySelector("#live-source-select");
    if (select) {
      select.innerHTML = visibleSources.length
        ? visibleSources.map((source) => `<option value="${escapeHtml(source.id)}"${source.id === this.state.sourceId ? " selected" : ""}>${escapeHtml(source.name)}</option>`).join("")
        : '<option value="">No sources yet</option>';
      select.disabled = this.state.loading || visibleSources.length < 2;
    }
    if(this.state.displayOpen){this.renderDisplayPanel();}
    else if (this.state.selectedProgramme) {
      const manager = this.container.querySelector("#live-tv-manager");
      const dialogFocus = manager.contains(focused) ? focused.dataset.liveAction : null;
      const { programme, channel } = this.state.selectedProgramme;
      manager.hidden = false;
      manager.innerHTML = `<section class="live-tv-manager-panel" role="dialog" aria-label="Programme">
        <h2>${escapeHtml([programme.title,this.displayValue('show_episode_numbers')?programme.episode:''].filter(Boolean).join(" · "))}</h2><p>${escapeHtml(programme.category||"")}</p><p>${escapeHtml(channel.name)} · ${this.guideTime(programme.start)} – ${this.guideTime(programme.stop)}</p>
        <p>${escapeHtml(programme.description || "")}</p>
        <button class="live-tv-button" data-live-action="watch-programme">Watch channel</button>
        <button class="live-tv-button" data-live-action="save-programme" aria-disabled="${Boolean(this.state.selectedProgramme.calendarBusy)}">${this.state.selectedProgramme.calendarBusy ? "Loading Calendar…" : this.state.selectedProgramme.calendarSaved === undefined ? "Retry Calendar" : this.state.selectedProgramme.calendarSaved ? "Remove from Calendar" : "Add to Calendar"}</button>
        <button class="live-tv-button" data-live-action="favorite-programme" aria-disabled="${Boolean(this.state.selectedProgramme.favoriteBusy)}">${this.state.selectedProgramme.favoriteBusy ? 'Loading favorites…' : this.state.selectedProgramme.favorite === undefined ? 'Retry favorites' : this.state.selectedProgramme.favorite ? 'Remove from favorites' : 'Add to favorites'}</button>
        <button class="live-tv-button" data-live-action="close-programme">Back</button>
        <p role="status">${escapeHtml(this.state.selectedProgramme.status || "")}</p></section>`;
      ([...manager.querySelectorAll('button')].find(node=>node.dataset.liveAction===dialogFocus)||manager.querySelector('button'))?.focus();
    } else if(this.state.guideSearch)this.renderGuideSearch();
    else if (this.state.managerOpen) this.renderManager();
    else {
      const manager = this.container.querySelector("#live-tv-manager");
      if (manager) manager.hidden = true;
    }

    if (this.state.loading) {
      content.innerHTML = `<div class="live-tv-loading"><span class="live-tv-spinner"></span><p>Loading your live TV…</p></div>`;
      return;
    }
    if (this.state.error) {
      content.innerHTML = `
        <div class="live-tv-empty">
          <img src="assets/brand/rooster_nervous.png" alt="" style="width:12vh;height:12vh;object-fit:contain;margin:0 auto 1vh;display:block"><h2>Live TV could not load</h2>
          <p>${escapeHtml(this.state.error)}</p>
          <button type="button" class="live-tv-button" data-live-action="refresh">Try again</button>
        </div>`;
      return;
    }
    if (!this.state.sources.length) {
      content.innerHTML = `
        <div class="live-tv-empty">
          <span class="material-icons" aria-hidden="true">playlist_add</span>
          <h2>Add your first playlist</h2>
          <p>${this.state.guest ? "Add a browser-accessible M3U link, or sign in to sync sources." : "Use an M3U link or an Xtream login. Signed-in apps share these playlists."}</p>
          <button type="button" class="live-tv-button live-tv-button-primary" data-live-action="manage">Add a source</button>
        </div>`;
      return;
    }
    const categories = this.categories();
    if (this.state.category !== "all" && !categories.some((category) => category.id === this.state.category)) {
      this.state.category = "all";
    }
    let body = "";
    if (this.state.tab === "guide") body = this.renderGuide();
    else if (this.state.tab === "movies") body = this.renderMovies();
    else if (this.state.tab === "series") body = this.renderSeries();
    const warnings = this.state.catalogWarnings.length
      ? `<div class="live-tv-warning" role="status">${this.state.catalogWarnings.map((warning) => `<p>${escapeHtml(warning)}</p>`).join("")}</div>`
      : "";
    content.innerHTML = `${warnings}<div class="live-tv-view">${body}</div>${this.state.status ? `<p class="live-tv-status">${escapeHtml(this.state.status)}</p>` : ""}`;
    const changedGuidePage = this.state.guideMode === "paged" && this.state.guidePageKey !== this.guidePageChannels().map(channel => String(channel.id)).join(",");
    if (this.state.tab === "guide" && !this.state.channelPageLoading && (!this.state.guideLoaded || changedGuidePage) && !this.state.guideLoading) {
      void this.loadGuide();
    }
    // A guide-only visit must not download two full VOD libraries. Each tab
    // asks for its own library the first time it is opened.
    if (this.state.tab === "movies") {
      void this.loadMovies();
    } else if (this.state.tab === "series") {
      void this.loadSeries();
    }
    const categoryRail = content.querySelector('.live-guide-categories');
    if (categoryRail) {
      categoryRail.scrollTop = categoryScroll;
      const selected = categoryRail.querySelector('.is-active[data-category]:not([data-category="all"])');
      if (selected) {
        const row = selected.getBoundingClientRect(), rail = categoryRail.getBoundingClientRect();
        if (row.top < rail.top) categoryRail.scrollTop -= rail.top - row.top;
        else if (row.bottom > rail.bottom) categoryRail.scrollTop += row.bottom - rail.bottom;
      }
    }
    if (focus) [...content.querySelectorAll('[data-live-action]')].find(node =>
      Object.entries(focus).every(([key,value]) => value == null || node.dataset[key] === value))?.focus();
  },

  async refreshSources() {
    const state = this.state;
    if (!state || state.loading) return;
    state.loading = true;
    this.stopGuidePreview();
    this.state.error = "";
    this.renderContent();
    this.guidePreferencesController?.abort();const controller=this.guidePreferencesController=new AbortController();
    const generation=this.loadToken;
    const current=()=>this.channelOwnerCurrent(state,generation)&&!controller.signal.aborted;
    try {
      const data = await this.api("/playlists",{signal:controller.signal});
      if (!current()) return;
      this.state.sources = Array.isArray(data.playlists) ? data.playlists : [];
      const preferences=await LiveGuidePreferences.load({signal:controller.signal});
      if(!current())return;
      this.applyGuidePreferences(preferences,data);
      const visible=state.tab==='guide'?this.visibleGuideSources():this.state.sources.filter(source=>source.enabled!==false&&!this.state.hiddenPlaylists.has(source.id));
      if (!visible.some(source => source.id === this.state.sourceId)) this.state.sourceId=visible[0]?.id||'';
      if (this.state.sourceId) {
        if(state.guideAllSources)await this.selectGuideSource(state.sourceId,{all:true});else await this.loadSource();
      }
      else {
        this.clearChannelPages();
        this.state.channels = [];
        this.state.movies = [];
        this.state.series = [];
        this.state.guide = new Map();
        this.state.guideLoaded = false;
      }
    } catch (error) {
      if (current()) state.error = error?.message || "Live TV is unavailable.";
    } finally {
      if(this.guidePreferencesController===controller)this.guidePreferencesController=null;
      if (current() && state.loading) {
        state.loading = false;
        this.renderContent();
      }
    }
  },

  async catalog(kind, action, extra = {}, { retry = 1, text = false } = {}) {
    const query = new URLSearchParams({ playlistId: this.state.sourceId, kind });
    if (action) query.set("action", action);
    Object.entries(extra).forEach(([key, value]) => {
      if (value != null && value !== "") query.set(key, String(value));
    });
    let lastError = null;
    for (let attempt = 0; attempt <= retry; attempt += 1) {
      try {
        return await this.api(`/catalog?${query.toString()}`, text ? { text: true } : {});
      } catch (error) {
        lastError = error;
        if (attempt < retry) await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    }
    throw lastError;
  },

  // A very large provider answer can pass the edge function's time limit. When
  // the full movie list fails, ask for one category at a time before giving up.
  async vodStreamsByCategory(categories) {
    const ids = (Array.isArray(categories) ? categories : [])
      .map((category) => String(category?.category_id || ""))
      .filter(Boolean)
      .slice(0, 120);
    if (!ids.length) return null;
    const streams = new Map();
    let answered = 0;
    for (let index = 0; index < ids.length; index += 2) {
      const batch = ids.slice(index, index + 2);
      const parts = await Promise.all(
        batch.map((id) =>
          this.catalog("vod", "get_vod_streams", { category_id: id }, { retry: 0 }).catch(() => null)
        )
      );
      parts.forEach((part) => {
        if (!Array.isArray(part)) return;
        answered += 1;
        part.forEach((item) => {
          if (!item || typeof item !== "object") return;
          streams.set(String(item.stream_id ?? `${item.name}|${item.category_id}`), item);
        });
      });
    }
    // Some providers ignore category_id and repeat the full list; the map
    // removes those duplicates as well as any overlap between categories.
    return answered ? { streams: [...streams.values()], failed: ids.length - answered } : null;
  },

  async loadSource({skipFirstPage=false}={}) {
    const source = this.state.sources.find((item) => item.id === this.state.sourceId);
    if (!source) return;
    this.clearChannelPages();
    const loadToken = (this.loadToken || 0) + 1;
    this.loadToken = loadToken;
    this.state.loading = true;
    this.state.channels = [];
    this.state.movies = [];
    this.state.series = [];
    this.state.guide = new Map();
    this.state.guideMode = "";
    this.state.guidePageKey = "";
    this.state.guideChannelCache = new Map();
    this.guideController?.abort();
    this.state.guideUrl = "";
    this.state.guideLoaded = false;
    this.state.guideLoading = false;
    this.state.guideOffset = 0;
    this.state.epgError = "";
    this.state.liveCategoryOrder = [];
    this.state.movieCategoryOrder = [];
    this.state.seriesCategoryOrder = [];
    this.state.seriesDetail = null;
    this.state.category = "all";
    this.state.guideStart = 0;
    this.state.movieLimit = VOD_PAGE_SIZE;
    this.state.seriesLimit = VOD_PAGE_SIZE;
    this.state.moviesLoaded = false;
    this.state.seriesLoaded = false;
    this.state.catalogWarnings = [];
    this.state.moviesLoading = false;
    this.state.seriesCatalogLoading = false;
    this.renderContent();
    try {
      if (!await this.initChannelPages(source, loadToken)) return;
      this.state.loading = false;
      this.state.moviesLoading = false;
      this.state.seriesCatalogLoading = false;
      this.state.channelPageLoading = true;
      this.state.status = "";
      this.renderContent();
      // Calendar locates its saved channel; normal entry retains one page.
      if (!this.state.calendarTarget&&!skipFirstPage) await this.loadChannelPage("all", 0);
    } catch (error) {
      if (loadToken === this.loadToken){
        const message=error?.message||'This source could not be read.';
        if(this.state.tab==='guide'){this.state.channelPageLoading=false;this.state.channelPageError=message;this.state.error='';}else this.state.error=message;
      }
    } finally {
      if (loadToken === this.loadToken) {
        this.state.loading = false;
        this.renderContent();
      }
    }
  },

  addCatalogWarning(message = "") {
    if (this.state && message && !this.state.catalogWarnings.includes(message)) {
      this.state.catalogWarnings.push(message);
    }
  },

  async loadMovies() {
    if (
      !this.state ||
      this.state.moviesLoaded ||
      this.state.moviesLoading ||
      this.state.loading ||
      !this.state.sourceId
    ) {
      return;
    }
    if (this.sourceType() === "m3u") return this.loadM3uMovies();
    const sourceId = this.state.sourceId;
    const loadToken = this.loadToken;
    const isCurrent = () => loadToken === this.loadToken && this.state?.sourceId === sourceId;
    this.state.moviesLoading = true;
    this.renderContent();
    try {
      const movieCategories = await this.catalog("vod", "get_vod_categories").catch(() => []);
      if (!isCurrent()) return;
      this.state.movieCategoryOrder = (Array.isArray(movieCategories) ? movieCategories : [])
        .map((category) => String(category.category_id || ""))
        .filter(Boolean);
      let movieStreams = await this.catalog("vod", "get_vod_streams").catch(() => null);
      if (!isCurrent()) return;
      let movieWarning = "";
      if (!Array.isArray(movieStreams)) {
        const fallback = await this.vodStreamsByCategory(movieCategories);
        if (!isCurrent()) return;
        if (fallback) {
          movieStreams = fallback.streams;
          if (fallback.failed) {
            movieWarning = "Some movie categories did not load. Press Refresh to try again.";
          }
        }
      }
      if (!Array.isArray(movieStreams)) {
        movieStreams = [];
        movieWarning = "The provider did not send the movie list. Press Refresh to try again.";
      }
      const movieNames = new Map((Array.isArray(movieCategories) ? movieCategories : []).map((category) => [String(category.category_id), category.category_name]));
      this.state.movies = movieStreams.map((movie) => ({
        id: String(movie.stream_id),
        name: movie.name || movie.title || "Movie",
        logo: movie.stream_icon || "",
        group: movieNames.get(String(movie.category_id)) || "Movies",
        groupId: String(movie.category_id || ""),
        ext: movie.container_extension || "mp4",
        kind: "movie",
        year: movie.year || "",
        tmdbId: movie.tmdb_id || movie.tmdb || "",
        rating: movie.rating || ""
      }));
      this.addCatalogWarning(movieWarning);
    } catch (error) {
      if (!isCurrent()) return;
      this.addCatalogWarning(error?.message || "The movie library could not load.");
    } finally {
      if (isCurrent()) {
        this.state.moviesLoading = false;
        this.state.moviesLoaded = true;
        this.renderContent();
      }
    }
  },

  async loadSeries() {
    if (
      !this.state ||
      this.state.seriesLoaded ||
      this.state.seriesCatalogLoading ||
      this.state.loading ||
      !this.state.sourceId
    ) {
      return;
    }
    if (this.sourceType() !== "xtream") {
      this.state.seriesLoaded = true;
      this.renderContent();
      return;
    }
    const sourceId = this.state.sourceId;
    const loadToken = this.loadToken;
    const isCurrent = () => loadToken === this.loadToken && this.state?.sourceId === sourceId;
    this.state.seriesCatalogLoading = true;
    this.renderContent();
    try {
      const [seriesCategories, seriesList] = await Promise.all([
        this.catalog("series", "get_series_categories").catch(() => []),
        this.catalog("series", "get_series").catch(() => null)
      ]);
      if (!isCurrent()) return;
      if (!Array.isArray(seriesList)) {
        this.addCatalogWarning("The provider did not send the TV show list. Press Refresh to try again.");
      }
      const seriesNames = new Map((Array.isArray(seriesCategories) ? seriesCategories : []).map((category) => [String(category.category_id), category.category_name]));
      this.state.seriesCategoryOrder = (Array.isArray(seriesCategories) ? seriesCategories : [])
        .map((category) => String(category.category_id || ""))
        .filter(Boolean);
      this.state.series = (Array.isArray(seriesList) ? seriesList : []).map((series) => ({
        id: String(series.series_id),
        tmdbId: series.tmdb_id || series.tmdb || "",
        name: series.name || "TV Show",
        logo: series.cover || "",
        group: seriesNames.get(String(series.category_id)) || "TV Shows",
        groupId: String(series.category_id || ""),
        kind: "series"
      }));
    } catch (error) {
      if (!isCurrent()) return;
      this.addCatalogWarning(error?.message || "The TV show library could not load.");
    } finally {
      if (isCurrent()) {
        this.state.seriesCatalogLoading = false;
        this.state.seriesLoaded = true;
        this.renderContent();
      }
    }
  },

  visibleBaseChannels() {
    if(this.state.savedGroup)return this.state.channels;
    return this.state.channels.filter((channel) => {
      if (this.isHiddenGroup(channel)) return false;
      return !visibilityForState(this.state).channelHidden(this.state.sourceId,channel);
    });
  },

  orderedGroups(channels, order = []) {
    const groups = new Map();
    channels.forEach((channel) => {
      const id = String(channel.groupId || channel.group || "");
      if (!id) return;
      const entry = groups.get(id) || {
        id,
        name: channel.group || "Uncategorized",
        count: 0
      };
      entry.count += 1;
      groups.set(id, entry);
    });
    const rank = new Map(order.map((id, index) => [String(id), index]));
    return [...groups.values()].sort((left, right) => {
      const leftRank = rank.has(left.id) ? rank.get(left.id) : Number.MAX_SAFE_INTEGER;
      const rightRank = rank.has(right.id) ? rank.get(right.id) : Number.MAX_SAFE_INTEGER;
      return leftRank - rightRank;
    });
  },

  allCategories() {
    if (this.channelPages) return this.state.liveCategories.map(category => ({...category, count:this.channelPages.counts.get(category.id)}));
    return this.orderedGroups(this.state.channels, this.state.liveCategoryOrder);
  },

  categories() {
    if (this.channelPages) return this.allCategories().filter(category => !this.isHiddenGroup({groupId:category.id,group:category.name}));
    return this.orderedGroups(this.visibleBaseChannels(), this.state.liveCategoryOrder).filter(
      (category) =>
        !this.isHiddenGroup({groupId:category.id,group:category.name})
    );
  },

  visibleChannels() {
    if(this.state.savedGroup)return this.state.channels;
    return this.visibleBaseChannels().filter(
      (channel) => this.state.category === "all" || channel.groupId === this.state.category
    );
  },

  isHiddenGroup(item) {
    return visibilityForState(this.state).groupHidden(this.state.sourceId,item);
  },

  visibleMovies() {
    return this.state.movies.filter((movie) => !this.isHiddenGroup(movie));
  },

  visibleSeries() {
    return this.state.series.filter((item) => !this.isHiddenGroup(item));
  },

  movieGroups(movies = this.visibleMovies()) {
    const groups = new Map();
    movies.forEach((movie) => {
      const id = String(movie.groupId || movie.group || "Movies");
      const entry = groups.get(id) || { id, name: movie.group || "Movies", movies: [] };
      entry.movies.push(movie);
      groups.set(id, entry);
    });
    const rank = new Map((this.state.movieCategoryOrder || []).map((id, index) => [String(id), index]));
    return [...groups.values()].sort((left, right) => {
      const leftRank = rank.has(left.id) ? rank.get(left.id) : Number.MAX_SAFE_INTEGER;
      const rightRank = rank.has(right.id) ? rank.get(right.id) : Number.MAX_SAFE_INTEGER;
      return leftRank - rightRank;
    });
  },

  seriesGroups(items = this.visibleSeries()) {
    const groups = new Map();
    items.forEach((item) => {
      const id = String(item.groupId || item.group || "TV Shows");
      const entry = groups.get(id) || { id, name: item.group || "TV Shows", items: [] };
      entry.items.push(item);
      groups.set(id, entry);
    });
    const rank = new Map((this.state.seriesCategoryOrder || []).map((id, index) => [String(id), index]));
    return [...groups.values()].sort((left, right) => {
      const leftRank = rank.has(left.id) ? rank.get(left.id) : Number.MAX_SAFE_INTEGER;
      const rightRank = rank.has(right.id) ? rank.get(right.id) : Number.MAX_SAFE_INTEGER;
      return leftRank - rightRank;
    });
  },

  sourceType() {
    return this.state.sources.find((source) => source.id === this.state.sourceId)?.type || "m3u";
  },

  guidePageChannels() {
    if (this.channelPages) return this.visibleChannels();
    const start = Math.max(0, Number(this.state.guideStart) || 0);
    return this.visibleChannels().slice(start,start + GUIDE_PAGE_SIZE);
  },

  async loadGuide() {
    if(this.state.savedGroup)return this.loadSavedGuide();
    if (this.state.guideLoading || (this.state.guideLoaded && this.state.guideMode !== "paged")) return;
    const state = this.state;
    const generation = this.loadToken;
    const revision = this.guideRevision;
    const current = () => this.state === state && this.loadToken === generation && this.guideRevision === revision;
    const sourceId = state.sourceId;
    this.state.guideLoading = true;
    this.state.epgError = "";
    if (this.state.tab === "guide") this.renderContent();
    try {
      if (this.sourceType() === "xtream" && this.state.guideMode !== "xml") {
        const channels = this.guidePageChannels();
        const pageKey = channels.map(channel => String(channel.id)).join(",");
        this.state.guideChannelCache ||= new Map();
        const result = await channelGuidePage(channels, this.state.guideChannelCache, channel => this.api(
          `/catalog?playlistId=${encodeURIComponent(sourceId)}&kind=live&action=get_simple_data_table&stream_id=${encodeURIComponent(channel.id)}`
        ), current);
        if (!current()) return;
        if (!result.failed && (result.guide.programCount || !channels.length)) {
          this.state.guide = result.guide;
          this.state.guideMode = "paged";
          this.state.guidePageKey = pageKey;
          return;
        }
      }
      if (this.sourceType() === "xtream" || this.state.guideUrl) {
        this.state.guideMode = "xml";
        this.guideController = typeof AbortController === "function" ? new AbortController() : null;
        const signal = this.guideController?.signal;
        const response = this.state.guideUrl
          ? await fetch(this.state.guideUrl, { credentials: "omit", referrerPolicy: "no-referrer", signal })
          : await this.api(`/catalog?playlistId=${encodeURIComponent(sourceId)}&kind=epg`, { raw: true, signal });
        if (!response.ok) throw new Error("Guide unavailable");
        const guide = await readXmltvGuide(response, current, Date.now(), state.channels);
        if (!current()) return;
        this.state.guide = guide;
        if (!this.state.guide.programCount) {
          this.state.epgError = "This provider sent no programme data. The guide shows channels only.";
        }
      } else {
        this.state.epgError = "This playlist does not specify a programme guide.";
      }
    } catch {
      if (!current()) return;
      this.state.guide = new Map();
      this.state.epgError = "The EPG could not be loaded. Channels still play from the guide.";
    } finally {
      if (current()) {
        this.state.guideLoaded = true;
        this.state.guideLoading = false;
        if (this.state.tab === "guide") this.renderContent();
      }
    }
  },

  programsFor(channel) {
    if(this.state.savedGroup)return channel.savedProgrammes||[];
    const guide = this.state.guide || new Map();
    const keys = [channel.epgId, channel.id, `name:${guideKey(channel.name)}`].filter(Boolean);
    for (const key of keys) {
      const programs = guide.get(key);
      if (Array.isArray(programs) && programs.length) return programs;
    }
    const alias = guide.aliases?.get(guideKey(channel.name));
    return alias ? guide.get(alias) || [] : [];
  },

  programFor(channel, time) {
    return this.programsFor(channel).find(
      (program) => program.start <= time && program.stop > time
    ) || null;
  },

  clampGuideOffset(value) {
    const requested = Number(value) || 0;
    const retainedEnd = Number(this.state?.guide?.retainedEnd || 0);
    const maxForward = retainedEnd
      ? Math.max(
          0,
          Math.min(GUIDE_MAX_OFFSET_MS, retainedEnd - Date.now() - GUIDE_WINDOW_MS)
        )
      : GUIDE_MAX_OFFSET_MS;
    return Math.max(-GUIDE_MAX_OFFSET_MS, Math.min(maxForward, requested));
  },

  renderGuide() {
    const allChannels = this.visibleBaseChannels();
    const categories = this.categories();
    const paged = Boolean(this.channelPages);
    const selectedCategory = this.state.savedGroup ? {name:this.state.savedGroup==='favorites'?'Favorites':'Recently watched'} : categories.find((category) => category.id === (paged ? this.state.guideCategoryId : this.state.category));
    const total = paged ? this.state.channelPage?.total || 0 : this.visibleChannels().length;
    const lastPage = Math.max(0, Math.floor((total - 1) / GUIDE_PAGE_SIZE) * GUIDE_PAGE_SIZE);
    const startIndex = paged ? this.state.channelPage?.start || 0 : Math.min(lastPage, Math.max(0, Number(this.state.guideStart) || 0));
    this.state.guideStart = startIndex;
    const channels = paged ? this.visibleChannels() : this.visibleChannels().slice(startIndex, startIndex + GUIDE_PAGE_SIZE);
    const rail = `
      <aside class="live-guide-categories" aria-label="Guide categories">
        <button type="button" class="live-guide-category live-guide-search-button" data-live-action="search-guide"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="m15 15 6 6" stroke="currentColor" stroke-width="2.5"/></svg><span>Search</span></button>
        <button type="button" class="live-guide-category${this.state.savedGroup==='favorites'?' is-active':''}" data-live-action="saved-group" data-group="favorites"><span>Favorites</span></button>
        <button type="button" class="live-guide-category${this.state.savedGroup==='recent'?' is-active':''}" data-live-action="saved-group" data-group="recent"><span>Recently watched</span></button>
        <button type="button" class="live-guide-category${!this.state.savedGroup && this.state.guideAllSources && this.state.category === "all" ? " is-active" : ""}" data-live-action="category" data-category="all">
          <span>All channels</span><small>${paged ? "Browse" : allChannels.length}</small>
        </button>
        ${this.renderGuideSources(categories,escapeHtml)}
      </aside>`;
    if (paged && this.state.channelPageLoading) {
      return `<div class="live-guide-layout">${rail}<div class="live-guide-pane"><div class="live-tv-loading" role="status"><span class="live-tv-spinner"></span><p>Loading channel category…</p></div></div></div>`;
    }
    if (this.state.channelPageError) {
      return `<div class="live-guide-layout">${rail}<div class="live-guide-pane"><div class="live-tv-empty"><h2>Channel category unavailable</h2><p role="status">${escapeHtml(this.state.channelPageError)}</p><button class="live-tv-button" data-live-action="retry-guide-category">Try again</button></div></div></div>`;
    }
    if (!channels.length) {
      const navigation = paged ? `${this.channelPageBoundary(-1) ? '<button class="live-tv-button" data-live-action="previous-guide">Previous channels</button>' : ""}${this.channelPageBoundary(1) ? '<button class="live-tv-button" data-live-action="more-guide">Next category</button>' : ""}` : "";
      return `<div class="live-guide-layout">${rail}<div class="live-guide-pane">${this.emptyView("No channels in this category", "Choose another category or show the category again in Manage sources.")}${navigation}</div></div>`;
    }
    const now = Date.now();
    const offset = this.clampGuideOffset(Number(this.state.guideOffset) || 0);
    this.state.guideOffset = offset;
    const start = Math.floor((now + offset) / GUIDE_SLOT_MS) * GUIDE_SLOT_MS;
    const end = start + GUIDE_WINDOW_MS;
    const rangeLabel = `${new Date(start).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} · ${this.guideTime(new Date(start))} – ${this.guideTime(new Date(end))}`;
    const ticks = [];
    for (let time = start; time < end; time += GUIDE_SLOT_MS) ticks.push(time);
    const rows = channels.map((channel, index) => {
      const allPrograms = this.programsFor(channel);
      const programs = allPrograms.filter(
        (program) => program.stop.getTime() > start && program.start.getTime() < end
      );
      const blocks = programs.map((program) => {
        const left = Math.max(0, ((program.start.getTime() - start) / GUIDE_WINDOW_MS) * 100);
        const right = Math.min(100, ((program.stop.getTime() - start) / GUIDE_WINDOW_MS) * 100);
        const past = program.stop.getTime() <= now;
        return `<button type="button" class="live-guide-program${past ? " is-past" : ""}" data-live-action="programme" data-start="${program.start.getTime()}" data-id="${escapeHtml(channel.id)}" style="left:${left.toFixed(3)}%;width:${Math.max(0.8, right - left).toFixed(3)}%" title="${escapeHtml([program.title, program.description].filter(Boolean).join(" — "))}">
          <strong>${escapeHtml(program.title+(this.displayValue('show_episode_numbers')&&program.episode?' · '+program.episode:''))}</strong>
          <span>${this.guideTime(program.start)} – ${this.guideTime(program.stop)}</span>
        </button>`;
      }).join("");
      const focusTime = now >= start && now < end ? now : start;
      const current = this.programFor(channel, new Date(focusTime));
      const next = allPrograms.find((program) => program.start.getTime() > now);
      const channelLabel = current?.title || next?.title || (this.state.guideLoaded ? "No EPG data" : channel.group);
      const nowLine = now >= start && now <= end
        ? `<span class="live-guide-now" style="left:${(((now - start) / GUIDE_WINDOW_MS) * 100).toFixed(3)}%"></span>`
        : "";
      return `
        <div class="live-guide-row">
          <button type="button" class="live-guide-channel" data-live-action="play-channel" data-id="${escapeHtml(channel.id)}">
            <span class="live-guide-number">${startIndex+index+1}</span><span class="live-guide-logo">${channel.logo ? `<img src="${escapeHtml(channel.logo)}" alt="" loading="lazy" decoding="async" />` : escapeHtml(channel.name.slice(0, 1))}</span>
            <span>
              <strong>${escapeHtml(channel.name)}</strong>
              <small>${escapeHtml(channelLabel)}</small>
            </span>
          </button>
          <div class="live-guide-track">
            ${nowLine}
            ${blocks || `<button type="button" class="live-guide-program is-empty" data-live-action="play-channel" data-id="${escapeHtml(channel.id)}" style="left:0;width:100%"><strong>${this.state.guideLoaded ? "No programme data" : "Loading guide…"}</strong><span>${escapeHtml(channel.group)}</span></button>`}
          </div>
        </div>`;
    }).join("");
    const remaining = total - startIndex - channels.length;
    const nextSource=Boolean(this.state.guideAllSources&&categories.at(-1)?.id===this.state.guideCategoryId&&this.nextGuideSource(1));
    const more = (paged ? this.channelPageBoundary(1) : remaining > 0)
      ? `<button type="button" class="live-tv-button" data-live-action="more-guide">${paged && remaining <= 0 ? nextSource?"Next playlist":"Next category" : "Next channels"}</button>`
      : "";
    const epgNote = this.state.epgError
      ? `<p class="live-guide-note" role="status">${escapeHtml(this.state.epgError)}</p>`
      : "";
    return `
      <div class="live-guide-layout">
        ${rail}
        <div class="live-guide-pane">
          <div class="live-guide-toolbar">
            <div><strong>${startIndex + 1}–${startIndex + channels.length} of ${total}</strong> channels · ${escapeHtml(selectedCategory?.name || "All channels")}${this.state.guideLoading ? " · loading EPG…" : ""}</div>
            <div class="live-guide-actions">
              <div class="live-guide-range">
                <button type="button" data-live-action="guide-prev" aria-label="Earlier programmes">‹</button>
                <span>${escapeHtml(rangeLabel)}</span>
                <button type="button" data-live-action="guide-next" aria-label="Later programmes">›</button>
                <button type="button" class="live-guide-now-button${offset ? "" : " is-active"}" data-live-action="guide-now">Now</button>
              </div>
              ${(paged ? this.channelPageBoundary(-1) : startIndex > 0) ? '<button type="button" class="live-tv-button" data-live-action="previous-guide">Previous channels</button>' : ""}
              ${more}<span class="live-tv-live-dot">LIVE</span>
            </div>
          </div>
          ${epgNote}
          <div class="live-guide">
            <div class="live-guide-head">
              <div class="live-guide-channel-head">${offset ? escapeHtml(new Date(start).toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"})) : "Today"}</div>
              <div class="live-guide-times">${ticks.map((tick) => `<span style="left:${(((tick - start) / GUIDE_WINDOW_MS) * 100).toFixed(3)}%">${this.guideTime(new Date(tick))}</span>`).join("")}</div>
            </div>
            <div class="live-guide-body">${rows}</div>
          </div>
        </div>
      </div>`;
  },

  renderVodMore(shown, total, action, noun) {
    if (shown >= total) return "";
    const next = Math.min(VOD_PAGE_SIZE, total - shown);
    return `<div class="live-vod-more"><span>Showing ${shown} of ${total} ${noun}</span><button type="button" class="live-tv-button" data-live-action="${action}">Show ${next} more</button></div>`;
  },

  renderMovies() {
    if (!this.state.moviesLoaded || this.state.moviesLoading) {
      return `<div class="live-tv-loading"><span class="live-tv-spinner"></span><p>Loading movies…</p></div>`;
    }
    const allMovies = this.visibleMovies();
    if (!allMovies.length) {
      if (this.state.movies.length || this.state.moviePage?.hiddenTotal) {
        return this.emptyView("All movie categories are hidden", "Show the category again in Manage sources, or choose another source.");
      }
      return this.emptyView("No movies from this source", "Xtream providers with VOD, and M3U playlists that include movie links, appear in this tab.");
    }
    const limit = Math.max(VOD_PAGE_SIZE, Number(this.state.movieLimit) || VOD_PAGE_SIZE);
    const movies = this.state.moviePage ? allMovies : spreadVodPage(
      allMovies,
      limit,
      (movie) => movie.groupId || movie.group || "Movies"
    );
    const groups = this.movieGroups(movies).map((group) => `
      <section class="live-vod-group">
        <header class="live-vod-group-head">
          <h3>${escapeHtml(group.name)}</h3>
          <span>${group.movies.length} movie${group.movies.length === 1 ? "" : "s"}</span>
        </header>
        <div class="live-poster-grid">${group.movies.map((movie) => `
          <button type="button" class="live-poster-card" data-live-action="play-movie" data-id="${escapeHtml(movie.id)}">
            <span class="live-poster-art">${movie.logo ? `<img src="${escapeHtml(movie.logo)}" alt="" loading="lazy" decoding="async" />` : `<span>${escapeHtml(movie.name.slice(0, 1))}</span>`}</span>
            <strong>${escapeHtml(movie.name)}</strong>
            <small>${escapeHtml([movie.year, movie.group].filter(Boolean).join(" · "))}</small>
          </button>`).join("")}
        </div>
      </section>`).join("");
    if (this.state.moviePage) {
      const {start,total} = this.state.moviePage;
      const previous = start > 0 ? '<button type="button" class="live-tv-button" data-live-action="previous-movies">Previous movies</button>' : "";
      const next = start+movies.length < total ? '<button type="button" class="live-tv-button" data-live-action="more-movies">Next movies</button>' : "";
      return `${groups}<div class="live-vod-more"><span>Movies ${start+1}–${start+movies.length} of ${total}</span>${previous}${next}</div>`;
    }
    return `${groups}${this.renderVodMore(movies.length, allMovies.length, "more-movies", "movies")}`;
  },

  renderSeries() {
    if (this.state.seriesDetail) return this.renderSeriesDetail();
    if (!this.state.seriesLoaded) {
      return `<div class="live-tv-loading"><span class="live-tv-spinner"></span><p>Loading TV shows…</p></div>`;
    }
    const allSeries = this.visibleSeries();
    if (!allSeries.length) {
      if (this.state.series.length) {
        return this.emptyView("All TV show categories are hidden", "Show the category again in Manage sources, or choose another source.");
      }
      return this.emptyView("No TV shows from this source", "A provider's series appear here with their seasons and episodes ready to play.");
    }
    const limit = Math.max(VOD_PAGE_SIZE, Number(this.state.seriesLimit) || VOD_PAGE_SIZE);
    const series = spreadVodPage(
      allSeries,
      limit,
      (item) => item.groupId || item.group || "TV Shows"
    );
    const groups = this.seriesGroups(series).map((group) => `
      <section class="live-vod-group">
        <header class="live-vod-group-head">
          <h3>${escapeHtml(group.name)}</h3>
          <span>${group.items.length} show${group.items.length === 1 ? "" : "s"}</span>
        </header>
        <div class="live-poster-grid">${group.items.map((item) => `
          <button type="button" class="live-poster-card" data-live-action="open-series" data-id="${escapeHtml(item.id)}">
            <span class="live-poster-art is-landscape">${item.logo ? `<img src="${escapeHtml(item.logo)}" alt="" loading="lazy" decoding="async" />` : `<span>${escapeHtml(item.name.slice(0, 1))}</span>`}</span>
            <strong>${escapeHtml(item.name)}</strong>
            <small>${escapeHtml(item.group)}</small>
          </button>`).join("")}
        </div>
      </section>`).join("");
    return `${groups}${this.renderVodMore(series.length, allSeries.length, "more-series", "shows")}`;
  },

  renderSeriesDetail() {
    const detail = this.state.seriesDetail;
    if (this.state.seriesLoading) return `<div class="live-tv-loading"><span class="live-tv-spinner"></span><p>Loading episodes…</p></div>`;
    if (!detail) return this.emptyView("Series unavailable", "This show could not be read from the provider.");
    const groups = new Map();
    (detail.episodes || []).forEach((episode) => {
      const season = Number(episode.season || 1);
      if (!groups.has(season)) groups.set(season, []);
      groups.get(season).push(episode);
    });
    const seasons = [...groups.entries()].sort((left, right) => left[0] - right[0]);
    return `
      <div class="live-series-detail">
        <button type="button" class="live-tv-button" data-live-action="close-series">← All shows</button>
        <div class="live-series-head">
          <span class="live-poster-art is-landscape">${detail.cover ? `<img src="${escapeHtml(detail.cover)}" alt="" decoding="async" />` : ""}</span>
          <div>
            <h2>${escapeHtml(detail.name)}</h2>
            <p>${escapeHtml(detail.plot || "Episodes from your provider.")}</p>
            <small>${escapeHtml([detail.genre, detail.releaseDate, detail.rating].filter(Boolean).join(" · "))}</small>
          </div>
        </div>
        ${seasons.length ? seasons.map(([season, episodes]) => `
          <section class="live-season">
            <h3>Season ${season}</h3>
            <div class="live-episode-list">${episodes.map((episode) => `
              <button type="button" class="live-episode" data-live-action="play-episode" data-id="${escapeHtml(episode.id)}" data-ext="${escapeHtml(episode.ext)}" data-title="${escapeHtml(episode.title)}">
                <span class="live-episode-number">${escapeHtml(episode.episode)}</span>
                <span><strong>${escapeHtml(episode.title)}</strong><small>${escapeHtml(episode.plot || `Season ${episode.season}`)}</small></span>
                <span class="material-icons" aria-hidden="true">play_circle</span>
              </button>`).join("")}</div>
          </section>`).join("") : `<p class="live-tv-muted">This provider lists no episodes for the show.</p>`}
      </div>`;
  },

  emptyView(title, copy) {
    return `<div class="live-tv-empty"><span class="material-icons" aria-hidden="true">tv_off</span><h2>${escapeHtml(title)}</h2><p>${escapeHtml(copy)}</p></div>`;
  },

  renderManager() {
    const manager = this.container?.querySelector("#live-tv-manager");
    if (!manager) return;
    const focused=manager.contains(document.activeElement)?{action:document.activeElement.dataset.liveAction,category:document.activeElement.dataset.liveCategory}:null;
    manager.hidden = false;
    // The manager must list hidden categories too, or they can never be shown again.
    const categories = this.allCategories();
    const locked=createGuideVisibility({locked_groups:[...(this.state.lockedGroups||[])]});
    manager.innerHTML = `
      <div class="live-tv-manager-backdrop" data-live-action="close-manager"></div>
      <section class="live-tv-manager-panel" role="dialog" aria-modal="true" aria-label="Manage Live TV sources">
        <header>
          <div><p class="live-tv-eyebrow">${this.state.guest ? "Guest · Saved on this device" : "Account Live TV"}</p><h2>Sources and categories</h2></div>
          <button type="button" class="live-tv-icon-button" data-live-action="close-manager" aria-label="Close">×</button>
        </header>
        <div class="live-tv-manager-body">
          <section>
            <h3>Your sources</h3>
            ${this.state.sources.length ? `<div class="live-source-list">${this.state.sources.map((source) => `
              <div class="live-source-row">
                <span class="live-source-type">${source.type === "xtream" ? "XC" : "M3U"}</span>
                <span><strong>${escapeHtml(source.name)}</strong><small>${escapeHtml(source.source || "")}</small></span>
                <button type="button" class="live-tv-button live-tv-button-danger" data-live-action="delete-source" data-id="${escapeHtml(source.id)}">Remove</button>
              </div>`).join("")}</div>` : `<p class="live-tv-muted">Add your first playlist below.</p>`}
          </section>
          <section class="live-add-source">
            <h3>Add a source</h3>
            <div class="live-source-kind">
              <button type="button" class="live-tv-button is-active" data-live-action="source-kind" data-kind="m3u">M3U playlist</button>
              <button type="button" class="live-tv-button" data-live-action="source-kind" data-kind="xtream" ${this.state.guest ? "hidden disabled" : ""}>Xtream login</button>
            </div>
            <form id="live-add-source-form" data-kind="m3u">
              <label>Name<input id="live-source-name" name="name" required maxlength="120" placeholder="My provider" /></label>
              <div id="live-m3u-fields">
                <label>M3U URL<input id="live-source-url" name="url" type="url" placeholder="https://provider.example/playlist.m3u" /></label>
              </div>
              <div id="live-xtream-fields" hidden>
                <label>Server URL<input id="live-source-server" name="server" type="url" placeholder="https://provider.example:8080" /></label>
                <div class="live-form-row">
                  <label>Username<input id="live-source-username" name="username" autocomplete="off" /></label>
                  <label>Password<input id="live-source-password" name="password" type="password" data-password-reveal autocomplete="new-password" /></label>
                </div>
              </div>
              <p id="live-source-error" class="live-tv-form-error" role="alert"></p>
              <button type="submit" class="live-tv-button live-tv-button-primary">Save source</button>
            </form>
          </section>
          <section>
            <h3>Category visibility</h3>
            <p class="live-tv-muted">${this.state.guest ? "Uncheck a category to hide it on this device." : "Uncheck a category to hide it for this profile and its matched profiles. Locked categories cannot be shown here."}</p>
            ${categories.length ? `<div class="live-category-checks">${categories.map((category) => `
              <label><input type="checkbox" data-live-category="${escapeHtml(category.id)}" data-live-category-name="${escapeHtml(category.name)}" ${(this.state.categoryDraft?.get(category.id)??this.isHiddenGroup({groupId:category.id,group:category.name})) ? "" : "checked"} ${locked.groupHidden(this.state.sourceId,{groupId:category.id,group:category.name})||this.state.categorySaving?"disabled":""} /> <span>${escapeHtml(category.name)}${locked.groupHidden(this.state.sourceId,{groupId:category.id,group:category.name})?" · Locked":""}</span></label>`).join("")}</div>` : `<p class="live-tv-muted">Categories appear after a source loads.</p>`}
            <button type="button" class="live-tv-button live-tv-button-primary" data-live-action="save-categories" ${categories.length ? "" : "disabled"} aria-disabled="${Boolean(this.state.categorySaving)}">${this.state.categorySaving?"Saving…":"Save categories"}</button>
            <p role="status">${escapeHtml(this.state.categorySaving?"Saving category choices…":this.state.status)}</p>
          </section>
        </div>
      </section>`;
    initPasswordReveals(manager);
    const restore=focused&&[...manager.querySelectorAll('button,input')].find(node=>!node.disabled&&(focused.action?node.dataset.liveAction===focused.action:focused.category&&node.dataset.liveCategory===focused.category));
    (restore||manager.querySelector('[data-live-action="close-manager"]'))?.focus();
  },

  async onRefresh() {
    await this.refreshSources();
  },

  async onClick(event) {
    const button = event.target.closest("[data-live-action]");
    if (!button) return;
    const action = button.dataset.liveAction;
    if(action.startsWith('display-')){await this.displayAction(action,button);return;}
    if(action==='search-guide'){this.stopGuidePreview();this.state.guideSearch={query:'',channels:[],page:0,loading:false,status:''};this.renderContent();return;}
    if(action==='search-close'){this.closeGuideSearch();this.renderContent();this.container.querySelector('[data-live-action="search-guide"]')?.focus();return;}
    if(action==='search-next'||action==='search-previous'){if(this.state.guideSearch){this.state.guideSearch.page+=action==='search-next'?1:-1;this.renderGuideSearch();this.container.querySelector('[data-live-action="search-channel"]')?.focus();}return;}
    if(action==='search-channel'){await this.revealGuideSearchChannel(Number(button.dataset.index));return;}
    if(action==='guide-options'||action==='guide-options-close'){
      this.state.guideOptionsOpen=action==='guide-options';this.renderContent();
      this.container.querySelector(this.state.guideOptionsOpen?'[data-live-action="guide-options-close"]':'[data-live-action="guide-options"]')?.focus();return;
    }
    if (action === "preview-fullscreen") {this.guidePreview?.fullscreen();return;}
    if (action === "stop-preview") {
      this.stopGuidePreview();
      const channels=[...this.container.querySelectorAll('.live-guide-channel')];
      (channels.find(node=>node.dataset.id===this.state.guideFocusedId)||channels[0])?.focus();return;
    }
    if (action === "sign-in") {
      Router.navigate("authSignIn");
      return;
    }
    if (action === "refresh") {
      this.state.guideOptionsOpen=false;
      await this.onRefresh();
      this.container?.querySelector('.live-guide-channel, [data-live-action="guide-options"]')?.focus();
      return;
    }
    if (action === "manage") {
      this.state.categoryDraft=null;this.state.status="";
      this.state.guideOptionsOpen=false;
      this.state.managerOpen = true;
      this.renderContent();
      return;
    }
    if (action === "close-manager") {
      this.state.managerOpen = false;
      this.renderContent();
      this.container.querySelector(this.state.tab==='guide'?'[data-live-action="guide-options"]':'[data-live-action="manage"]')?.focus();
      return;
    }
    if (action === "tab") {
      if(button.dataset.tab!=='guide'&&this.state.savedGroup)this.cancelSavedGuide();
      if (button.dataset.tab !== "guide") this.stopGuidePreview();
      this.state.tab = button.dataset.tab || "guide";
      this.state.guideOptionsOpen=false;
      this.state.seriesDetail = null;
      if (this.state.tab === "guide") this.state.guideStart = 0;
      this.renderContent();
      if(this.state.tab==='guide')this.container.querySelector('[data-live-action="search-guide"], .live-guide-channel')?.focus();
      if(this.state.tab==='guide'&&this.state.savedGroup&&!this.state.channelPage)void this.loadSavedChannels(this.state.savedGroup);
      return;
    }
    if(action==='guide-source'){
      if(button.dataset.source===this.state.sourceId){this.state.sourceGroupCollapsed=!this.state.sourceGroupCollapsed;this.renderContent();}
      else await this.selectGuideSource(button.dataset.source);
      [...(this.container?.querySelectorAll('[data-live-action="guide-source"]')||[])].find(node=>node.dataset.source===button.dataset.source)?.focus();return;
    }
    if(action==='saved-group'){await this.loadSavedChannels(button.dataset.group);this.container?.querySelector(`[data-live-action="saved-group"][data-group="${button.dataset.group}"]`)?.focus();return;}
    if (action === "category") {
      this.cancelSavedGuide(true);
      const category = button.dataset.category || "all";
      this.state.guideAllSources=category==='all';this.state.sourceGroupCollapsed=false;
      if(category==='all'){
        const first=this.visibleGuideSources()[0];
        if(first&&first.id!==this.state.sourceId){await this.selectGuideSource(first.id,{all:true});this.container?.querySelector('[data-category="all"]')?.focus();return;}
      }
      if (this.channelPages) {
        if (category === "all") this.state.guideCategoryId = "";
        await this.loadChannelPage(category, 0);
        [...(this.container?.querySelectorAll('[data-live-action="category"]') || [])].find(node => node.dataset.category === category)?.focus();
        return;
      }
      if (category !== this.state.category) this.state.guideStart = 0;
      this.state.category = category;
      this.renderContent();
      return;
    }
    if (action === "more-guide" || action === "previous-guide") {
      if (this.channelPages) {
        await this.moveChannelPage(action === "more-guide" ? 1 : -1);
        this.container?.querySelector('[data-live-action="more-guide"], [data-live-action="previous-guide"]')?.focus();
        return;
      }
      this.state.guideStart = Math.max(0, (Number(this.state.guideStart) || 0) + (action === "more-guide" ? GUIDE_PAGE_SIZE : -GUIDE_PAGE_SIZE));
      this.renderContent();
      this.container.querySelector('[data-live-action="more-guide"], [data-live-action="previous-guide"]')?.focus();
      return;
    }
    if (action === "retry-guide-category") {
      if(!this.channelPages){await this.loadSource();return;}
      if(this.state.savedGroup){await this.loadSavedChannels(this.state.savedGroup,this.state.guideStart,{force:true});return;}
      await this.loadChannelPage(this.state.category, this.state.guideStart, {force:true});
      this.container?.querySelector('.live-guide-channel, [data-live-action="retry-guide-category"]')?.focus();
      return;
    }
    if (action === "previous-movies" || (action === "more-movies" && this.state.moviePage)) {
      if (this.state.moviesLoading) return;
      await this.loadM3uMovies((this.state.moviePage?.start || 0) + (action === "previous-movies" ? -VOD_PAGE_SIZE : VOD_PAGE_SIZE),true);
      return;
    }
    if (action === "more-movies") {
      this.state.movieLimit = (Number(this.state.movieLimit) || VOD_PAGE_SIZE) + VOD_PAGE_SIZE;
      this.renderContent();
      return;
    }
    if (action === "more-series") {
      this.state.seriesLimit = (Number(this.state.seriesLimit) || VOD_PAGE_SIZE) + VOD_PAGE_SIZE;
      this.renderContent();
      return;
    }
    if (action === "guide-prev" || action === "guide-next") {
      const step = action === "guide-prev" ? -2 * 60 * 60 * 1000 : 2 * 60 * 60 * 1000;
      const nextOffset = (Number(this.state.guideOffset) || 0) + step;
      this.state.guideOffset = this.clampGuideOffset(nextOffset);
      this.renderContent();
      return;
    }
    if (action === "guide-now") {
      this.state.guideOffset = 0;
      this.renderContent();
      return;
    }
    if (action === "source-kind") {
      const kind = button.dataset.kind === "xtream" ? "xtream" : "m3u";
      const form = this.container.querySelector("#live-add-source-form");
      if (!form) return;
      form.dataset.kind = kind;
      this.container.querySelectorAll("[data-live-action='source-kind']").forEach((item) => {
        item.classList.toggle("is-active", item.dataset.kind === kind);
      });
      const m3u = this.container.querySelector("#live-m3u-fields");
      const xtream = this.container.querySelector("#live-xtream-fields");
      if (m3u) m3u.hidden = kind !== "m3u";
      if (xtream) xtream.hidden = kind === "m3u";
      return;
    }
    if (action === "save-categories") {
      await this.saveCategories();
      return;
    }
    if (action === "delete-source") {
      await this.deleteSource(button.dataset.id || "");
      return;
    }
    if (action === "programme") {
      const channel = this.findChannel(button.dataset.id);
      const programme = channel && this.programsFor(channel).find(item => item.start.getTime() === Number(button.dataset.start));
      if (programme) {
        this.state.selectedProgramme = { channel, programme };
        this.renderContent();
        void this.updateGuideFavorite();
        void this.updateGuideCalendar();
      }
      return;
    }
    if (action === "close-programme") return this.consumeBackRequest();
    if (action === "favorite-programme") return this.updateGuideFavorite(true);
    if (action === "watch-programme") return this.playChannel(this.state.selectedProgramme.channel.id);
    if (action === "save-programme") return this.updateGuideCalendar(true);
    if (action === "play-channel") {
      await this.playChannel(button.dataset.id || "");
      return;
    }
    if (action === "play-movie") {
      await this.playMovie(button.dataset.id || "");
      return;
    }
    if (action === "open-series") {
      await this.openSeries(button.dataset.id || "");
      return;
    }
    if (action === "close-series") {
      this.state.seriesDetail = null;
      this.renderContent();
      return;
    }
    if (action === "play-episode") {
      await this.playEpisode(button.dataset.id || "", button.dataset.ext || "mp4", button.dataset.title || "Episode");
    }
  },

  async onChange(event) {
    if (event.target?.id === "live-source-select") {
      this.state.calendarTarget="";this.state.guideAllSources=false;this.state.sourceGroupCollapsed=false;
      this.state.guideOptionsOpen=false;
      this.state.sourceId = event.target.value || "";
      this.state.guideLoaded = false;
      this.state.guideOffset = 0;
      await this.loadSource();
      this.container?.querySelector('.live-guide-channel, [data-live-action="guide-options"]')?.focus();
    }
  },

  async onSubmit(event) {
    if(event.target?.id==='live-guide-search-form'){event.preventDefault();await this.searchGuideChannels(this.container.querySelector('#live-guide-search-query')?.value);return;}
    if (event.target?.id !== "live-add-source-form") return;
    event.preventDefault();
    const state = this.state;
    if (!state || state.saving || state.loading) return;
    const form = event.target;
    const kind = form.dataset.kind === "xtream" ? "xtream" : "m3u";
    const error = this.container.querySelector("#live-source-error");
    if (error) error.textContent = "";
    const body = {
      name: this.container.querySelector("#live-source-name")?.value.trim() || "",
      type: kind,
      url: this.container.querySelector("#live-source-url")?.value.trim() || "",
      server: this.container.querySelector("#live-source-server")?.value.trim() || "",
      username: this.container.querySelector("#live-source-username")?.value.trim() || "",
      password: this.container.querySelector("#live-source-password")?.value || ""
    };
    state.saving = true;
    const submit = form.querySelector("[type=submit]");
    if (submit) submit.disabled = true;
    try {
      const result = await this.api("/playlists", {
        method: "POST",
        body: JSON.stringify(body)
      });
      if (this.state !== state) return;
      this.state.managerOpen = false;
      if (result.playlist?.id) state.sourceId = result.playlist.id;
      this.state.status = `${result.playlist?.name || body.name} saved ${this.state.guest ? "on this device" : "to your account"}.`;
      await this.refreshSources();
    } catch (submitError) {
      if (error) error.textContent = submitError?.message || "The source could not be saved.";
    } finally {
      state.saving = false;
      if (submit) submit.disabled = false;
    }
  },

  async saveCategories() {return this.saveGuideCategories();},

  async deleteSource(id) {
    if (!id || !globalThis.confirm?.(this.state.guest ? "Remove this playlist from this device?" : "Remove this source from the account? Its channels disappear from every app.")) return;
    try {
      await this.api(`/playlists?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      this.state.status = "Source removed.";
      await this.refreshSources();
    } catch (error) {
      this.state.status = error?.message || "The source could not be removed.";
      this.renderContent();
    }
  },

  findChannel(id) {
    return this.state.channels.find((channel) => channel.id === id) || null;
  },

  async streamTicket(kind, id, ext = "mp4", signal, sourceId=this.state.sourceId) {
    const data = await this.api(
      `/stream-ticket?playlistId=${encodeURIComponent(sourceId)}&kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}&ext=${encodeURIComponent(ext)}`, {signal}
    );
    const ticket = encodeURIComponent(data.ticket);
    // Live HLS goes through the app's provider proxy. The proxy sends the
    // provider request from the server, so browser headers cannot trigger a
    // provider 403 and provider URLs never reach the page.
    return kind === "live"
      ? liveHlsProxyUrl(SUPABASE_URL, data.ticket)
      : `${API_BASE}/stream?ticket=${ticket}`;
  },

  async catalogIdentity(value, type, title, year) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      let tmdb = String(value ?? "").trim().replace(/^tmdb:/i, "");
      if (!/^[1-9][0-9]*$/.test(tmdb)) {
        tmdb = await TmdbService.findExactTitle(title, type, yearFromValue(year || title), sourceTitleKey, controller.signal);
      }
      if (!tmdb) return "";
      const ids = await TmdbService.externalIds(tmdb, type, { signal: controller.signal }).catch(() => null);
      const imdb = ids?.imdbId;
      return /^tt[0-9]+$/.test(imdb || "") ? imdb : `tmdb:${tmdb}`;
    } catch {
      return "";
    } finally {
      clearTimeout(timeout);
    }
  },

  openPlayer(url, title, { isLive = false, ext = "", itemId = "", type = "movie", season, episode, poster, episodeTitle, liveChannelKey, liveAddToRecent=true } = {}) {
    // A raw MPEG-TS link is not an HLS playlist. Let the player use a native
    // TS-capable engine instead of handing the bytes to hls.js.
    const isRawTs = isLive && /\.ts(\?|$)/i.test(url);
    const isHls = isLive ? !isRawTs : /\.m3u8(\?|$)/i.test(url);
    const mimeType = isRawTs
      ? "video/mp2t"
      : isHls
        ? "application/vnd.apple.mpegurl"
        : mediaMimeType(ext, url);
    // The stream endpoint URL has no file extension. Give the player the real
    // container name so it can pick remux/fallback instead of guessing from an
    // opaque ticket URL.
    const filename = !isLive && ext ? `${title}.${ext}` : "";
    const providerName = isLive ? "Rooster TV Live TV"
      : this.state.sources.find((source) => source.id === this.state.sourceId)?.name || "On Demand";
    const videoId = itemId && type === "series" && season != null && episode != null
      ? `${itemId}:${season}:${episode}`
      : itemId;
    Router.navigate("player", {
      streamUrl: url,
      // A live item lets the player use the live edge and skip title progress.
      itemType: isLive ? "live" : type,
      ...(itemId ? { itemId, videoId, season, episode, poster, episodeTitle } : {}),
      ...(isLive ? {liveReturnRoute:"live"} : {}),
      ...(isLive&&liveChannelKey ? {liveChannelKey,liveAddToRecent,liveHistoryOwner:liveGuideHistoryOwner()} : {}),
      playerTitle: title,
      streamCandidates: [
        {
          id: `rooster-live-tv-${Date.now()}`,
          url,
          title,
          ...(filename
            ? { filename, behaviorHints: { filename } }
            : {}),
          addonName: "Rooster TV",
          mimeType,
          sourceType: mimeType
        }
      ],
      playbackSourceContext: { providerName, addonName: isLive ? "Rooster TV" : providerName }
    });
  },

  async playChannel(id) {
    const channel = this.findChannel(id);
    if (!channel) return;
    await this.previewChannel(channel);
  },

  async playMovie(id) {
    const movie = this.state.movies.find((item) => item.id === id);
    if (!movie) return;
    const sourceId = this.state.sourceId;
    try {
      const url = this.sourceType() === "xtream"
        ? await this.streamTicket("movie", movie.id, movie.ext || "mp4")
        : movie.url;
      if (!url) throw new Error("This movie has no playable link.");
      if (sourceId !== this.state.sourceId) return;
      const details = !movie.tmdbId && this.sourceType() === "xtream"
        ? await this.catalog("vod", "get_vod_info", { vod_id: movie.id }).catch(() => null)
        : null;
      const itemId = await this.catalogIdentity(movie.tmdbId || details?.info?.tmdb_id || details?.info?.tmdb, "movie", movie.name, movie.year);
      if (sourceId === this.state.sourceId) this.openPlayer(url, movie.name, { ext: movie.ext || "", itemId, poster: movie.logo });
    } catch (error) {
      this.state.status = error?.message || "This movie could not be opened.";
      this.renderContent();
    }
  },

  async openSeries(id) {
    if (this.sourceType() !== "xtream") {
      this.state.status = "Series need an Xtream source. M3U movie links still appear in Movies.";
      this.renderContent();
      return;
    }
    this.state.seriesLoading = true;
    this.state.seriesDetail = { name: "Loading…", episodes: [] };
    this.state.tab = "series";
    this.renderContent();
    try {
      const data = await this.api(
        `/catalog?playlistId=${encodeURIComponent(this.state.sourceId)}&kind=series&action=get_series_info&series_id=${encodeURIComponent(id)}`
      );
      const info = data?.info || {};
      const rawEpisodes = data?.episodes || {};
      const episodes = [];
      Object.entries(rawEpisodes).forEach(([seasonKey, list]) => {
        (Array.isArray(list) ? list : []).forEach((episode, index) => {
          episodes.push({
            id: String(episode.id || ""),
            episode: Number(episode.episode_num || index + 1),
            season: Number(episode.season || seasonKey || 1),
            title: episode.title || `Episode ${index + 1}`,
            ext:
              episode.container_extension ||
              episode.info?.container_extension ||
              episode.info?.ext ||
              "mp4",
            plot: episode.info?.plot || "",
            image: episode.info?.movie_image || ""
          });
        });
      });
      const series = this.state.series.find((item) => item.id === id);
      this.state.seriesDetail = {
        name: info.name || series?.name || "TV Show",
        tmdbId: info.tmdb_id || info.tmdb || series?.tmdbId || "",
        cover: info.cover || series?.logo || "",
        plot: info.plot || info.description || "",
        genre: info.genre || "",
        releaseDate: info.releaseDate || info.releasedate || "",
        rating: info.rating || "",
        episodes
      };
    } catch (error) {
      this.state.seriesDetail = null;
      this.state.status = error?.message || "This show could not be opened.";
    } finally {
      this.state.seriesLoading = false;
      this.renderContent();
    }
  },

  async playEpisode(id, ext, title) {
    try {
      const sourceId = this.state.sourceId;
      const show = this.state.seriesDetail;
      const selected = show?.episodes.find((entry) => entry.id === id);
      const url = await this.streamTicket("series", id, ext);
      const itemId = selected ? await this.catalogIdentity(show.tmdbId, "series", show.name, show.releaseDate) : "";
      if (sourceId !== this.state.sourceId || show !== this.state.seriesDetail) return;
      this.openPlayer(url, itemId ? show.name : title, {
        ext, itemId, type: "series", season: selected?.season, episode: selected?.episode,
        poster: show?.cover, episodeTitle: selected?.title
      });
    } catch (error) {
      this.state.status = error?.message || "This episode could not be opened.";
      this.renderContent();
    }
  }
};
