import assert from 'node:assert/strict';
import test from 'node:test';
import {xtreamProgrammes} from './xtreamGuide.js';
import {readXmltvGuide} from './xmltvGuide.js';

const now=Date.UTC(2026,0,2,16);
test('Xtream retains bounded episode, category and safe programme artwork',()=>{
  const rows=xtreamProgrammes({epg_listings:[{start_timestamp:now/1000,stop_timestamp:now/1000+3600,
    title:Buffer.from('Één').toString('base64'),description:Buffer.from('x'.repeat(9000)).toString('base64'),
    category:'Drama',episode:'S2E5',cover:'https://user:password@example.test/image',icon:'https://example.test/show.jpg'}]},now);
  assert.equal(rows[0].title,'Één');assert.equal(rows[0].description.length,4096);
  assert.equal(rows[0].category,'Drama');assert.equal(rows[0].episode,'S2E5');
  assert.equal(rows[0].poster,'https://example.test/show.jpg');
});
test('XMLTV retains first metadata, CDATA, artwork and zero-based episode numbers',async()=>{
  const xml='<tv><programme channel="one" start="20260102160000 Z" stop="20260102170000 Z">'+
    '<title>First</title><title>Second</title><desc><![CDATA[Één & friends]]></desc><category>Drama</category><category>Ignored</category>'+
    '<episode-num system="xmltv_ns">1.4.</episode-num><icon src="https://example.test/poster.jpg"/></programme></tv>';
  const result=await readXmltvGuide(new Response(xml),()=>true,now);
  const row=result.get('one')[0];assert.equal(row.title,'First');assert.equal(row.description,'Één & friends');
  assert.equal(row.category,'Drama');assert.equal(row.episode,'S2E5');assert.equal(row.poster,'https://example.test/poster.jpg');
});
test('XMLTV bounds text and rejects reversed schedules and unsafe artwork',async()=>{
  const item=(start,stop,body)=>`<programme channel="one" start="${start}" stop="${stop}">${body}</programme>`;
  const xml='<tv>'+item('20260102160000 Z','20260102170000 Z','<title>'+ 't'.repeat(9000)+'</title><desc>'+ 'd'.repeat(20000)+'</desc><episode-num system="xmltv_ns">1.4.</episode-num><episode-num system="onscreen">Chapter 5</episode-num><icon src="javascript:bad"/>')+
    item('20260102170000 Z','20260102160000 Z','<title>Invalid</title>')+'</tv>';
  const guide=await readXmltvGuide(new Response(xml),()=>true,now),row=guide.get('one')[0];
  assert.equal(guide.programCount,1);assert.equal(row.title.length,512);assert.equal(row.description.length,4096);
  assert.equal(row.episode,'Chapter 5');assert.equal(row.poster,'');
});
