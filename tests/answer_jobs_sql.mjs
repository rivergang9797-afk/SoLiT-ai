import {PGlite} from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const db=new PGlite()
const u='00000000-0000-4000-8000-000000000001'
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create schema auth;create function auth.uid() returns uuid language sql as $$ select current_setting('test.uid')::uuid $$;
set test.uid='${u}';
create table profiles(id uuid primary key);insert into profiles values ('${u}');
create table lectures(id uuid primary key);insert into lectures values ('${u}');
create table student_questions(id uuid primary key,student_id uuid,lecture_id uuid,status text,answer_text text,answered_at timestamptz);
insert into student_questions values ('${u}','${u}','${u}','submitted');
create function claim_teacher_preview_question(uuid,uuid) returns integer language sql as $$ select 1 $$;`)
await db.exec(fs.readFileSync('supabase/migrations/20261222000100_answer_jobs.sql','utf8'))
const q=async sql=>(await db.query(sql)).rows
const insert=`insert into solit_answer_jobs(owner_id,lecture_id,question_id,kind,payload) values ('${u}','${u}','${u}','student','{}') returning id`
const status=async expected=>assert.equal((await q('select status from student_questions'))[0].status,expected)
const [{id}]=await q(insert)
await status('processing')
await assert.rejects(q(insert))
const claim="update solit_answer_jobs set status='running' where status='queued' returning id"
assert.equal((await q(claim)).length,1)
assert.equal((await q(claim)).length,0)
await q("update solit_answer_jobs set status='answered',answer='hello'")
await status('answered')
assert.equal((await q('select payload from solit_answer_jobs'))[0].payload,null)
await db.exec("set role authenticated")
await assert.rejects(q('select * from solit_answer_jobs'))
const read=async()=> (await q(`select solit_answer_result('${id}') as x`))[0].x
assert.deepEqual(await read(),{status:'answered',answer:'hello'})
await db.exec("set test.uid='00000000-0000-4000-8000-000000000002'")
assert.equal(await read(),null)
await db.exec("reset role; update student_questions set status='failed'")
await q(insert)
await q("update solit_answer_jobs set created_at=now()-interval '1 minute' where status='queued'")
assert.equal((await q('select * from solit_answer_recovery()')).length,1)
await q(claim)
await q("update solit_answer_jobs set started_at=now()-interval '12 minutes' where status='running'")
await q("select * from solit_answer_recovery()")
await status('failed')
await q(insert)
await status('processing')
await q("delete from lectures")
await status('failed')
console.log('SQL admission, duplicate, completion, owner isolation, stale recovery, retry passed')
await db.close()
