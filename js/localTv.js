import { SessionStore } from "./core/storage/sessionStore.js";
import { ProfileManager } from "./core/profile/profileManager.js";
import { Router } from "./ui/navigation/router.js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./config.js";
import { parseM3u } from "./liveTvParsers.js";
import { localStations } from "./localStations.js";

const returnFocusKey = "playback:local";
const selected = () => Number(ProfileManager.getActiveProfileId() || 1);
const origin = "https://roostertv-app.nolanslab.cc";
const api = SUPABASE_URL+"/functions/v1/livetv-cloud/v1";
export function localSettings(screen) {
  screen.actionMap.set(returnFocusKey, async () => {
    const profile = selected();
    const token = SessionStore.accessToken;
    const current = () => selected() === profile && token === SessionStore.accessToken && Router.getCurrent()==="settings";
    const alert = message => screen.openOptionDialog({title:"Local TV",message,returnFocusKey,options:[{id:"close",label:"Close"}]});
    if (!token) return alert("Sign in to RoosterTV to load your ZIP and stations.");
    async function request(url,zip) {
      if (!current()) throw Error();
      const response = await fetch(url,{method:zip?"PUT":"GET",cache:"no-store",credentials:"omit",redirect:"error",
        headers:{Authorization:"Bearer "+token,...(url.startsWith(api)?{apikey:SUPABASE_ANON_KEY}:{}),
          ...(zip?{"Content-Type":"application/json"}:{})},body:zip?JSON.stringify({zip}):undefined});
      if (!response.ok || !current()) throw Error();
      const data = await response.json();
      if (data.saved===false) throw Error();
      return data;
    }
    async function channels() {
      const setup = await request(api+"/playlists");
      const hidden = new Set(setup.hiddenChannels || []);
      const groups = new Set(setup.hiddenGroups || []);
      const result = [];
      for(const source of setup.playlists || []) {
        if (!source || source.enabled===false || source.importLive===false) continue;
        const base = api+"/catalog?playlistId="+encodeURIComponent(source.id);
        try {
          const list = source.type==="m3u" ? parseM3u((await request(base+"&kind=m3u")).text).channels :
            (await request(base+"&kind=live&action=get_live_streams")).map(c=>({name:c.name,epgId:c.epg_channel_id,
              logo:c.stream_icon,id:String(c.stream_id),groupId:String(c.category_id)}));
          for (const item of list) {
            if (hidden.has(source.id+":"+item.id) || groups.has(item.groupId) || groups.has(item.group)) continue;
            result.push({...item,source:source.id});
          }
        } catch { if (!current()) throw Error(); }
      }
      return result;
    }
    function edit(zip) {
      screen.openTextDialog({title:"Local TV · ZIP code",value:zip||"",placeholder:"Five-digit US ZIP",saveLabel:"Save ZIP",returnFocusKey,
        async onSubmit(value) {
          const dialog=screen.textDialog;
          if (!dialog || dialog.busy) return false;
          if (!/^\d{5}$/.test(value.trim())) {dialog.statusMessage="Enter five digits.";return false;}
          dialog.busy=true;
          try {await show(value.trim(),dialog);}
          catch {dialog.statusMessage="Could not save the ZIP. Please retry.";}
          finally {dialog.busy=false;}
          return false;
        }
      });
    }
    async function play(channel,title) {
      try {
        let url = channel.url;
        if (!url) {
          const result = await request(api+"/stream-ticket?playlistId="+encodeURIComponent(channel.source)+"&kind=live&id="+encodeURIComponent(channel.id)+"&ext=m3u8");
          if (!result.ticket) throw Error();
          url = SUPABASE_URL+"/api/livetv/hls?ticket="+encodeURIComponent(result.ticket);
        }
        if (!current() || !/^https?:\/\//i.test(url)) return false;
        const mimeType = /\.ts(\?|$)/i.test(url)?"video/mp2t":"application/vnd.apple.mpegurl";
        screen.closeOptionDialog();
        await Router.navigate("player",{streamUrl:url,playerTitle:title,itemType:"channel",streamCandidates:[
          {id:"rooster-local-"+Date.now(),url,title,addonName:"Rooster TV",mimeType,sourceType:mimeType}
        ]});
      } catch {if (current()) alert("Could not open this local channel. Try another source.");}
      return false;
    }
    async function show(zip,dialog) {
      const market = await request(origin+"/api/local-channels?profile="+profile,zip);
      if (!market.zip) return edit("");
      const available = await channels().catch(()=>[]);
      if (!current() || (dialog && screen.textDialog!==dialog)) return;
      const rows = localStations(market,available);
      const options = rows.map((row,i)=>({id:String(i),label:row.title,stationLogo:row.logo,
        description:row.hits.length ? row.hits.length+" available · "+row.location : "No matching feed · "+row.location}));
      options.push({id:"edit",label:"Edit ZIP · "+market.zip});
      function choose() {
        screen.openOptionDialog({title:"Local TV · "+market.zip,message:market.area || "",options,returnFocusKey,optionRenderer:"single-choice",
          onSelect(option) {
            if (option.id==="edit") {edit(market.zip);return false;}
            const row = rows[Number(option.id)];
            if(row.hits.length===1) return play(row.hits[0],row.title);
            screen.openOptionDialog({title:row.title,returnFocusKey,
              message:row.hits.length?"Select a channel":"This station is not in your enabled playlists.",
              options:[...row.hits.map((c,i)=>({id:String(i),label:c.name})),{id:"back",label:"Back to stations"}],
              onSelect({id}) {if (id==="back") {choose();return false;}return play(row.hits[Number(id)],row.title);}
            });
            return false;
          }});
      }
      choose();
    }
    try { await show(); }
    catch { if(current()) alert("Could not load your stations. Sign in again or check your connection."); }
  });
}
