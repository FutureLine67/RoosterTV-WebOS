import {visibilityForState} from '../../../core/profile/liveGuideVisibility.js';
import {XtreamChannelPages, CHANNEL_PAGE_SIZE} from "./xtreamChannelPages.js";
import {M3uChannelPages, m3uCategories} from "./m3uChannelPages.js";
import {m3uMoviePage} from "./m3uMoviePages.js";
import {readLocalCatalog, readBoundedCatalogText} from "../sports/localChannelDiscovery.js";
import {AuthManager} from "../../../core/auth/authManager.js";
import {ProfileManager} from "../../../core/profile/profileManager.js";
import {calendarScopeKey} from "../../../core/calendar/calendarScope.js";

export const LiveChannelLoading = {
  getRouteStateKey() { return "route:rooster-guide"; },

  captureRouteState() {
    const state = this.state;
    if (!state || !this.channelPages || state.loading || state.channelPageLoading || state.tab !== "guide" || !state.channelPage) return null;
    const fields = ["sources","hiddenGroups","hiddenChannels","sourceId","tab","category","liveCategories","liveCategoryOrder",
      "channelPage","channels","guideCategoryId","guideOffset","guideStart","guideMode","guidePageKey","guideLoaded","guideUrl","guideFocusedId","guideFocusedStart","savedGroup","hiddenPlaylists","lockedGroups","guideAllSources","sourceGroupCollapsed"];
    const data = {};
    for (const field of fields) data[field] = state[field];
    data.hiddenGroups = new Set(state.hiddenGroups);
    data.hiddenChannels = new Set(state.hiddenChannels);
    data.guide = Object.assign(new Map(state.guide), {
      programCount:state.guide.programCount, aliases:state.guide.aliases,
      retainedStart:state.guide.retainedStart, retainedEnd:state.guide.retainedEnd
    });
    data.guideChannelCache = new Map(state.guideChannelCache);
    let focus = state.selectedProgramme
      ? {liveAction:"play-channel", id:state.selectedProgramme.channel.id}
      : document.activeElement?.dataset || {};
    if(focus.liveAction==="preview-fullscreen")focus={liveAction:"play-channel",id:state.guideFocusedId||state.channels[0]?.id};
    return {scope:calendarScopeKey(), session:state.session, savedAt:Date.now(), data,
      counts:[...this.channelPages.counts], focus:{action:focus.liveAction, id:focus.id}};
  },

  restoreChannelRoute(context) {
    const saved = context.restoredState;
    if (!context.isBackNavigation || context.previousRoute !== "player" || saved?.scope !== calendarScopeKey() ||
        saved.session !== AuthManager.sessionGeneration || !Number.isFinite(saved.savedAt) || saved.savedAt > Date.now() ||
        Date.now() - saved.savedAt >= 120000 || !saved.data?.channelPage) return false;
    const source = saved.data.sources.find(item => item.id === saved.data.sourceId && item.enabled !== false);
    if (!source || !["xtream","m3u"].includes(source.type)) return false;
    const state = this.state;
    Object.assign(state, saved.data, {calendarTarget:"",loading:false, channelPageLoading:false, channelPageError:"", guideLoading:false});
    const generation = this.loadToken = (this.loadToken || 0) + 1;
    this.channelPages = this.createChannelPages(source, state, generation);
    this.channelPages.counts = new Map(saved.counts);
    const page = state.channelPage;
    this.channelPages.cache.set(JSON.stringify([page.categoryId, page.start]), {at:Date.now(), page});
    this.renderContent();
    const focus = saved.focus;
    if (focus?.action) [...this.container.querySelectorAll('[data-live-action]')].find(node =>
      node.dataset.liveAction === focus.action && (focus.id == null || node.dataset.id === focus.id))?.focus();
    return true;
  },

  channelOwnerCurrent(state, generation) {
    return this.state === state && this.loadToken === generation &&
      state.session === AuthManager.sessionGeneration &&
      String(state.profile) === String(ProfileManager.getActiveProfileId());
  },

  clearChannelPages() {
    this.categoryPreferencesController?.abort();
    if(this.state){this.state.categorySaving=false;this.state.categoryDraft=null;}
    this.closeGuideSearch?.();
    this.cancelSavedGuide?.(true);
    this.favoriteController?.abort();
    this.stopGuidePreview?.();
    this.channelPages?.clear();
    this.channelPages = null;
    this.channelPageRequest = (this.channelPageRequest || 0) + 1;
    this.channelCategoriesController?.abort();
    this.channelCategoriesController = null;
    this.m3uMoviesController?.abort();
    this.m3uMoviesController = null;
    if (this.state) {
      this.state.selectedProgramme = null;
      this.state.liveCategories = [];
      this.state.channelPage = null;
      this.state.channelPageLoading = false;
      this.state.channelPageError = "";
      this.state.moviePage = null;
      this.state.guideCategoryId = "";
    }
  },

  async readChannelCatalog(sourceId, action, categoryId, signal) {
    const query = new URLSearchParams({playlistId:sourceId, kind:"live", action});
    if (categoryId) query.set("category_id", categoryId);
    const response = await this.api(`/catalog?${query}`, {raw:true, signal});
    return readLocalCatalog(response);
  },

  async readM3uCatalog(sourceId, signal) {
    const guest = Boolean(this.state.guest);
    const response = await this.api(`/catalog?playlistId=${encodeURIComponent(sourceId)}&kind=m3u`, {raw:true, signal});
    const data = guest ? {text:await readBoundedCatalogText(response)} : await readLocalCatalog(response);
    if (typeof data?.text !== "string") throw new Error("The provider did not send an M3U playlist.");
    return data.text;
  },

  createChannelPages(source, state, generation, initialText) {
    const options = {
      categories:state.liveCategories, current:() => this.channelOwnerCurrent(state, generation),
      load:(id, signal) => this.readChannelCatalog(source.id, "get_live_streams", id, signal),
      hidden:channel => visibilityForState(state).channelHidden(source.id,channel)
    };
    return source.type === "m3u"
      ? new M3uChannelPages({...options,initialText,loadText:signal=>this.readM3uCatalog(source.id,signal)})
      : new XtreamChannelPages(options);
  },

  async initChannelPages(source, generation) {
    const state = this.state;
    const current = () => this.channelOwnerCurrent(state, generation);
    const controller = new AbortController();
    this.channelCategoriesController = controller;
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      if (source.type === "m3u") {
        const text = await this.readM3uCatalog(source.id, controller.signal);
        if (!current()) return false;
        const categories = await m3uCategories(text, () => current() && !controller.signal.aborted);
        if (!current()) return false;
        const header = text.slice(0,text.indexOf("\n")<0?text.length:text.indexOf("\n"));
        const attribute = /(?:^|\s)(?:url-tvg|x-tvg-url)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(header);
        state.guideUrl = (attribute?.[1] || attribute?.[2] || "").split(",").map(url=>url.trim()).find(url=>/^https?:\/\//i.test(url)) || "";
        state.liveCategories = categories;
        state.liveCategoryOrder = categories.map(category=>category.id);
        state.seriesLoaded = true;
        this.channelPages = this.createChannelPages(source,state,generation,text);
        return true;
      }
      const rows = await this.readChannelCatalog(source.id, "get_live_categories", "", controller.signal);
      if (!current()) return false;
      if (!Array.isArray(rows)) throw new Error("The provider did not send its channel categories.");
      const categories = new Map();
      for (const row of rows) {
        const id = String(row?.category_id ?? "");
        if (id && !categories.has(id)) categories.set(id, {id, name:String(row.category_name || "Uncategorized")});
      }
      state.liveCategories = [...categories.values()];
      state.liveCategoryOrder = [...categories.keys()];
      this.channelPages = this.createChannelPages(source, state, generation);
      return true;
    } catch (error) {
      if (current() && controller.signal.aborted) throw new Error("Channel categories timed out. Refresh to retry.", {cause:error});
      throw error;
    } finally {
      clearTimeout(timer);
      if (this.channelCategoriesController === controller) this.channelCategoriesController = null;
    }
  },

  async loadM3uMovies(start = 0, focus = false) {
    const state = this.state, generation = this.loadToken, catalog = this.channelPages;
    if (!catalog) return;
    this.m3uMoviesController?.abort();
    const controller = new AbortController();
    this.m3uMoviesController = controller;
    const owns = () => this.channelOwnerCurrent(state,generation) && this.channelPages === catalog && this.m3uMoviesController === controller;
    const current = () => owns() && !controller.signal.aborted;
    const timer = setTimeout(()=>controller.abort(),20000);
    state.moviesLoading = true;
    this.renderContent();
    try {
      const text = await catalog.readText(controller.signal);
      const page = await m3uMoviePage(text,{start,current,hidden:movie=>this.isHiddenGroup(movie)});
      if (!current()) return;
      state.movies = page.movies;
      state.moviePage = {start:page.start,total:page.total,hiddenTotal:page.hiddenTotal};
      state.movieCategoryOrder = page.categories;
      state.moviesLoaded = true;
    } catch (error) {
      if (owns()) {
        state.moviesLoaded = true;
        this.addCatalogWarning(controller.signal.aborted ? "Movies timed out. Refresh to retry." : error.message);
      }
    } finally {
      clearTimeout(timer);
      const owned = owns();
      if (this.m3uMoviesController === controller) this.m3uMoviesController = null;
      if (owned) {
        state.moviesLoading=false;this.renderContent();
        if (focus && state.tab === "movies") this.container?.querySelector('[data-live-action="play-movie"], [data-live-action="previous-movies"]')?.focus();
      }
    }
  },

  async loadChannelPage(category = "all", start = 0, {last = false, force = false, direction = 1} = {}) {
    const state = this.state, catalog = this.channelPages, generation = this.loadToken;
    if (!state || !catalog) return;
    const request = this.channelPageRequest = (this.channelPageRequest || 0) + 1;
    const current = () => this.channelOwnerCurrent(state, generation) && this.channelPages === catalog && request === this.channelPageRequest;
    const groups = this.categories();
    if (category !== "all" && !groups.some(group => group.id === category)) category = "all";
    let index = groups.findIndex(group => group.id === (category === "all" ? state.guideCategoryId : category));
    if (index < 0) index = 0;
    state.category = category;
    state.channelPageLoading = true;
    state.channelPageError = "";
    state.channels = [];
    state.channelPage = null;
    state.guide = new Map();
    state.guideLoaded = false;
    state.guideLoading = false;
    state.guidePageKey = "";
    this.guideRevision = (this.guideRevision || 0) + 1;
    this.guideController?.abort();
    this.renderContent();
    try {
      while (index >= 0 && index < groups.length && current()) {
        const group = groups[index];
        state.guideCategoryId = group.id;
        const page = await catalog.read(group.id, start, {last, force});
        if (!current()) return;
        state.channelPage = page;
        state.guideStart = page.start;
        state.channels = page.channels;
        if (page.total || category !== "all") break;
        index += direction;
        start = 0;
        last = direction < 0;
      }
    } catch (error) {
      if (current() && error.name !== "AbortError") state.channelPageError = error.message || "Channel category unavailable. Try again.";
    } finally {
      if (current()) {
        state.channelPageLoading = false;
        this.renderContent();
      }
    }
  },

  channelPageBoundary(direction) {
    const state = this.state, page = state.channelPage;
    if (!page) return Boolean(state.guideAllSources&&this.nextGuideSource?.(direction));
    if(state.savedGroup)return direction>0?page.start+CHANNEL_PAGE_SIZE<page.total:page.start>0;
    if (direction > 0 && page.start + CHANNEL_PAGE_SIZE < page.total) return true;
    if (direction < 0 && page.start > 0) return true;
    if (state.category !== "all") return false;
    const groups = this.categories(), index = groups.findIndex(group => group.id === state.guideCategoryId);
    return (direction > 0 ? index >= 0 && index < groups.length - 1 : index > 0)||Boolean(state.guideAllSources&&this.nextGuideSource?.(direction));
  },

  async moveChannelPage(direction) {
    const state = this.state, page = state.channelPage;
    if (state.channelPageLoading || !this.channelPageBoundary(direction)) return;
    if(!page){const source=this.nextGuideSource?.(direction);if(source)await this.selectGuideSource(source.id,{all:true,last:direction<0,direction});return;}
    if(state.savedGroup){await this.loadSavedChannels(state.savedGroup,page.start+direction*CHANNEL_PAGE_SIZE);return;}
    let start = page.start + direction * CHANNEL_PAGE_SIZE, last = false;
    if (start < 0 || start >= page.total) {
      const groups = this.categories(), index = groups.findIndex(group => group.id === state.guideCategoryId);
      const group = groups[index + direction];
      if (!group){const source=state.guideAllSources&&this.nextGuideSource?.(direction);if(source)await this.selectGuideSource(source.id,{all:true,last:direction<0,direction});return;}
      state.guideCategoryId = group.id;
      start = 0;
      last = direction < 0;
    }
    await this.loadChannelPage(state.category, start, {last, direction});
    if(this.state===state&&state.guideAllSources&&!state.channels.length&&!state.channelPageError){
      const source=this.nextGuideSource?.(direction);if(source)await this.selectGuideSource(source.id,{all:true,last:direction<0,direction});
    }
  },

  async findCalendarChannel(canonical) {
    const state = this.state, generation = this.loadToken, catalog = this.channelPages;
    const fields = canonical.split("|"), source = fields.shift(), epgId = fields.shift(), name = fields.join("|");
    if (!catalog) return null;
    if (source !== state.sourceId) {
      state.status = "The saved source is unavailable. Choose a channel category.";
      await this.loadChannelPage("all", 0);
      return null;
    }
    const request = this.channelPageRequest = (this.channelPageRequest || 0) + 1;
    const current = () => this.channelOwnerCurrent(state, generation) && request === this.channelPageRequest;
    state.channelPageLoading = true;
    this.renderContent();
    try {
      const categories = catalog.locate ? [null] : this.categories();
      for (const category of categories) {
        const page = catalog.locate ? await catalog.locate({tail:canonical.slice(source.length+1)}) : await catalog.read(category.id, 0, {locate:{epgId, name}});
        if (!current()) return null;
        if (page?.locatedId) {
          await this.loadChannelPage(page.categoryId, page.start);
          return state.channels.find(channel => channel.id === page.locatedId) || null;
        }
      }
      if (current()) {
        state.status = "The saved channel was not found in this source. Choose a category or refresh.";
        await this.loadChannelPage("all", 0);
      }
    } catch (error) {
      if (current()) {
        state.channelPageLoading = false;
        state.channelPageError = error.message || "The saved channel could not be read. Try again.";
        this.renderContent();
      }
    }
    return null;
  }
};
