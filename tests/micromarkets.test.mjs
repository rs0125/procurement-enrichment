import test from 'node:test';
import assert from 'node:assert/strict';
import geometry from '../src/lib/micromarkets/geometry.cjs';
import { createMicroMarketSweep } from '../src/services/cron/microMarketSweep.mjs';

test('tagging retains dashboard overlap, alternate-name, hole and MultiPolygon rules',()=>{
  const outer=[[0,0],[4,0],[4,4],[0,4],[0,0]],hole=[[1,1],[2,1],[2,2],[1,2],[1,1]];
  const markets=[
    {id:'one',name:'First / Second / First',geometry:{type:'Polygon',coordinates:[outer,hole]}},
    {id:'two',name:'Second',geometry:{type:'Feature',geometry:{type:'MultiPolygon',coordinates:[[outer]]}}},
    {id:'unnamed',name:'',geometry:{type:'Polygon',coordinates:[outer]}},
  ];
  assert.deepEqual(geometry.resolveTags(markets,3,3),['First','Second','unnamed']);
  assert.deepEqual(geometry.resolveTags(markets,1.5,1.5),['Second','unnamed']);
  assert.deepEqual(geometry.resolveTags(markets,9,9),[]);
  assert.deepEqual(geometry.resolveTags(markets,null,3),[]);
});

test('bounded reconciliation resumes its cursor then restarts for later polygon edits',async()=>{
  const seen=[];
  const sweep=createMicroMarketSweep({maxPages:1,repository:{page:async({after})=>{
    seen.push(after);return {scanned:2,updated:1,changes:[{id:1}],nextAfter:after===0?2:null};
  }}});
  assert.equal((await sweep.work({})).status,'PARTIAL');
  assert.equal((await sweep.work({})).status,'SUCCESS');
  assert.equal((await sweep.work({})).status,'PARTIAL');
  assert.deepEqual(seen,[0,2,0]);
});

test('failed pages retry from the same cursor and cancellation prevents writes',async()=>{
  const seen=[];let fail=true;
  const sweep=createMicroMarketSweep({repository:{page:async({after})=>{
    seen.push(after);if(fail){fail=false;throw new Error('database unavailable');}
    return {scanned:0,updated:0,changes:[],nextAfter:null};
  }}});
  await assert.rejects(sweep.work({}));
  await sweep.work({});
  await assert.rejects(sweep.work({signal:AbortSignal.abort()}));
  assert.deepEqual(seen,[0,0]);
});
