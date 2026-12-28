import {GuideDisplayPreferences} from '../../../core/profile/guideDisplayPreferences.js';
import {guideDisplayFields,displayScope} from '../../../core/profile/guideDisplayModel.js';
import {AuthManager} from '../../../core/auth/authManager.js';
import {ProfileManager} from '../../../core/profile/profileManager.js';
const parts={channel:'Channel name & logo',tags:'Tags',title:'Show title',time:'Start – end time',left:'Time left',category:'Category',progress:'Progress bar',description:'Description'};
const backgrounds=[['auto','Match Theme'],['onyx','Onyx'],['original','Original'],['arctic','Arctic Blue'],['emerald','Emerald'],['rose','Rose Gold'],['copper','Copper'],['graphite','Graphite']];
const normalize=value=>value==='midnight'?'arctic':value==='red'?'rose':backgrounds.some(([key])=>key===value)?value:'auto';
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const LiveGuideDisplay={
  displayValue(key){return this.state?.guideDisplay?.values[key]??guideDisplayFields[key].initial;},
  displayPart(key){return !this.displayValue('guide_info_hidden').split(',').map(value=>value.trim()).includes(key);},
  displayOwner(state){return this.state===state&&state.session===AuthManager.sessionGeneration&&String(state.profile)===String(ProfileManager.getActiveProfileId());},
  async loadGuideDisplay(){
    const state=this.state,controller=this.displayController=new AbortController();
    try{const result=await GuideDisplayPreferences.load({signal:controller.signal});if(!this.displayOwner(state))return;state.guideDisplay=result;if(!result.values.show_preview)this.stopGuidePreview();state.displayLoaded=true;state.displayError='';this.renderContent();}
    catch(error){if(this.displayOwner(state)&&!controller.signal.aborted){state.displayError=error.message;this.renderContent();}}
  },
  guideTime(date){return date.toLocaleTimeString('en-US',{hour:this.displayValue('clock_24h')?'2-digit':'numeric',minute:'2-digit',hour12:!this.displayValue('clock_24h')});},
  paintGuideDisplay(){
    const root=this.container;if(!root||!this.state)return;
    root.classList.toggle('guide-display-small',this.displayValue('small_header'));
    root.classList.toggle('guide-display-no-info',!this.displayValue('show_program_details'));
    root.classList.toggle('guide-display-no-preview',!this.displayValue('show_preview'));
    root.dataset.guideBackdrop=normalize(this.displayValue('guide_backdrop'));
    const dark=this.displayValue('guide_info_background'),surface=dark==='solid'?.94:dark==='standard'?.5:.66;
    root.style.setProperty('--guide-surface',`rgba(14,14,18,${surface})`);
    root.style.setProperty('--guide-raised',`rgba(38,38,42,${dark==='solid'?.96:dark==='standard'?.58:.72})`);
    root.style.setProperty('--guide-info',`rgba(14,14,18,${dark==='solid'?.97:dark==='darker'?.86:.66})`);
  },
  renderDisplayPanel(){
    const state=this.state,manager=this.container.querySelector('#live-tv-manager');if(!manager||!state)return;
    const focused=manager.contains(document.activeElement)?document.activeElement.dataset.displayId:null;
    const disabled=!state.displayLoaded||state.displaySaving?' disabled':'';
    const button=(id,label)=>`<button type="button" class="live-tv-button" data-live-action="display-change" data-display-id="${id}"${disabled}>${escape(label)}</button>`;
    let content='';
    if(state.displaySharing){
      for(const [key,{label}] of Object.entries(guideDisplayFields)){
        const scope=displayScope(key,state.profile,state.guideDisplay?.policy||{});
        content+=`<h3>${label}</h3>`+button('scope:'+key,scope.all?'All profiles':'This profile')+button('sync:'+key,'Sync to other devices: '+(scope.sync?'On':'Off'));
      }
    }else{
      for(const [key,{label,initial}] of Object.entries(guideDisplayFields)){
        if(typeof initial==='boolean')content+=button('value:'+key,label+': '+(this.displayValue(key)?'On':'Off'));
      }
      content+='<h3>Info panel parts</h3>';
      for(const [key,label] of Object.entries(parts))content+=button('part:'+key,label+': '+(this.displayPart(key)?'On':'Off'));
      content+=button('value:guide_info_background','Guide darkness: '+({standard:'Lightest',darker:'Standard',solid:'Darkest'}[this.displayValue('guide_info_background')]||'Standard'));
      content+=button('value:guide_backdrop','Background color: '+backgrounds.find(([key])=>key===normalize(this.displayValue('guide_backdrop')))[1]);
    }
    manager.hidden=false;
    manager.innerHTML=`<section class="live-tv-manager-panel guide-display-panel" role="dialog" aria-label="Guide display"><h2>${state.displaySharing?'Guide sharing':'Guide display'}</h2>
      <p role="status">${escape(state.displayError||(state.displaySaving?'Saving…':state.displayLoaded?'':'Loading…'))}</p>
      ${state.displayError&&!state.displayLoaded?'<button class="live-tv-button" data-live-action="display-retry">Try again</button>':''}
      <button class="live-tv-button" data-live-action="display-close">Back</button>
      <button class="live-tv-button" data-live-action="display-sharing">${state.displaySharing?'Display controls':'Sharing'}</button>${content}</section>`;
    (Array.from(manager.querySelectorAll('[data-display-id]')).find(node=>node.dataset.displayId===focused&&!node.disabled)||manager.querySelector('[data-live-action="display-close"]'))?.focus();
  },
  async displayAction(action,button){
    const state=this.state;if(!state)return;
    if(action==='display-open'){state.displayOpen=true;state.displaySharing=false;this.renderContent();return;}
    if(action==='display-close'){state.displayOpen=false;this.renderContent();this.container.querySelector('[data-live-action="display-open"]')?.focus();return;}
    if(action==='display-sharing'){state.displaySharing=!state.displaySharing;this.renderDisplayPanel();return;}
    if(action==='display-retry'){await this.loadGuideDisplay();return;}
    if(!state.displayLoaded||state.displaySaving)return;
    const [kind,key]=button.dataset.displayId.split(':'),change={field:key};
    if(kind==='part'){
      const hidden=new Set(this.displayValue('guide_info_hidden').split(',').map(value=>value.trim()).filter(Boolean));
      if(hidden.has(key))hidden.delete(key);else hidden.add(key);change.field='guide_info_hidden';change.value=[...hidden].sort().join(',');
    }else if(kind==='scope')change.all=!displayScope(key,state.profile,state.guideDisplay.policy).all;
    else if(kind==='sync')change.sync=!displayScope(key,state.profile,state.guideDisplay.policy).sync;
    else if(key==='guide_info_background'){const values=['standard','darker','solid'];change.value=values[(values.indexOf(this.displayValue(key))+1)%3];}
    else if(key==='guide_backdrop'){const index=backgrounds.findIndex(([value])=>value===normalize(this.displayValue(key)));change.value=backgrounds[(index+1)%backgrounds.length][0];}
    else change.value=!this.displayValue(key);
    state.displaySaving=true;state.displayError='';
    const focus=button.dataset.displayId;this.renderDisplayPanel();
    try{
      const result=await GuideDisplayPreferences.change(change,{signal:this.displayController?.signal});
      if(!this.displayOwner(state))return;state.guideDisplay=result;
      if(!result.values.show_preview)this.stopGuidePreview();
    }catch(error){if(this.displayOwner(state)&&!this.displayController?.signal.aborted)state.displayError=error.message;}
    finally{if(this.displayOwner(state)){state.displaySaving=false;this.renderContent();Array.from(this.container.querySelectorAll('[data-display-id]')).find(node=>node.dataset.displayId===focus)?.focus();}}
  }
};
