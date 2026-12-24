// Port of the owned Android TV com.roostertv.local.StationMatcher rules.
const normalize = value => " " + String(value || "").toUpperCase().replace(/[^A-Z0-9]+/g," ").trim().replace(/SAINT /g,"ST ") + " ";
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
export function localStations(market,channels) {
 const indexed=channels.map((channel,index)=>({channel,index,words:normalize([channel.name,channel.epgId,channel.tvgName,channel.group].filter(Boolean).join(" "))}));
 const cards=[],seen=new Set();
 for(const station of market.stations||[]) {
  const callsign=String(station.callsign||""); if(!callsign.trim())continue;
  const number=String(station.channel||""),network=String(station.network||"");
  const key=[callsign,number,network].join("|");if(seen.has(key))continue;seen.add(key);
  const call=callsign.toUpperCase().replace(/[- ]?(TV|DT|LP|LD|CD)$/,"").trim();
  const city=normalize(String(station.location||"").split(",")[0]).trim();
  const net=normalize(network).trim().replace(/^THE /,"");
  const major=number.split(".")[0],minor=number.split(".")[1]||"";
  const callPattern=call.length>=3?new RegExp(" "+escapePattern(call)+"(?: ?(?:DT|TV|HD|LD|LP|CD))?(?: ?([0-9]{1,2}))? "):null;
  const generic=["","INDEPENDENT","LOCAL STATION","RELIGIOUS","UNKNOWN"].includes(net);
  const networkPattern=generic?null:new RegExp(" "+escapePattern(net)+"(?:[0-9]{1,2})? ");
  const ranked=[];
  for(const feed of indexed) {
   const text=feed.words,hasCity=city.length>=3&&text.includes(" "+city+" ");
   if(!hasCity&&(!callPattern||!text.includes(" "+call)))continue;
   const match=callPattern?.exec(text),hasNetwork=networkPattern?.test(text)===true;
   const hasNumber=major!==""&&(text.includes(" "+major+" ")||text.includes(" "+net+major+" "));
   const exactSub=minor!==""&&(text.includes(" "+major+" "+minor+" ")||text.includes(" "+call+"DT"+minor+" ")||text.includes(" "+call+" DT"+minor+" "));
   const suffix=match?.[1]||"";let score=0;
   if(station.sub&&!exactSub&&!hasNetwork)continue;
   if(!station.sub&&!hasNetwork&&suffix!==""&&suffix!=="1"&&suffix!==major)continue;
   if(match&&exactSub)score=150;
   else if(match&&(hasNetwork||!station.sub))score=110;
   else if(hasCity&&hasNetwork)score=70;
   if(score)ranked.push({...feed,score:score+(hasNetwork?10:0)+(hasNumber?6:0)+(hasCity?4:0)});
  }
  ranked.sort((a,b)=>b.score-a.score||a.index-b.index);
  const hits=ranked.map(row=>row.channel);
  cards.push({key,order:cards.length,hits,number,call:callsign,network,location:[station.location,station.distance].filter(Boolean).join(" · "),title:[network,callsign].filter(Boolean).join("  "),logo:hits.find(channel=>/^https:\/\//i.test(channel.logo||""))?.logo||""});
 }
 return cards.sort((a,b)=>Number(b.hits.length>0)-Number(a.hits.length>0)||a.order-b.order);
}
