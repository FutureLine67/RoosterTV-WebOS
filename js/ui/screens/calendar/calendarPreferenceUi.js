import {CalendarPreferences} from "../../../core/calendar/calendarPreferences.js";
import {CalendarRepository} from "../../../data/repository/calendarRepository.js";
import {calendarPrivateItem} from "../../../data/repository/calendarSeen.js";
import {decodeCalendarPreferences} from "../../../core/calendar/calendarPreferencesModel.js";
import {calendarScopeKey} from "../../../core/calendar/calendarScope.js";
import {liveCalendarPage} from "../../../core/calendar/liveCalendarModel.js";
import {calendarItemKey} from "../../../core/calendar/calendarDays.js";
import {localDateKey} from "../../../core/util/episodeReleaseDate.js";
import {ScreenUtils} from "../../navigation/screen.js";
import {escapeHtml as E,escapeAttribute as A} from "../home/homeUtils.js";

const button=(id,label,disabled=false)=>`<button type="button" class="focusable calendar-preference-action" data-calendar-pref="${A(id)}" ${disabled?"disabled":""}>${E(label)}</button>`;

export function withCalendarPreferences(base) {
  return {...base,
    async mount(params,context) {
      this.calendarPreferences=decodeCalendarPreferences();this.preferencesLoaded=false;this.preferencesError="";
      this.preferencesBusy=false;this.preferenceDialog=null;this.preferenceTarget=null;this.hiddenPage=0;
      this.preferencesAbort?.abort();this.preferencesAbort=new AbortController();this.preferencesScope=calendarScopeKey();
      await base.mount.call(this,params,context);
      if(this.preferencesCurrent())void this.loadCalendarPreferences();
    },
    preferencesCurrent(controller=this.preferencesAbort) {return controller===this.preferencesAbort&&!this.destroyed&&!controller?.signal.aborted&&this.preferencesScope===calendarScopeKey()},
    async loadCalendarPreferences() {
      const controller=this.preferencesAbort;
      this.preferencesError="";
      try {
        const state=await CalendarPreferences.load({signal:controller.signal});
        if(!this.preferencesCurrent(controller))return;
        this.calendarPreferences=state;this.preferencesLoaded=true;this.computeCalendarModel();this.render();
      } catch(_error) {
        if(this.preferencesCurrent(controller)){this.preferencesError="Calendar preferences could not load. Try again.";this.render()}
      }
    },
    computeCalendarModel() {
      base.computeCalendarModel.call(this);
      const hidden=new Set((this.calendarPreferences?.hidden||[]).map(row=>row.id));
      const seen=CalendarRepository.getSeenEpisodeMap(),siblings=CalendarRepository.getSiblings();
      this.allDays=(this.allDays||[]).map(day=>({...day,items:day.items.filter(item=>!hidden.has(item.contentId))
        .map(item=>calendarPrivateItem(item,seen,siblings,this.calendarPreferences?.hideSpoilers!==false))
        .filter(item=>!(this.liveTab==="recent"&&this.calendarPreferences?.hideWatched&&item.watched))})).filter(day=>day.items.length);
      this.agendaDays=this.allDays;this.daysByDate=new Map(this.allDays.map(day=>[localDateKey(day.date),day]));
      this.flatCalendar=this.allDays.flatMap(day=>day.items);this.calendarItemsByKey={};
      for(const item of this.flatCalendar)this.calendarItemsByKey[calendarItemKey(item)]=item;
      this.livePageModel=liveCalendarPage(this.allDays,this.livePage);
      if(this.liveTab!=="following")this.livePage=this.livePageModel.page;
    },
    liveFollowingTargets() {
      const hidden=new Set((this.calendarPreferences?.hidden||[]).map(row=>row.id));
      return base.liveFollowingTargets.call(this).filter(target=>!hidden.has(target.contentId));
    },
    setCalendarFocus(node) {
      this.rememberCalendarPreferenceTarget(node);
      const result=base.setCalendarFocus.call(this,node);
      if(node?.dataset.calendarPref)node.scrollIntoView({block:"nearest",inline:"nearest"});
      return result;
    },
    handleCalendarFocusIn(event) {
      this.rememberCalendarPreferenceTarget(event.target?.closest?.(".focusable"));
      return base.handleCalendarFocusIn.call(this,event);
    },
    rememberCalendarPreferenceTarget(node) {
      const item=this.calendarItemsByKey?.[node?.dataset?.calendarKey];
      const follow=node?.dataset?.liveCalendar?.startsWith("follow:")?this.liveFollowingTargets().find(target=>"follow:"+target.contentId===node.dataset.liveCalendar):null;
      const target=follow||item;
      if(target)this.preferenceTarget=(target.contentType==="airing"||!target.channelKey)&&target.contentType!=="game"&&target.kind!=="game"?target:null;
    },
    render() {
      const focused=this.container?.querySelector("[data-calendar-pref].focused")?.dataset.calendarPref;
      if(!this.autoFocusPending&&!this.pendingFocus&&!this.preferenceDialog)this.pendingFocus=this.captureFocusDescriptor();
      base.render.call(this);
      if(!this.container||this.destroyed)return;
      this.container.querySelector(".calendar-live-kinds")?.insertAdjacentHTML("beforeend",'<button type="button" class="focusable calendar-live-control" data-live-calendar="calendar-options">Options</button>');
      if(this.preferenceDialog){
        this.container.insertAdjacentHTML("beforeend",this.renderCalendarPreferenceDialog());
        const nodes=[...this.container.querySelectorAll("[data-calendar-pref]:not(:disabled)")];
        const selected=nodes.find(node=>node.dataset.calendarPref===focused)||nodes[0];
        if(selected)this.setCalendarFocus(selected);
      }
      ScreenUtils.indexFocusables(this.container);
    },
    renderCalendarPreferenceDialog() {
      let title="Calendar options",content="";
      if(!this.preferencesLoaded){content=`<p>${E(this.preferencesError||"Loading Calendar preferences…")}</p>${this.preferencesError?button("retry","Try again"):""}`}
      else if(this.preferenceDialog==="hidden"){
        title="Hidden from Calendar";
        const rows=this.calendarPreferences.hidden,pages=Math.max(1,Math.ceil(rows.length/20));
        this.hiddenPage=Math.max(0,Math.min(this.hiddenPage,pages-1));
        content=rows.slice(this.hiddenPage*20,(this.hiddenPage+1)*20).map((row,index)=>button("unhide:"+(this.hiddenPage*20+index),"Unhide · "+(row.name||row.id),this.preferencesBusy)).join("")||"<p>No hidden shows or movies.</p>";
        if(this.hiddenPage>0)content+=button("hiddenPrevious","Previous");
        if(this.hiddenPage+1<pages)content+=button("hiddenNext","More hidden items");
        content+=button("options","Calendar options");
      }else{
        const target=this.preferenceTarget;
        if(target){
          const id=target.contentId||target.id;
          const followed=this.calendarPreferences.follows.some(row=>row.id===id);
          content=`<p>${E(target.name||id)}</p>`;
          if(target.contentType==="airing") {
            if(followed)content+=button("removeAiring","Remove from Calendar",this.preferencesBusy);
          } else content+=button("bell",followed?"Remove bell":"Ring bell",this.preferencesBusy)+button("hide","Hide from Calendar",this.preferencesBusy);
        }
        content+=button("hidden","Hidden shows and movies · "+this.calendarPreferences.hidden.length,this.preferencesBusy);
        content+=button("hideSpoilers","Hide spoilers · "+(this.calendarPreferences.hideSpoilers?"On":"Off"),this.preferencesBusy);
        content+=button("hideWatched","Unwatched only · "+(this.calendarPreferences.hideWatched?"On":"Off"),this.preferencesBusy);
      }
      if(this.preferencesLoaded&&this.preferencesError)content+=`<p role="alert">${E(this.preferencesError)}</p>`;
      if(this.preferencesBusy)content+='<p role="status">Saving…</p>';
      return `<section class="calendar-preference-overlay"><div class="calendar-preference-dialog" role="dialog" aria-modal="true" aria-label="${A(title)}"><h2>${E(title)}</h2>${content}${button("close","Close")}</div></section>`;
    },
    openCalendarPreferences() {
      this.preferencePending=null;
      this.preferenceRestore=this.captureFocusDescriptor();this.preferenceDialog="options";this.render();
    },
    closeCalendarPreferences() {
      this.preferenceDialog=null;this.render();
      if(!this.applyFocusDescriptor(this.preferenceRestore))this.focusMainNode();
    },
    consumeBackRequest() {
      if(this.preferenceDialog){this.closeCalendarPreferences();return true}
      return base.consumeBackRequest?.call(this)||false;
    },
    async calendarPreferenceAction(value) {
      if(value==="close"){this.closeCalendarPreferences();return}
      if(value==="retry"){void this.loadCalendarPreferences();return}
      if(value==="options"){this.preferenceDialog="options";this.render();return}
      if(value==="hidden"){this.preferenceDialog="hidden";this.hiddenPage=0;this.render();return}
      if(value==="hiddenPrevious"||value==="hiddenNext"){this.hiddenPage+=value==="hiddenNext"?1:-1;this.render();return}
      if(this.preferencesBusy||!this.preferencesLoaded)return;
      const row=value.startsWith("unhide:")?this.calendarPreferences.hidden[Number(value.slice(7))]:null;
      const flag=value==="hideSpoilers"||value==="hideWatched";
      const action=flag?{type:value,value:!this.calendarPreferences[value]}:row?{type:"unhide",target:row}:value==="bell"?{type:"toggleFollow",target:this.preferenceTarget}:value==="hide"?{type:"hide",target:this.preferenceTarget}:value==="removeAiring"?{type:"removeAiring",target:this.preferenceTarget}:null;
      if(!action)return;
      const controller=this.preferencesAbort;
      this.preferencesBusy=true;this.preferencesError="";this.render();
      try{
        const state=await CalendarPreferences.change(action,{signal:controller.signal});
        if(!this.preferencesCurrent(controller))return;
        this.calendarPreferences=state;
        if(value==="removeAiring") {
          const id=action.target.contentId||action.target.id;
          this.liveAirings=(this.liveAirings||[]).filter(airing=>airing.id!==id);
        }
        this.computeCalendarModel();
        if(value==="hide")this.preferenceDialog="hidden";
        if(!flag)void this.loadCalendarData();
      }catch(_error){if(this.preferencesCurrent(controller))this.preferencesError="Could not save Calendar preferences. Try again."}
      finally{if(this.preferencesCurrent(controller)){this.preferencesBusy=false;this.render()}}
    },
    activateCalendarNode(node) {
      if(node?.dataset.calendarPref){void this.calendarPreferenceAction(node.dataset.calendarPref);return}
      if(node?.dataset.liveCalendar==="calendar-options"){this.openCalendarPreferences();return}
      return base.activateCalendarNode.call(this,node);
    },
    async onKeyDown(event) {
      const code=Number(event.keyCode||0);
      if(this.preferenceDialog){
        event.preventDefault?.();
        if([8,27,461,10009].includes(code)){this.closeCalendarPreferences();return}
        const nodes=[...this.container.querySelectorAll("[data-calendar-pref]:not(:disabled)")],current=this.getFocusedNode();
        if(code===13){this.activateCalendarNode(current);return}
        if([37,38,39,40].includes(code)){
          const index=nodes.indexOf(current),delta=code===37||code===38?-1:1;
          const node=nodes[Math.max(0,Math.min(nodes.length-1,index+delta))];if(node)this.setCalendarFocus(node);
        }
        return;
      }
      if(code===457||code===10135){event.preventDefault?.();this.openCalendarPreferences();return}
      const node=this.getFocusedNode();
      if(code===13&&(node?.dataset.calendarKey||node?.dataset.liveCalendar?.startsWith("follow:"))){
        this.rememberCalendarPreferenceTarget(node);
        if(this.preferenceTarget){
          event.preventDefault?.();
          if(!event.repeat)this.preferencePending={focus:this.captureFocusDescriptor(),scope:calendarScopeKey()};
          return;
        }
      }
      if([37,38,39,40].includes(code))this.preferencePending=null;
      return base.onKeyDown.call(this,event);
    },
    onKeyUp(event) {
      if(Number(event.keyCode||0)===13&&this.preferencePending){
        const pending=this.preferencePending;this.preferencePending=null;event.preventDefault?.();
        if(pending.scope!==calendarScopeKey()||JSON.stringify(pending.focus)!==JSON.stringify(this.captureFocusDescriptor()))return;
        if(Number(event.keyDownDurationMs)>=550)this.openCalendarPreferences();
        else this.activateCalendarNode(this.getFocusedNode());
        return;
      }
      return base.onKeyUp?.call(this,event);
    },
    cleanup() {this.preferencesAbort?.abort();this.preferencePending=null;this.preferenceDialog=null;this.preferenceTarget=null;base.cleanup.call(this)}
  };
}
