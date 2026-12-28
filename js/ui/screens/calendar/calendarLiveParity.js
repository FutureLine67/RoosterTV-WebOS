import {withCalendarPreferences} from "./calendarPreferenceUi.js";
import {Router} from "../../navigation/routerState.js";
import {ScreenUtils} from "../../navigation/screen.js";
import {RouteStateStore} from "../../navigation/routeStateStore.js";
import {CalendarRepository} from "../../../data/repository/calendarRepository.js";
import {TvCalendarSources} from "../../../core/calendar/tvCalendarSources.js";
import {calendarScopeKey} from "../../../core/calendar/calendarScope.js";
import {liveCalendarDays,liveCalendarPage,liveCalendarWeek} from "../../../core/calendar/liveCalendarModel.js";
import {buildCalendarDays,calendarItemKey} from "../../../core/calendar/calendarDays.js";
import {addLocalDays,localDateKey} from "../../../core/util/episodeReleaseDate.js";
import {escapeHtml as E,escapeAttribute as A} from "../home/homeUtils.js";
import {bindRootSidebarEvents} from "../../components/sidebarNavigation.js";
import {scrollFocusedIntoContainer} from "../../navigation/scrollFocusedIntoContainer.js";
import {allowDpadRepeat} from "../../navigation/dpadRepeatThrottle.js";
import {CalendarSportsSources,calendarTeams,mergeCalendarGames} from "../../../core/calendar/calendarSportsSources.js";
import {AuthManager} from "../../../core/auth/authManager.js";
import {SessionStore} from "../../../core/storage/sessionStore.js";
import {ProfileManager} from "../../../core/profile/profileManager.js";
import sportsLeagues from "../sports/sportsLeagues.json";
import {createCalendarMovieSources,calendarMovieItems,mergeCalendarMovies} from "../../../core/calendar/calendarMovieSources.js";
import {TMDB_API_KEY} from "../../../config.js";

const MovieCalendarSources=createCalendarMovieSources({apiKey:()=>TMDB_API_KEY});

const TABS=[["upcoming","Upcoming"],["recent","Recently aired"],["airing","Airing today"],["following","Following"]];
const KINDS=[["all","All"],["shows","Shows"],["movies","Movies"],["sports","Sports"],["on-tv","On my TV"]];
const imageUrl=value=>/^https?:\/\//i.test(String(value||""))?String(value):"";
const dayText=date=>date.toLocaleDateString(undefined,{month:"short",day:"numeric"});

export function createLiveCalendarMethods(base) {
  function control(id,label,selected=false,extra="") {
    return `<button type="button" class="focusable calendar-live-control${selected?" is-selected":""}" data-live-calendar="${A(id)}" ${extra}>${E(label)}</button>`;
  }
  return withCalendarPreferences({
    async mount(params={},context={}) {
      this.liveTab="upcoming";this.liveKind="all";this.livePage=0;this.dailySeries=[];this.dailyError="";this.dailyLoading=false;
      this.liveGames=[];this.sportTeams=[];this.sportError="";this.sportLoading=false;
      this.movieItems=[];this.movieError="";this.movieLoading=false;this.followDataStarted=false;
      const saved=context.isBackNavigation?RouteStateStore.get("calendar"):null;
      this.liveTab=saved?.liveTab||"upcoming";this.liveKind=saved?.liveKind||"all";this.livePage=Number(saved?.livePage)||0;
      this.liveFollowingRestore=saved?.focus?.kind==="live"&&saved.focus.id?.startsWith("follow:")?saved.focus:null;
      this.liveWeek=liveCalendarWeek(new Date(),0);
      await base.mount.call(this,params,context);
      this.viewMode=saved?.viewMode||"agenda";
      this.liveWeek=saved?.liveWeek?new Date(saved.liveWeek):liveCalendarWeek(this.today,this.firstDayOfWeek);
      this.computeCalendarModel();this.render();
      if(this.liveTab==="airing")void this.loadAiringToday();
    },
    captureRouteState() {
      return {...base.captureRouteState.call(this),liveTab:this.liveTab,liveKind:this.liveKind,livePage:this.livePage,liveWeek:this.liveWeek?.toISOString()};
    },
    computeCalendarModel() {
      base.computeCalendarModel.call(this);
      let days=this.allDays;
      if(this.liveTab==="airing")days=buildCalendarDays({series:this.dailySeries||[],now:Date.now(),from:addLocalDays(this.today,-1),to:addLocalDays(this.today,1)});
      else days=mergeCalendarMovies(mergeCalendarGames(days,this.liveGames||[]),this.movieItems||[]);
      this.allDays=liveCalendarDays(days,{tab:this.liveTab,kind:this.liveKind,now:new Date()});
      this.daysByDate=new Map(this.allDays.map(day=>[localDateKey(day.date),day]));
      this.agendaDays=this.allDays;
      this.flatCalendar=this.allDays.flatMap(day=>day.items);
      this.calendarItemsByKey={};for(const item of this.flatCalendar)this.calendarItemsByKey[calendarItemKey(item)]=item;
      if(this.pendingRestoreKey){const index=this.flatCalendar.findIndex(item=>calendarItemKey(item)===this.pendingRestoreKey);if(index>=0)this.livePage=Math.floor(index/30)}
      this.livePageModel=liveCalendarPage(this.allDays,this.livePage);
      if(this.liveTab!=="following")this.livePage=this.livePageModel.page;
      if(this.liveTab==="following"&&this.liveFollowingRestore&&Array.isArray(this.targets)){
        const index=this.liveFollowingTargets().findIndex(target=>"follow:"+target.contentId===this.liveFollowingRestore.id);
        if(index>=0){this.livePage=Math.floor(index/30);this.pendingFocus=this.liveFollowingRestore}
        else this.liveFollowingRestore=null;
      }
    },
    render() {
      if(!this.container||this.destroyed)return;
      const mode=this.viewMode||"agenda",tab=this.liveTab||"upcoming",kind=this.liveKind||"all";
      const modes=["agenda","week","month"].map(value=>control("view:"+value,value[0].toUpperCase()+value.slice(1),mode===value,
        `role="tab" aria-selected="${mode===value}" data-view-mode="${value}"`)).join("");
      const tabs=TABS.map(([id,label])=>control("tab:"+id,label,tab===id,`role="tab" aria-selected="${tab===id}"`)).join("");
      const kinds=KINDS.map(([id,label])=>control("kind:"+id,label,kind===id,`aria-pressed="${kind===id}"`)).join("");
      let body=tab==="following"?this.renderLiveFollowing():mode==="month"?this.renderMonthView():mode==="week"?this.renderLiveWeek():this.renderLiveAgenda();
      const count=tab==="following"?this.liveFollowingTargets().length:this.livePageModel?.total||0;
      const pages=Math.max(1,Math.ceil(count/30));
      const paging=(tab==="following"||(mode!=="month"&&mode!=="week"))&&pages>1?`<div class="calendar-live-pages">${control("page:-1","Previous",false,this.livePage===0?'disabled="disabled"':"")}<span>${this.livePage+1} / ${pages}</span>${control("page:1","More entries",false,this.livePage>=pages-1?'disabled="disabled"':"")}</div>`:"";
      this.container.innerHTML=`<div class="home-shell home-screen-shell calendar-shell calendar-parity">${this.renderSidebar()}<main class="home-main calendar-main">
        <img class="calendar-live-backdrop" alt="" hidden /><div class="calendar-live-shade"></div>
        <section class="calendar-live-hero"><div class="calendar-live-badges"></div><h1>Calendar</h1><h2></h2><p class="calendar-live-meta"></p><p class="calendar-live-summary"></p></section>
        <header class="calendar-header calendar-live-header"><div class="calendar-live-tabs" role="tablist">${tabs}</div><div class="calendar-view-switcher" role="tablist">${modes}${control("refresh","↻",false,'aria-label="Refresh calendar"')}</div><div class="calendar-live-kinds">${kinds}<span class="calendar-updating${this.isRefreshing||this.dailyLoading?" is-visible":""}">${this.isRefreshing||this.dailyLoading?"Updating…":""}</span></div></header>
        ${(tab==="airing"?this.dailyError:[this.sportError,this.movieError].filter(Boolean).join(" "))?`<p class="calendar-live-error" role="status">${E(tab==="airing"?this.dailyError:[this.sportError,this.movieError].filter(Boolean).join(" "))}</p>`:""}
        <div class="calendar-content">${body}</div>${paging}<small class="calendar-attribution">Episode dates: <a href="https://www.tvmaze.com" target="_blank" rel="noopener">TVmaze</a> · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA</a> · Movie dates: <a href="https://www.themoviedb.org" target="_blank" rel="noopener">TMDB</a></small>
      </main></div>`;
      ScreenUtils.indexFocusables(this.container);
      bindRootSidebarEvents(this.container,{currentRoute:"calendar",onSelectedAction:()=>this.focusMainNode(),onExpandSidebar:()=>this.focusSidebarNode()});
      this.bindLiveSidebar();
      this.applyCalendarFocus();this.updateLiveHero(this.getFocusedNode());
    },
    bindLiveSidebar() {
      this.container.querySelectorAll('[data-live-calendar^="view:"]').forEach(node=>node.classList.add("calendar-view-mode"));
    },
    renderLiveCard(item) {
      const key=calendarItemKey(item),thumbnail=imageUrl(item.thumbnail||item.background||item.poster);
      if(item.kind==="game"){
        const game=item.game,homeFirst=["Football","Rugby","Cricket","Aussie Rules","Handball"].includes(game.sport);
        const sides=homeFirst?[game.home,game.away]:[game.away,game.home];
        const hide=localStorage.getItem("roostertv:sports:hideScores:"+ProfileManager.getActiveProfileId())==="true";
        return `<button type="button" class="focusable home-continue-card calendar-live-card calendar-live-game" data-action="openCalendarEpisode" data-calendar-key="${A(key)}"><span class="calendar-live-picture"><span class="calendar-live-game-league">${E(game.leagueShort||game.leagueName)}</span>${sides.map(side=>`<span class="calendar-live-game-side" style="background-color:${A(side.color||"#242630")}">${imageUrl(side.logo)?`<img src="${A(side.logo)}" alt="" loading="lazy" />`:""}<strong>${E(side.shortName||side.name)}</strong>${!hide&&game.state!=="pre"?`<b>${E(side.score)}</b>`:""}</span>`).join("")}</span><span class="calendar-live-episode">${E(item.episodeTitle)} · ${E(game.state==="in"?"LIVE":game.state==="post"?"Final":game.broadcast.join(", ")||"Upcoming")}</span></button>`;
      }
      const episode=item.season?`S${item.season} · E${item.episode}${item.episodeTitle?" · "+item.episodeTitle:""}`:item.episodeTitle||"";
      const tag=item.watched?"Watched":item.tags?.[0]||(!item.hasAired?"Upcoming":"New");
      return `<button type="button" class="focusable home-continue-card calendar-live-card" data-action="openCalendarEpisode" data-calendar-key="${A(key)}"><span class="calendar-live-picture">${thumbnail?`<img src="${A(thumbnail)}" alt="" loading="lazy" decoding="async" />`:""}<span class="calendar-live-card-badges"><b>${E(item.releaseLabel||(item.channelKey?"On TV":item.streaming?"Streaming":"TV"))}</b><b>${E(tag)}</b></span><strong>${E(item.name||item.contentId)}</strong>${item.network?`<i>${E(item.network)}</i>`:""}</span><span class="calendar-live-episode">${E(episode)}</span></button>`;
    },
    renderLiveAgenda() {
      const groups=this.livePageModel?.groups||[];
      if(!groups.length)return `<div class="calendar-live-empty">${this.isRefreshing||this.dailyLoading?"Loading Calendar…":"No calendar entries for this filter."}</div>`;
      return `<section class="calendar-agenda">${groups.map(day=>`<div class="calendar-agenda-day" data-calendar-date="${localDateKey(day.date)}"><div class="calendar-date-badge"><span class="calendar-date-weekday">${localDateKey(day.date)===localDateKey(this.today)?"TODAY":E(day.date.toLocaleDateString(undefined,{weekday:"short"}).toUpperCase())}</span><span class="calendar-date-day">${day.date.getDate()}</span><span class="calendar-date-month">${E(day.date.toLocaleDateString(undefined,{month:"short"}).toUpperCase())}</span></div><div class="calendar-agenda-row">${day.items.map(item=>this.renderLiveCard(item)).join("")}</div></div>`).join("")}</section>`;
    },
    renderLiveFollowing() {
      const targets=this.liveFollowingTargets();this.livePage=Math.min(this.livePage,Math.max(0,Math.ceil(targets.length/30)-1));
      return `<section class="calendar-live-following">${targets.slice(this.livePage*30,(this.livePage+1)*30).map(target=>`<button type="button" class="focusable calendar-live-follow" data-live-calendar="follow:${A(target.contentId)}">${imageUrl(target.poster)?`<img src="${A(target.poster)}" alt="" loading="lazy" />`:""}<strong>${E(target.name||target.contentId)}</strong><small>${target.reason==="bell"?"🔔 Following":"Followed for you"}</small></button>`).join("")||'<div class="calendar-live-empty">Shows you follow or watch appear here.</div>'}</section>`;
    },
    liveFollowingTargets() {
      const kind=this.liveKind||"all";
      return [...(this.targets||[]),...(this.sportTeams||[])].filter(target=>kind==="all" || (kind==="shows"&&target.contentType==="series") || (kind==="movies"&&target.contentType==="movie") || (kind==="sports"&&target.contentType==="game"));
    },
    renderLiveWeek() {
      const first=this.firstDayOfWeek??0;
      if(!this.liveWeek)this.liveWeek=liveCalendarWeek(this.today,first);
      const end=addLocalDays(this.liveWeek,6);
      return `<section class="calendar-live-week"><div class="calendar-live-week-nav"><strong>${E(dayText(this.liveWeek)+" – "+dayText(end))}</strong>${control("week:-1","Previous week")}${control("week:0","This week")}${control("week:1","Next week")}</div><div class="calendar-live-columns">${Array.from({length:7},(_,index)=>{
        const date=addLocalDays(this.liveWeek,index),items=this.daysByDate.get(localDateKey(date))?.items||[],offset=this.weekOffsets?.[index]||0;
        return `<div class="calendar-live-column"><h3>${E(date.toLocaleDateString(undefined,{weekday:"short"}))} ${date.getDate()}</h3>${items.slice(offset,offset+4).map(item=>this.renderLiveCard(item)).join("")}${offset>0?control("column:"+index+":-4","Earlier entries"):""}${offset+4<items.length?control("column:"+index+":4","More entries"):""}</div>`;
      }).join("")}</div></section>`;
    },
    renderCalendarDayPanel() {
      const items=this.daysByDate.get(localDateKey(this.selectedDate))?.items||[];
      this.monthOffset=Math.max(0,Math.min(this.monthOffset||0,Math.max(0,Math.ceil(items.length/6)-1)*6));
      return `<div class="calendar-day-panel-head"><div class="calendar-day-panel-title">${E(this.selectedDate.toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric"}))}</div><div class="calendar-day-panel-subtitle">${items.length} programmes</div></div><div class="calendar-day-list">${items.slice(this.monthOffset,this.monthOffset+6).map((item,index)=>this.renderCalendarDayRow(item,index)).join("")||'<p>No entries for this day.</p>'}${this.monthOffset>0?control("monthpage:-6","Earlier entries"):""}${this.monthOffset+6<items.length?control("monthpage:6","More entries"):""}</div>`;
    },
    setCalendarFocus(node) {
      const result=base.setCalendarFocus.call(this,node);
      if(result){this.updateLiveHero(node);const column=node.closest?.(".calendar-live-column,.calendar-live-following");if(column)scrollFocusedIntoContainer(column,node,{pad:12})}
      return result;
    },
    handleCalendarFocusIn(event) {base.handleCalendarFocusIn.call(this,event);this.updateLiveHero(event.target?.closest?.(".focusable"))},
    updateLiveHero(node) {
      const follow=node?.dataset?.liveCalendar?.startsWith("follow:")?this.liveFollowingTargets().find(target=>"follow:"+target.contentId===node.dataset.liveCalendar):null;
      const item=follow||this.calendarItemsByKey?.[node?.dataset?.calendarKey]||this.flatCalendar?.[0];
      const hero=this.container?.querySelector(".calendar-live-hero");if(!hero)return;
      const title=hero.querySelector("h1"),episode=hero.querySelector("h2"),meta=hero.querySelector(".calendar-live-meta"),summary=hero.querySelector(".calendar-live-summary");
      title.textContent=item?.name?.toUpperCase()||"Calendar";
      episode.textContent=item?.season?`S${item.season} · E${item.episode}${item.spoiler?" · title hidden: you're not there yet":item.episodeTitle?" · "+item.episodeTitle:""}`:item?.episodeTitle||"";
      const date=item?.date;meta.textContent=item?[date?localDateKey(date)===localDateKey(this.today)?"Today":dayText(date):"",item.channelKey?"On TV":item.streaming?"streaming":"",item.network||"",item.runtimeMinutes?item.runtimeMinutes+" min":""].filter(Boolean).join(" · "):"Your shows, movies and teams";
      summary.textContent=item?.episodeDescription||item?.description||"";
      hero.querySelector(".calendar-live-badges").innerHTML=item?[(item.tags||[]).join(" · ")||"NEW",date&&localDateKey(date)===localDateKey(this.today)?"TODAY":""].filter(Boolean).map(tag=>`<span>${E(tag.toUpperCase())}</span>`).join(""):"";
      const image=this.container.querySelector(".calendar-live-backdrop"),url=imageUrl(item?.background||item?.thumbnail);
      if(url){if(image.getAttribute("src")!==url)image.src=url;image.hidden=false}else{image.hidden=true;image.removeAttribute("src")}
    },
    captureFocusDescriptor() {const node=this.getFocusedNode();return node?.dataset.liveCalendar?{kind:"live",id:node.dataset.liveCalendar}:base.captureFocusDescriptor.call(this)},
    applyFocusDescriptor(descriptor) {
      if(descriptor?.kind==="live"){const node=Array.from(this.container.querySelectorAll("[data-live-calendar]")).find(node=>node.dataset.liveCalendar===descriptor.id&&!node.disabled);if(!node)return false;const result=this.setCalendarFocus(node);if(result&&descriptor.id===this.liveFollowingRestore?.id)this.liveFollowingRestore=null;return result}
      if(descriptor?.key){const node=Array.from(this.container.querySelectorAll("[data-calendar-key]")).find(node=>node.dataset.calendarKey===descriptor.key);if(node)return this.setCalendarFocus(node)}
      return base.applyFocusDescriptor.call(this,descriptor);
    },
    focusMainNode() {const node=this.container?.querySelector(".calendar-live-card,.calendar-live-follow,.calendar-cell.is-selected,[data-live-calendar='view:"+this.viewMode+"']");return node?this.setCalendarFocus(node):false},
    activateCalendarNode(node) {
      const value=node?.dataset?.liveCalendar;if(!value){if(node?.dataset.action==="selectCalendarDay")this.monthOffset=0;return base.activateCalendarNode.call(this,node)}
      const [action,id,delta]=value.split(":");
      if(action==="follow"){const target=this.liveFollowingTargets().find(target=>"follow:"+target.contentId===value);if(target){if(target.contentType==="game")Router.navigate("sports",{calendarTeam:{id:target.id,leagueId:target.leagueId},calendarReturn:true,calendarScope:calendarScopeKey()});else Router.navigate("detail",{itemId:target.contentId,itemType:target.contentType||"series",fallbackTitle:target.name})}return}
      if(action==="tab")this.liveTab=id;
      else if(action==="kind")this.liveKind=id;
      else if(action==="view")this.viewMode=id;
      else if(action==="page")this.livePage+=Number(id);
      else if(action==="week"){this.liveWeek=Number(id)===0?liveCalendarWeek(this.today,this.firstDayOfWeek):addLocalDays(this.liveWeek,7*Number(id));this.weekOffsets={}}
      else if(action==="column"){this.weekOffsets=this.weekOffsets||{};this.weekOffsets[id]=Math.max(0,(this.weekOffsets[id]||0)+Number(delta))}
      else if(action==="monthpage")this.monthOffset=(this.monthOffset||0)+Number(id);
      else if(action==="refresh"){if(this.liveTab==="airing"){void this.loadAiringToday(true);return}CalendarRepository.expireAll();void this.loadCalendarData(true);return}
      if(action==="tab"||action==="kind")this.livePage=0;
      if(action==="tab"&&id!=="airing"){this.dailyAbort?.abort();this.dailyLoading=false}
      this.pendingFocus={kind:"live",id:value};this.computeCalendarModel();this.render();
      if(action==="tab"&&id==="airing")void this.loadAiringToday();
      if(action==="tab"&&id!=="airing"&&!this.followDataStarted)void this.loadCalendarData();
    },
    async loadAiringToday(force=false) {
      this.dailyAbort?.abort();const controller=new AbortController();this.dailyAbort=controller;
      const scope=calendarScopeKey();this.dailyLoading=true;this.dailyError="";this.pendingFocus=this.captureFocusDescriptor();this.render();
      try{const series=await TvCalendarSources.airingOn(localDateKey(new Date()),"US",{signal:controller.signal,force});
        if(controller.signal.aborted||this.destroyed||calendarScopeKey()!==scope)return;this.dailySeries=series;
      }catch(_error){if(!controller.signal.aborted&&!this.destroyed)this.dailyError="Airing today could not load. Refresh to try again."}
      finally{if(this.dailyAbort===controller&&!this.destroyed&&!controller.signal.aborted){this.dailyLoading=false;this.pendingFocus=this.captureFocusDescriptor();this.computeCalendarModel();this.render()}}
    },
    loadCalendarData(force=false) {
      if(this.liveTab==="airing"){this.isRefreshing=false;return this.loadAiringToday(force)}
      this.followDataStarted=true;this.forceMovieRefresh=force;
      void this.loadSportsCalendar(force);
      return base.loadCalendarData.call(this);
    },
    async loadMovieCalendar(force=false) {
      this.movieAbort?.abort();const controller=new AbortController();this.movieAbort=controller;
      const scope=calendarScopeKey(),session=AuthManager.sessionGeneration;
      const current=()=>!controller.signal.aborted&&!this.destroyed&&calendarScopeKey()===scope&&AuthManager.sessionGeneration===session;
      const targets=(this.targets||[]).filter(target=>target.contentType==="movie").slice(0,150),items=[];
      this.movieLoading=true;this.movieError="";let failures=0;
      try{
        for(const target of targets){
          if(!current())return;
          try{
            const dates=await MovieCalendarSources.dates(target,"US",{signal:controller.signal,force});
            if(!current())return;
            if(dates)items.push(...calendarMovieItems(target,dates));
          }catch(_error){if(controller.signal.aborted)return;failures++}
          this.movieItems=[...items];this.scheduleCalendarRender();
        }
        if(current()){this.movieItems=items;if(failures)this.movieError="Some movie dates could not load. Refresh to try again."}
      }finally{if(this.movieAbort===controller&&current()){this.movieLoading=false;this.scheduleCalendarRender()}}
    },
    async loadSportsCalendar(force=false) {
      this.sportAbort?.abort();const controller=new AbortController();this.sportAbort=controller;
      const scope=calendarScopeKey(),session=AuthManager.sessionGeneration;
      const current=()=>!controller.signal.aborted&&!this.destroyed&&calendarScopeKey()===scope&&AuthManager.sessionGeneration===session;
      this.sportError="";this.sportLoading=true;
      try{
        let raw=[];const profile=Number(ProfileManager.getActiveProfileId()||1);
        if(!AuthManager.isAuthenticated){try{raw=JSON.parse(localStorage.getItem("roostertv:guest:sports:"+profile)||"[]")}catch{}}
        else{
          const request=new AbortController(),cancel=()=>request.abort();
          controller.signal.addEventListener("abort",cancel,{once:true});
          const timeout=setTimeout(cancel,20_000);
          try{
            const response=await fetch("https://webapp.roostertv.app/api/sports/follows?profile="+profile,{headers:{Authorization:"Bearer "+SessionStore.accessToken},signal:request.signal,credentials:"omit",redirect:"error",cache:"no-store"});
            if(!response.ok)throw new Error("Followed teams unavailable");
            const data=await response.json();raw=Array.isArray(data)?data:data.teams||[];
          }finally{clearTimeout(timeout);controller.signal.removeEventListener("abort",cancel)}
        }
        if(!current())return;
        this.sportTeams=calendarTeams(raw,sportsLeagues);
        const result=await CalendarSportsSources.load(this.sportTeams,{signal:controller.signal,force,onGames:games=>{
          if(!current())return;this.liveGames=games;this.scheduleCalendarRender();
        }});
        if(current()&&result.failures)this.sportError="Some team schedules could not load. Refresh to try again.";
      }catch(_error){if(current())this.sportError="Team schedules could not load. Refresh to try again."}
      finally{if(this.sportAbort===controller&&current()){this.sportLoading=false;this.scheduleCalendarRender()}}
    },
    openCalendarEpisode(key) {
      const item=this.calendarItemsByKey?.[key];
      if(item?.kind!=="game")return base.openCalendarEpisode.call(this,key);
      this.lastEpisodeKey=key;this.selectedDate=item.date;
      Router.navigate("sports",{calendarGame:item.game,calendarReturn:true,calendarScope:calendarScopeKey()});
      return true;
    },
    async onKeyDown(event) {
      const code=Number(event.keyCode||0),focused=this.getFocusedNode();
      if(code===13&&focused&&!this.isSidebarNode(focused)){event.preventDefault?.();this.activateCalendarNode(focused);return}
      if([37,38,39,40].includes(code)&&focused&&!this.isSidebarNode(focused)){
        if(this.viewMode==="month"&&!focused.closest(".calendar-header"))return base.onKeyDown.call(this,event);
        if(!allowDpadRepeat(this,event,{horizontalMs:80,verticalMs:112})){event.preventDefault?.();return}
        event.preventDefault?.();const box=focused.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+box.height/2;
        let best=null,score=Infinity;
        for(const node of this.container.querySelectorAll(".calendar-main .focusable:not(:disabled)")){
          if(node===focused)continue;const rect=node.getBoundingClientRect();if(!rect.width||!rect.height)continue;
          const dx=rect.left+rect.width/2-x,dy=rect.top+rect.height/2-y,main=code===37?-dx:code===39?dx:code===38?-dy:dy,cross=code===37||code===39?Math.abs(dy):Math.abs(dx);
          if(main<=1)continue;const rank=main+cross*3;if(rank<score){score=rank;best=node}
        }
        if(best)this.setCalendarFocus(best);else if(code===37)await this.focusSidebarNode();return;
      }
      return base.onKeyDown.call(this,event);
    },
    cleanup() {this.movieAbort?.abort();this.movieItems=[];this.sportAbort?.abort();this.liveGames=[];this.sportTeams=[];this.dailyAbort?.abort();this.dailySeries=[];this.flatCalendar=[];base.cleanup.call(this)}
  });
}
