import {PGlite} from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const db=new PGlite()
await db.exec(`create role anon; create role authenticated; create role service_role;
create table lectures(id uuid primary key,teacher_id uuid,storage_provider text,drive_file_id text,size_bytes bigint,status text);
create table solit_lecture_analysis_jobs(id uuid primary key,lecture_id uuid,status text,attempts int,updated_at timestamptz);
create table lecture_analysis_results(lecture_id uuid,profile jsonb);
create table solit_drive_upload_sessions(lecture_id uuid,teacher_id uuid,drive_folder_id text);
insert into lectures select gen_random_uuid(),gen_random_uuid(),'google_drive',i::text,10,'ready' from generate_series(1,7) i;`)
await db.exec(fs.readFileSync('supabase/migrations/20261225000100_original_cleanup.sql','utf8'))
await db.exec(`update lectures set original_state='retained' where drive_file_id!='1';
update lectures set status='failed' where drive_file_id in ('4','5');
update lectures set storage_provider='supabase' where drive_file_id='6';
insert into solit_lecture_analysis_jobs select gen_random_uuid(),id,case when status='failed' then 'failed' else 'completed' end,3,
  case when drive_file_id='5' then now()-interval '25 hours' else now() end from lectures;
insert into lecture_analysis_results select id,'{"evidence":["keep"]}' from lectures where drive_file_id not in ('3','4','5');
insert into solit_drive_upload_sessions select id,teacher_id,'folder' from lectures;`)
const q=async sql=>(await db.query(sql)).rows
const claim=async (id='null')=>(await q('select * from claim_original_cleanup('+id+')')).map(r=>r.file_id).sort()
assert.deepEqual(await claim("(select j.id from solit_lecture_analysis_jobs j join lectures l on j.lecture_id=l.id where drive_file_id='2')"),['2'])
assert.deepEqual(await claim(),['5','7'])
assert.deepEqual(await claim(),[])
await db.exec("update lectures set original_next_attempt=now()-interval '1 second' where drive_file_id='2'")
assert.deepEqual(await claim(),['2'])
assert.equal((await q("select count(*)::int n from lecture_analysis_results where profile->'evidence'->>0='keep'"))[0].n,4)
// Freeze now() in one transaction, exercising the actual failure RPC.
const migration=fs.readFileSync('supabase/migrations/20261130000400_lecture_auto_analysis.sql','utf8')
await db.exec(migration.slice(migration.indexOf('create or replace function public.fail_lecture_analysis_job'),migration.indexOf('revoke all on function')))
await db.exec(`begin;
alter table solit_lecture_analysis_jobs add locked_by uuid, add locked_until timestamptz,
  add available_at timestamptz, add last_error text;
update solit_lecture_analysis_jobs set status='processing',locked_by=gen_random_uuid()
 where lecture_id=(select id from lectures where drive_file_id='4');
select fail_lecture_analysis_job(id,locked_by,'test') from solit_lecture_analysis_jobs where locked_by is not null;
update solit_lecture_analysis_jobs set updated_at=now()-interval '23:59:59' where status='failed'
 and lecture_id=(select id from lectures where drive_file_id='4');`)
assert.deepEqual(await claim(),[])
await db.exec("update solit_lecture_analysis_jobs set updated_at=updated_at-interval '1 second' where status='failed'")
const {cleanupOriginals}=await import(process.cwd()+'/supabase/functions/_shared/original-cleanup.ts')
const http=globalThis.fetch
const [lecture]=await q("select * from lectures where drive_file_id='4'")
const calls=[]
globalThis.fetch=async (_,init)=>{
  calls.push(init.method)
  return init.method==='GET'?Response.json({id:'4',size:10,ownedByMe:true,mimeType:'video/mp4',
    parents:['folder'],appProperties:{solitLectureId:lecture.id,solitTeacherId:lecture.teacher_id}})
    :new Response(null,{status:204})
}
const service={
  async rpc(){return {data:(await q('select * from claim_original_cleanup(null)')).map(r=>({...r,bytes:Number(r.bytes)}))}},
  from(){return this},update(p){this.patch=p;this.filters=[];return this},
  eq(k,v){this.filters.push([k,v]);return this},select(){return this},
  async maybeSingle(){
    const entries=Object.entries(this.patch)
    const sets=entries.map(([k],i)=>k+'=$'+(i+1)).join(',')
    const where=this.filters.map(([k],i)=>k+'=$'+(entries.length+i+1)).join(' and ')
    return {data:(await db.query('update lectures set '+sets+' where '+where+' returning id',
      [...entries,...this.filters].map(([,v])=>v))).rows[0]}
  }
}
try {assert.equal(await cleanupOriginals(service,async()=>'test'),1)} finally {globalThis.fetch=http}
assert.deepEqual(calls,['GET','DELETE'])
assert.equal((await q("select count(*)::int n from lectures where original_state='deleted' and drive_file_id is null and original_deleted_at is not null"))[0].n,1)
assert.deepEqual(await claim(),[])
await db.exec("commit; set role authenticated")
await assert.rejects(claim())
console.log('Original cleanup eligibility, lease, failed deadline, evidence and permissions passed')
await db.close()
