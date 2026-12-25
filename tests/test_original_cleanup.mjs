import test from 'node:test';
import assert from 'node:assert/strict';
import {eraseOriginal,cleanupOriginals} from '../supabase/functions/_shared/original-cleanup.ts';
const row={lecture_id:'l',teacher_id:'t',file_id:'file',folder_id:'folder',bytes:10};
const meta={id:'file',ownedByMe:true,size:'10',mimeType:'application/pdf',parents:['folder'],
  appProperties:{solitTeacherId:'t',solitLectureId:'l'}};
test('permanent delete only for the matching upload',async()=>{
  const calls=[];
  const state=await eraseOriginal(row,'token',async (url,init)=>{
    calls.push(init.method);
    if(init.method==='GET')return Response.json(meta);
    assert.equal(url,'https://www.googleapis.com/drive/v3/files/file');
    return new Response(null,{status:204});
  });
  assert.deepEqual(calls,['GET','DELETE']);assert.equal(state,'deleted');
});
test('reject wrong ownership, size, location, file, type and app properties',async()=>{
  for(const change of [{ownedByMe:false},{size:11},{parents:[]},{id:'other'},
    {mimeType:'application/vnd.google-apps.folder'},{appProperties:{solitTeacherId:'t',solitLectureId:'other'}},
    {appProperties:{solitTeacherId:'other',solitLectureId:'l'}}]){
    let calls=0;
    await assert.rejects(eraseOriginal(row,'token',async()=>{calls++;return Response.json({...meta,...change})}));
    assert.equal(calls,1);
  }
});
test('missing, transient failure and success produce different persisted states',async t=>{
  for(const [code,state] of [[404,'unconfirmed'],[403,'retry'],[500,'retry'],[204,'deleted']]){
    t.mock.method(globalThis,'fetch',async (_,init)=>init.method==='GET'?Response.json(meta):new Response(null,{status:code}));
    let patch;
    const db={rpc:async()=>({data:[row]}),from(){return this},update(p){patch=p;return this},
      eq(){return this},select(){return this},maybeSingle(){return {data:{id:'l'}}}};
    const run=cleanupOriginals(db,async()=>'token');
    if(code===204)assert.equal(await run,1);else await assert.rejects(run);
    assert.equal(patch.original_state,state);
    assert.equal(!!patch.original_deleted_at,code===204);
    assert.equal(patch.drive_file_id===null,code===204);
    t.mock.restoreAll();
  }
});
test('no eligible job does not access Drive',async()=>{
  assert.equal(await cleanupOriginals({rpc:()=>({data:[]})},()=>assert.fail()),0);
});
