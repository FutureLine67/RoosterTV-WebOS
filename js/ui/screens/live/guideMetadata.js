export const guideText=(value,limit)=>typeof value==='string'?value.trim().slice(0,limit):'';

export function guideArtwork(...values){
  for(const value of values){
    const text=guideText(value,2049);if(!text||text.length>2048)continue;
    try{const url=new URL(text);if(['http:','https:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password)return text;}catch{/* Invalid provider artwork. */}
  }
  return '';
}

export function guideEpisode(value,system='onscreen'){
  const text=guideText(value,80);
  if(system==='onscreen')return text;
  if(system!=='xmltv_ns')return '';
  const parts=text.split('.');
  const number=part=>/^\d+(?:\s*\/\s*\d+)?$/.test((part||'').trim())?Number(part.split('/')[0])+1:0;
  const season=number(parts[0]),episode=number(parts[1]);
  return season>0&&season<=100000&&episode>0&&episode<=100000?`S${season}E${episode}`:'';
}
