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

test('immediate AI response and review labels',async()=>{
  const wait=make(async()=>({data:{status:'answered',answer:'AI'}}));
  assert.equal((await wait({jobId:'id'})).answer,'AI');
  const label=vm.runInNewContext(html.slice(html.indexOf('function reviewLabel('),html.indexOf('function reviewControls('))+';reviewLabel');
  assert.match(label({}),/검수 전/);
  assert.match(label({reviewed_at:1}),/검수 완료/);
  assert.match(label({modified:true,reviewed_at:1}),/수정/);
});
const render=vm.runInNewContext(html.slice(html.indexOf('function answerGraph('),html.indexOf('function revealGeneratedAnswer('))+';renderEvaluationMarkdown');
const diagram=(curve,points=[])=>render('@graph '+JSON.stringify({x:[-2,2],y:[-4,4],curves:[curve],points}));
test('cubic extrema and supported curves render finite SVG geometry',()=>{
  const cubic=diagram(['poly',1,0,-3,0],[[-1,2],[1,-2]]);
  assert.match(cubic,/cx="179" cy="97.5"/);
  assert.match(cubic,/cx="429" cy="222.5"/);
  for(const f of ['exp','ln','abs','sqrt','inv','sin','cos']){
    const svg=diagram([f,1,1,0,0]);
    assert.match(svg,/<svg/);assert.doesNotMatch(svg,/NaN|Infinity/);
  }
  assert.match(diagram(['poly',0]),/M54.00 160.00L54.50 160.00/);
  const inv=diagram(['inv',0.001,1,0.001,0]);
  assert.doesNotMatch(inv,/M304\.00 [\d.]+L304\.50 /);
});
test('rejects executable strings, oversized coefficients and broken records',()=>{
  for(const bad of [diagram(['poly','<script>']),diagram(['cos',1,0,1,2]),diagram(['poly',1e20]),render('@graph {bad}')]){
    assert.match(bad,/data-graph-error/);assert.doesNotMatch(bad,/<script|<svg/);
  }
});

test('health panel collapses on recovery and only lists problems during incidents',async()=>{
  const element=()=>({style:{},append(...nodes){this.children=nodes},replaceChildren(...nodes){this.children=nodes},
    getAttribute(k){return this[k]},setAttribute(k,v){this[k]=v},removeAttribute(k){delete this[k]}});
  const nodes={},document={createElement:element,getElementById:id=>nodes[id]??=element()};
  const rows='netlify database auth edge worker worker_stt queue drive drive_cleanup drive_roundtrip gemini worker_gemini sheets local'.split(' ')
    .map(component=>({component,status:component==='local'?'offline':'operational',checked_at:new Date().toISOString()}));
  const result={data:rows};
  const code=html.slice(html.indexOf('let lastSystemHealthRead='),html.indexOf('function reviewLabel('));
  const {load,toggle}=vm.runInNewContext(code+';({load:()=>loadSystemHealth(true),toggle:toggleHealthList})',
    {document,teacherIsAdmin:true,lastAuthUserId:'admin',authClient:{from:()=>({select:async()=>result})}});
  await load();
  const list=nodes['system-health-list'],button=nodes['health-toggle'];
  assert.equal(nodes['system-health-summary'].textContent,'전체 정상');
  assert.equal(list.hidden,true);
  toggle();await load();assert.equal(list.hidden,false);
  assert.equal(button['aria-expanded'],'true');
  rows[0].status='offline'; rows[1].status='degraded';rows[2].checked_at=null;
  await load();toggle();
  assert.equal(list.hidden,false);assert.equal(button.disabled,true);
  assert.deepEqual(list.children.map(row=>row.children[0].children[0].textContent),['웹사이트','Supabase DB','Supabase Auth']);
  rows[0].status=rows[1].status='operational';rows[2].checked_at=new Date().toISOString();
  await load();assert.equal(list.hidden,true);
  result.error=true;await load();assert.match(nodes['system-health-summary'].textContent,/불러오지/);
});
test('graph legend respects names, unnamed curves and legacy or unsafe labels',()=>{
  const draw=labels=>render('@graph '+JSON.stringify({x:[-2,2],y:[-4,4],
    curves:[['poly',1,0],['poly',0],['poly',1]],labels}));
  const mixed=draw(['P(x)',null,'f′(x)']);
  assert.match(mixed,/P\(x\) = x/);
  assert.match(mixed,/y = 0/);
  assert.match(mixed,/f′\(x\) = 1/);
  assert.match(draw(),/y = x/);
  assert.doesNotMatch(draw(['X']),/X = /);
  assert.doesNotMatch(draw(['<script>',null,null]),/<script>/);
});
test('derived function legends keep the source symbol and composition order',()=>{
  for(const name of ["f'(x)",'f′(x)','P″(x)','f⁻¹(x)','f^-1(x)','f^{-1}(x)','(f∘g)(x)','(g∘f)(x)','g(f(x))']){
    const graph=render('@graph '+JSON.stringify({x:[-1,1],y:[-1,1],curves:[['poly',1,0]],labels:[name]}));
    assert.ok(graph.includes((name.includes('^')?'f⁻¹(x)':name)+' = x'),name);
  }
});
