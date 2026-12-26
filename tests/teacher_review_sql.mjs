import {PGlite} from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const db=new PGlite()
const uid=n=>'00000000-0000-4000-8000-00000000000'+n
const [u,t,other]=[1,2,3].map(uid)
const admin=uid(4)
const q=async sql=>(await db.query(sql)).rows
const as=async user=>db.exec("reset role; set test.uid='"+user+"';set role authenticated")
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create schema storage; create table storage.objects(bucket_id text,name text);
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated; grant select on storage.objects to authenticated;
insert into storage.objects values ('question-images','${u}/${u}/file.png');
create schema auth;create function auth.uid() returns uuid language sql as $$ select current_setting('test.uid')::uuid $$;
create table profiles(id uuid primary key,is_admin boolean default false);insert into profiles(id) values ('${u}'),('${t}');
insert into profiles values ('${admin}',true);
create table lectures(id uuid primary key,title text,teacher_id uuid);insert into lectures values ('${u}','test','${t}');
create table student_questions(id uuid primary key,student_id uuid,lecture_id uuid,status text check(status in ('submitted','processing','answered','failed')),answer_text text,answered_at timestamptz,question_text text,image_path text);
insert into student_questions values ('${u}','${u}','${u}','submitted',null,null,'Q','${u}/${u}/file.png');
create function claim_teacher_preview_question(uuid,uuid) returns integer language sql as $$ select 1 $$;`)
for(const name of ['20261222000100_answer_jobs','20261223000100_teacher_review'])
 await db.exec(fs.readFileSync('supabase/migrations/'+name+'.sql','utf8'))
await db.exec(fs.readFileSync('supabase/migrations/20261223000200_unreadable_questions.sql','utf8'))
await db.exec('create trigger enforce_free_student_question_limit before insert on student_questions for each row execute function enforce_free_student_question_limit()')
const adminList='select * from solit_admin_reports()'
const myList=`select * from solit_my_answers('${u}') order by step_index`
const teacherList='select * from solit_reviews()'
const generate=async kind=>{
  await db.exec('reset role')
  const preview=kind==='teacher_preview'
  const [{id}]=await q(`insert into solit_answer_jobs(owner_id,lecture_id,question_id,kind,payload)
    values ('${preview?t:u}','${u}',${preview?'null':"'"+u+"'"},'${kind}','{"stepIndex":0,"baseAnswer":"AI"}') returning id`)
  await q("update solit_answer_jobs set status='running' where status='queued'")
  await q("update solit_answer_jobs set status='answered',answer='AI' where status='running'")
  return id
}
const first=await generate('student')
assert.deepEqual(await q('select status,answer_text from student_questions'),[{status:'answered',answer_text:'AI'}])
const help=await generate('student_step_help')
await assert.rejects(generate('student_step_help'))
await generate('teacher_preview')
for(const id of [help,first]){
  const report=`select solit_report('${id}',0,'wrong sign')`
  const edit=`select solit_review_answer('${id}',0,'corrected')`
  await as(u)
  assert.equal((await q(myList)).length,2)
  assert.equal((await q(`select solit_answer_result('${id}') x`))[0].x.answer,'AI')
  await assert.rejects(q(edit))
  await assert.rejects(q('select * from solit_reports'))
  await as(other)
  await assert.rejects(q(report))
  assert.equal((await q(myList)).length,0)
  assert.equal((await q(teacherList)).length,0)
  await as(u)
  await q(report);await q(report)
  assert.equal((await q(adminList)).length,0)
  await as(admin)
  const open=(await q(adminList)).filter(r=>!r.resolved_at)
  assert.equal(open.length,1)
  assert.equal(open[0].reported_answer,'AI')
  assert.equal((await q(teacherList)).length,0)
  assert.equal((await q('select * from storage.objects')).length,0)
  await assert.rejects(q(edit))
  await as(t)
  assert.equal((await q(teacherList))[0].reason,'wrong sign')
  assert.equal((await q('select * from storage.objects')).length,1)
  await q(edit)
  await assert.rejects(q(edit))
  await as(u)
  await assert.rejects(q(report))
  assert.equal((await q(myList)).find(r=>r.review_id===id).modified,true)
  assert.equal((await q(`select solit_answer_result('${id}') x`))[0].x.answer,'corrected')
  await as(admin)
  assert.ok((await q(adminList)).every(r=>r.resolved_at))
}
await as(t)
assert.equal((await q(teacherList)).length,1)
await q(`select solit_review_answer('${first}',1,'corrected')`)
await db.exec("reset role;update solit_answer_jobs set finished_at=now()-interval '2 days';select solit_answer_recovery()")
assert.equal((await q('select answer_text from student_questions'))[0].answer_text,'corrected')
await as(u)
assert.equal((await q(myList)).length,1)
await as(admin)
assert.equal((await q(adminList)).length,2)
await db.exec('reset role')
const submit=n=>q(`insert into student_questions(id,student_id,lecture_id,status,question_text,unreadable)
  values ('${uid(n)}','${u}','${u}','submitted','test',true) returning unreadable`)
assert.equal((await submit(5))[0].unreadable,false)
await submit(6)
await assert.rejects(submit(7),/한도/)
await q(`insert into solit_answer_jobs(owner_id,lecture_id,question_id,kind,payload)
 values ('${u}','${u}','${uid(6)}','student','{}')`)
await q("update solit_answer_jobs set status='running' where status='queued'")
await q("update solit_answer_jobs set status='answered',answer='[문제 판독 불가] 조건 (가)를 다시 촬영해 주세요.' where status='running'")
assert.equal((await q(`select unreadable from student_questions where id='${uid(6)}'`))[0].unreadable,true)
await submit(7)
await assert.rejects(submit(8),/한도/)
await db.exec(fs.readFileSync('supabase/migrations/20261225000300_student_answer_quota.sql','utf8'))
// Historical submitted and unreadable rows must not consume the remaining two slots.
await submit(8)
const queue=n=>q(`insert into solit_answer_jobs(owner_id,lecture_id,question_id,kind,payload)
 values ('${u}','${u}','${uid(n)}','student','{}')`)
await queue(5)
await queue(7)
await assert.rejects(queue(8),{code:'P0303'})
await q("update solit_answer_jobs set status='failed' where status='queued'")
await queue(5)
await queue(8)
await q("update solit_answer_jobs set status='running' where status='queued'")
await q("update solit_answer_jobs set status='answered',answer='OK' where status='running'")
await assert.rejects(queue(7),{code:'P0303'})
await assert.rejects(submit(9),{code:'P0303'})
assert.equal((await q("select count(*)::int n from student_questions where status='answered' and not unreadable"))[0].n,3)
await db.exec(`alter table profiles add role text default 'student';
alter table lectures add folder_name text default 'A';
create table teacher_students(teacher_id uuid,student_id uuid,folder_names text[]);
update profiles set role='teacher' where id in ('${t}','${admin}');
insert into teacher_students values ('${t}','${u}',array['A']),('${admin}','${u}',array['A']);
insert into lectures values ('${admin}','admin course','${admin}','A'),('${other}','hidden','${admin}','B');`)
await db.exec(fs.readFileSync('supabase/migrations/20261226000100_admin_teacher_quota.sql','utf8'))
await as(u)
const mine=async()=> (await q('select solit_my_unlimited_lectures() ids'))[0].ids
assert.deepEqual(await mine(),[admin])
await assert.rejects(q(`select solit_unlimited_lectures_for('${u}')`),{code:'42501'})
await as(other)
assert.deepEqual(await mine(),[])
await db.exec('reset role')
await assert.rejects(submit(9),{code:'P0303'})
await assert.rejects(queue(7),{code:'P0303'})
await db.exec(`update profiles set is_admin=true where id='${t}'`)
await submit(9)
await queue(7)
await db.exec("update teacher_students set folder_names=array['B']")
await assert.rejects(queue(9),{code:'P0303'})
await db.close()
console.log('Post-review, dual reports, restrictions, resolution, retention and supplements passed')
