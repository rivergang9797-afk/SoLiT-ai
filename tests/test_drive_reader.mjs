import test from 'node:test';
import assert from 'node:assert/strict';
import {driveReader,cleanupReaders} from '../supabase/functions/_shared/drive-reader.ts';
const lecture = {id:'lecture',teacher_id:'teacher',size_bytes:123,drive_file_id:'file'};
const email = 'reader@test.iam.gserviceaccount.com';
const meta = {size:'123',appProperties:{solitLectureId:'lecture',solitTeacherId:'teacher'},permissions:[]};
const reader = {id:'permission',type:'user',role:'reader',emailAddress:email};
test('reject mismatched metadata and existing permanent access',async t=>{
  const responses = [{...meta,appProperties:{}},{...meta,permissions:[reader]}];
  const f=t.mock.method(globalThis,'fetch',async()=>Response.json(responses.shift()));
  for(let i=0;i<2;i++) await assert.rejects(driveReader('token',lecture,email,false,registry(),'job'));
  assert.equal(f.mock.callCount(),2);
});
import {readerConfig} from '../supabase/functions/_shared/drive-reader.ts';
test('differentiate reader setup errors',()=>{
  assert.throws(()=>readerConfig(undefined,email), /reader_secret_missing/);
  assert.throws(()=>readerConfig('invalid',email), /reader_secret_invalid/);
  assert.throws(()=>readerConfig(email,'different'), /reader_email_mismatch/);
  assert.equal(readerConfig(email,email),email);
});
test('permission error excludes raw Google message',async t=>{
  const replies=[Response.json(meta),Response.json({error:{message:'expiration user private',
    errors:[{reason:'invalidSharingRequest'}]}},{status:403})];
  t.mock.method(globalThis,'fetch',async()=>replies.shift());
  await assert.rejects(driveReader('token',lecture,email,false,registry(),'job'),
    {message:'grant_403_invalidSharingRequest_expiration'});
});

function registry() {
  return {
    async reserve(file_id,owner_key,reader_email){
      this.row={file_id,owner_key,reader_email};
      return this.row;
    },
    async save(g,id){g.permission_id=id;},
    async lookup(file,owner){return this.row?.owner_key===owner?this.row:null;},
    async claim(){return true;},
    async finish(){delete this.row;},
    async due(){return this.row?[this.row]:[];},
  };
}
test('record before sharing, release only for owner, no Google expiration',async t=>{
  const store=registry();
  const responses=[meta,reader,{...meta,permissions:[reader]},{}];
  const f=t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(opts.method==='POST'){
      assert.equal(store.row.reader_email,email);
      assert.deepEqual(JSON.parse(opts.body),{type:'user',role:'reader',emailAddress:email});
      assert.match(url,/sendNotificationEmail=false/);
    }
    return Response.json(responses.shift());
  });
  await driveReader('token',lecture,email,false,store,'job');
  await driveReader('token',lecture,email,true,store,'other');
  assert.equal(store.row.permission_id,reader.id);
  await driveReader('token',lecture,email,true,store,'job');
  assert.equal(f.mock.calls[3].arguments[1].method,'DELETE');
  assert.equal(store.row,undefined);
});
test('no share when registry fails',async t=>{
  const f=t.mock.method(globalThis,'fetch',async()=>Response.json(meta));
  await assert.rejects(driveReader('token',lecture,email,false,{reserve:async()=>{throw Error()}},'job'));
  assert.equal(f.mock.callCount(),1);
});
test('sweep interrupted grant and retry failed delete',async t=>{
  const store=registry();
  const file={...meta,permissions:[reader]};
  const replies=[Response.json(meta),null,Response.json(file),Response.json({}, {status:503}),
                 Response.json(file),Response.json({})];
  t.mock.method(globalThis,'fetch',async()=>{
    const r=replies.shift();
    if(!r)throw Error('lost response');
    return r;
  });
  await assert.rejects(driveReader('token',lecture,email,false,store,'job'));
  await assert.rejects(cleanupReaders('token',store));
  assert.ok(store.row);
  assert.equal(await cleanupReaders('token',store),1);
  assert.equal(store.row,undefined);
});
test('leave changed role untouched',async t=>{
  const store=registry();
  await store.reserve('file','job',email);
  const f=t.mock.method(globalThis,'fetch',async()=>Response.json({permissions:[{...reader,role:'writer'}]}));
  await assert.rejects(cleanupReaders('token',store));
  assert.equal(f.mock.callCount(),1);
  assert.ok(store.row);
});
