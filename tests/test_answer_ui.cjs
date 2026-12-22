const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const html=require('node:fs').readFileSync('website/app.html','utf8');
const source=html.slice(html.indexOf('async function waitForAnswer'),html.indexOf('async function loadRecentQuestions'));
const make=rpc=>vm.runInNewContext(source+';waitForAnswer',{lastAuthUserId:'user',authClient:{rpc},setTimeout:fn=>fn()});
test('async polling tolerates a transient failure without re-submission',async()=>{
  const statuses=[{error:true},{data:{status:'running'}},{data:{status:'answered',answer:'ok'}}];
  const wait=make(async(name,args)=>{
    assert.equal(name,'solit_answer_result');
    assert.equal(args.p_id,'id');
    return statuses.shift();
  });
  assert.equal((await wait({jobId:'id'})).answer,'ok');
  assert.equal(statuses.length,0);
});
test('legacy answers, failed jobs and unavailable results',async()=>{
  const wait=make(async()=>({data:{status:'failed'}}));
  assert.equal((await wait({answer:'legacy'})).answer,'legacy');
  await assert.rejects(wait({jobId:'id'}),/완료하지/);
  await assert.rejects(make(async()=>({data:null}))({jobId:'id'}),/중단/);
});
test('inline app scripts compile',()=>{
  for(const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g))new Function(m[1]);
});
