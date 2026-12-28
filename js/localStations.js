export function localStations(market,channels) {
  const indexed = channels.map(c=>({c,label:((c.name||"")+" "+(c.epgId||"")).toUpperCase().replace(/[^A-Z0-9]+/g," ")}));
  const cards=[];
  for (const station of market.stations||[]) {
    const call=(station.callsign||"").toUpperCase().split("-")[0];
    const city=(station.location||"").toUpperCase().split(",")[0].replace(/[^A-Z0-9]+/g," ");
    for(const feed of [station,...(station.subchannels||[]).filter(s=>s.network!==station.network)]) {
      const net=(feed.network||"").toUpperCase().replace(/[^A-Z0-9]+/g," ");
      const hits=indexed.filter(({label})=>{
        const exact=call.length>=3 && (" "+label+" ").includes(" "+call+" ");
        return (exact && feed===station) || (net.length>=2 && (" "+label+" ").includes(" "+net+" ") &&
          (exact || (city.length>2 && label.includes(city))));
      }).map(row=>row.c);
      cards.push({hits,location:station.location||"",title:[feed.channel,station.callsign,feed.network].filter(Boolean).join(" · "),
        logo:hits.find(c=>/^https:\/\//i.test(c.logo||""))?.logo || ""});
    }
  }
  return cards.sort((a,b)=>b.hits.length-a.hits.length);
}
