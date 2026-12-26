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
  const rows='netlify database auth edge worker worker_stt queue drive drive_cleanup original_cleanup drive_roundtrip openai worker_gemini sheets local'.split(' ')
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
  assert.doesNotMatch(mixed,/━/);
  assert.match(mixed,/<figcaption[^>]*overflow-x:auto;overflow-y:hidden/);
  assert.doesNotMatch(mixed,/<div[^>]*overflow-x:auto/);
  assert.match(mixed,/P\(x\) = x/);
  assert.match(mixed,/y = 0/);
  assert.match(mixed,/f'\(x\) = 1/);
  assert.match(draw(),/y = x/);
  assert.doesNotMatch(draw(['X']),/X = /);
  assert.doesNotMatch(draw(['<script>',null,null]),/<script>/);
});
test('derived function legends keep the source symbol and composition order',()=>{
  for(const name of ["f'(x)",'f′(x)','P″(x)','f⁻¹(x)','f^-1(x)','f^{-1}(x)','(f∘g)(x)','(g∘f)(x)','g(f(x))']){
    const graph=render('@graph '+JSON.stringify({x:[-1,1],y:[-1,1],curves:[['poly',1,0]],labels:[name]}));
    assert.ok(graph.includes(name.replace(/⁻¹|\^-1/g,'^{-1}').replace(/′/g,"'").replace(/″/g,"''").replace(/∘/g,'\\circ ')+' = x'),name);
  }
});
test('problem 009 keeps factored form and integer ticks without changing curve geometry',()=>{
  const data={x:[-5,6],y:[-5,15],curves:[['poly',1/3,-1/3,-16/3,16/3],['poly',12]],
    labels:['g(x)',null],points:[[-2,12],[5,12]]};
  const plot=formulas=>render('@graph '+JSON.stringify({...data,formulas}));
  const rhs='\\frac{1}{3}(x-1)(x-4)(x+4)';
  const svg=plot([rhs,'12']);
  assert.ok(svg.includes('\\(g(x) = '+rhs+'\\)'));
  assert.ok(svg.includes('\\(y = 12\\)'));
  assert.deepEqual([...svg.matchAll(/y="306" text-anchor="middle">([^<]+)/g)].map(m=>Number(m[1])),[-5,-4,-3,-2,-1,0,1,2,3,4,5,6]);
  const old=plot();
  assert.equal(svg.split('<figcaption')[0],old.split('<figcaption')[0]);
  assert.ok(old.includes('\\frac{1}{3}x^{3}'));
  assert.ok(!old.includes('0.333333'));
  for(const invalid of ['x+3','\\href{url}{text}','<img>','\\frac{1}{0}','{x','\\sqrt{-1}'])
    assert.equal(plot([invalid,null]),old);
});
test('graph prompt example parses and renders with MathJax delimiters',()=>{
  const src=require('node:fs').readFileSync('supabase/functions/answer-student-question/index.ts','utf8');
  const line=src.split('\n').find(v=>v.startsWith('@graph {')&&v.includes('formulas'));
  assert.ok(render(line).includes('\\(P(x) = \\frac{1}{2}(x-2)(x+2)\\)'));
});
test('symbolic comparison sketches use contact order without a solved coordinate',()=>{
  const sketch=roots=>render('@graph '+JSON.stringify({mode:'roots',lhs:'g(x)',baseline:'g(-2)',sign:1,roots}));
  const label=sketch([['-2',2],['a',1]]);
  assert.match(label,/실제 축척 아님/);
  assert.match(label,/x = a/);
  assert.match(label,/2중근/);
  const ys=[...label.matchAll(/[ML][0-9]+\.[0-9]+ ([0-9]+\.[0-9]+)/g)].map(m=>Number(m[1]));
  const contacts=ys.flatMap((v,i)=>v===124?[i]:[]);
  const first=contacts[0],last=contacts.at(-1);
  assert.ok(ys[first-10]>124&&ys[first+10]>124);
  assert.ok(ys[last-10]>124&&ys[last+10]<124);
  // The tails of a positive cubic steepen away from its two stationary points.
  assert.ok(ys[0]-ys[5]>ys[5]-ys[10]);
  assert.ok(ys.at(-6)-ys.at(-1)>ys.at(-11)-ys.at(-6));
  const distinct=ys.filter((v,i)=>v!==ys[i-1]);
  const turns=distinct.slice(1,-1).filter((y,i)=>(y-distinct[i])*(distinct[i+2]-y)<0);
  assert.equal(turns.length,2);
  for(const roots of [[['b',3],['a',2]],[['<img>',1]],[['4',1],['1',1]],[['a',1],['a',1]]])
    assert.match(sketch(roots),/data-graph-error/);
});
test('legend accepts supported matching roots and trigonometric expressions',()=>{
  for(const [c,formula] of [[['sqrt',1,1,0,0],'\\sqrt{x}'],[['sin',1,2,0,0],'\\sin(2x)'],[['ln',1,1,0,0],'\\ln(x)'],[['poly',Math.sqrt(2),0],'\\sqrt{2}x']]){
    const graph=render('@graph '+JSON.stringify({x:[0,2],y:[-2,3],curves:[c],formulas:[formula]}));
    assert.ok(graph.includes('\\(y = '+formula+'\\)'),formula);
  }
});
test('009 blocks inconsistent coordinates and directly evaluates shifted products',()=>{
  const plot=(curve,points)=>render('@graph '+JSON.stringify({x:[-4,7],y:[-5,16],curves:[curve,['poly',12]],points}));
  const wrong=['poly',1/3,-1,-8,56/3], product=['factored',1/3,12,-2,-2,5];
  const points=[[-2,12],[5,12],[1,0],[4,0]];
  assert.doesNotMatch(plot(wrong,points),/<svg/);
  assert.doesNotMatch(plot(wrong,[[-2,12,[0,1]]]),/<svg/);
  const graph=plot(product,[[-2,12,[0,1]],[5,12,[0,1]],[1,0,[0]],[4,0]]);
  assert.match(graph,/<svg/);
  assert.ok(graph.includes('\\frac{1}{3}(x+2)^{2}(x-5)+12'));
  for(const ids of [[],[2],[0,1],[0,0],['0']])assert.doesNotMatch(plot(product,[[1,0,ids]]),/<svg/);
  for(const c of [['factored',0,1,2],['factored',1,2],['factored',1,0,1,2,3,4,5]])assert.doesNotMatch(plot(c,[]),/<svg/);
});
test('point mismatch preserves text and suppresses only the inconsistent graph',()=>{
  const data={x:[-2,2],y:[-4,4],curves:[['poly',1,0]]};
  const draw=v=>'@graph '+JSON.stringify({...data,points:[[1,v]]});
  const result=render(['앞 문장',draw(2),'뒤 문장',draw(1)].join('\n'));
  assert.match(result,/앞 문장.*그래프 출력에 오류가 있어 생략했습니다\..*뒤 문장/s);
  assert.equal(result.match(/<svg/g).length,1);
  assert.match(diagram(['factored',1,0,0,0,0,0],[[1,1]]),/<svg/);
  assert.doesNotMatch(diagram(['sqrt',1,1,0,0],[[-1,0]]),/<svg/);
});

test('example graphs show supplied roots but hide coefficients, ticks and inferred points',()=>{
  // (x-1)(x-4)(x+2)/3, with the third root chosen only for illustration.
  const plot={example:true,x:[-3,5],y:[-6,10],curves:[['poly',1/3,-1,-2,8/3]],
    labels:['F(x)'],points:[[1,0],[4,0,[0]]]};
  const draw=data=>render('@graph '+JSON.stringify(data));
  for(const formulas of [undefined,['(x-1)(x-4)(x+2)/3']]){
    const output=draw({...plot,formulas});
    assert.match(output,/<strong[^>]*>※ 예시 그래프입니다.*<\/strong><svg/);
    assert.equal(output.match(/<circle/g)?.length,2);
    const visible=output.replace(/<[^>]+>/g,'');
    assert.match(visible,/F\(x\)/);
    assert.match(visible,/\(1, 0\).*\(4, 0\)/);
    assert.doesNotMatch(visible.replace('(1, 0)','').replace('(4, 0)',''),/\d/);
  }
  assert.doesNotMatch(draw({...plot,points:[]}).replace(/<[^>]+>/g,''),/\d/);
  assert.match(draw({...plot,points:[[1,2]]}),/data-graph-error/);
});
test('example graphs also label supplied points off the axes',()=>{
  assert.match(render('@graph '+JSON.stringify({example:true,x:[-2,2],y:[-5,5],
    curves:[['poly',2,1]],points:[[-1,-1]]})),/\(-1, -1\)/);
});
test('example sketches are marked and four successive graphs render',()=>{
  const sketch={example:true,mode:'roots',lhs:'P(x)',baseline:'k',sign:1,roots:[['α',2],['β',1]]};
  const output=render(Array(4).fill('@graph '+JSON.stringify(sketch)).join('\n'));
  assert.equal(output.match(/<svg/g)?.length,4);
  assert.equal(output.match(/예시 그래프입니다/g)?.length,4);
});

test('004: derive tangent lines from the same cubic, including horizontal tangents',()=>{
  const f=['poly',1/3,-1,0,1];
  for(const [t,m,b] of [[-1,3,8/3],[3,3,-8],[0,0,1],[2,0,-1/3]]){
    const line=render("@graph "+JSON.stringify({x:[-2,4],y:[-10,10],curves:[["tangent",f,t]],points:[[0,b],[1,m+b]]}));
    assert.match(line,/<svg/);
    assert.doesNotMatch(line,/data-graph-error/);
  }
  assert.match(diagram(['tangent',f,-1],[[0,5/3]]),/data-graph-error/);
  for(const c of [['tangent',f,null],['tangent',['poly',1,'x'],1],['tangent',['exp',1,1,0,0],0]])
    assert.match(diagram(c),/data-graph-error/);
});

test('general bases, shifted asymptotes and logarithm domain',()=>{
  const exp=diagram(['exp',2,1,1,-1,0.5],[[0,3],[1,1]]);
  assert.match(exp,/stroke-dasharray="6 5" d="M54 191.25H554"/);
  const log=diagram(['log',1,-1,1,0,2],[[-1,1],[0,0]]);
  assert.match(log,/stroke-dasharray="6 5" d="M429 35V285"/);
  assert.ok(log.includes('\\log_{2}'));
  for(const r of [0,1,-2])for(const t of ['log','exp'])
    assert.match(diagram([t,1,1,0,0,r]),/data-graph-error/);
  assert.match(diagram(['log',1,1,0,0,2],[[0,0]]),/data-graph-error/);
});
test('tan breaks at both poles even with a vertical scale that keeps samples visible',()=>{
  const html=diagram(['tan',0.001,-1,0,0],[[0,0]]);
  assert.equal(html.match(/stroke-dasharray/g).length,2);
  assert.ok(html.includes('\\tan'));
  for(const [,a,b] of html.matchAll(/M([\d.]+) [\d.]+L([\d.]+) /g))
    for(const x of [304-125*Math.PI/2,304+125*Math.PI/2])assert.ok(!(a<x&&b>x));
});

const drawGraph=options=>render('@graph '+JSON.stringify({x:[-4,4],y:[-2,2],...options}));
test('trigonometric ticks reduce pi fractions and respect example mode',()=>{
  for(const type of ['sin','cos','tan']){
    const spec={x:[-Math.PI,Math.PI],curves:[[type,1,1,0,0]]};
    const svg=drawGraph(spec);
    for(const tick of ['-π','-3π/4','-π/2','0','π/4','π'])assert.ok(svg.includes('>'+tick+'</text>'));
    assert.doesNotMatch(drawGraph({...spec,example:true}),/π/);
    assert.doesNotMatch(drawGraph({...spec,x:[0,0.01]}),/π/);
  }
  assert.doesNotMatch(diagram(['poly',1,0]),/π/);
});
test('six distinct curve colors and sixth curve point binding',()=>{
  const curves=Array.from({length:6},(_,i)=>['poly',i/4]);
  const html=drawGraph({curves,points:[[0,1.25,[5]]]});
  assert.equal(new Set([...html.matchAll(/stroke="(#[a-f0-9]+)" stroke-width="2.5"/g)].map(m=>m[1])).size,6);
  assert.match(drawGraph({curves:[...curves,curves[0]]}),/data-graph-error/);
});
test('geometry preserves equal scale and validates vertices, lengths and styles',()=>{
  const a=[0,0],b=[3,0],c=[3,4];
  const spec={x:[0,4],y:[0,4],polygons:[[a,b,c]],segments:[[a,c,'dashed',true]],points:[b]};
  const html=drawGraph(spec);
  assert.match(html,/<polygon points="179,285 366.5,285 366.5,35"/);
  assert.match(html,/stroke-dasharray="5 4"/);
  assert.match(html,/>5<\/text>/);
  assert.match(drawGraph({segments:[[a,[1,1],'solid',true]]}),/>≈1.4142<\/text>/);
  for(const bad of [{points:[[1,2]]},{example:true},{segments:[[a,a]]},{segments:[[a,b,'<script>']]},{polygons:[[a,b]]},{polygons:[[a,b,[5,0]]]}])
    assert.match(drawGraph({...spec,...bad}),/data-graph-error/);
});

test('vertical lines use x and validate intersections with both curves',()=>{
  const curves=[['vertical',0.5],['poly',1,0]];
  const svg=drawGraph({curves,points:[[0.5,0.5,[0,1]],[0.5,-1,[0]]]});
  assert.match(svg,/M335.25 35V285/);
  assert.ok(svg.includes('x = \\frac{1}{2}'));
  for(const p of [[0,0],[0.5,1]])assert.match(drawGraph({curves,points:[[...p,[0,1]]]}),/data-graph-error/);
  for(const c of [['vertical',5],['vertical',0,1],['vertical',null]])assert.match(diagram(c),/data-graph-error/);
});
test('example legends number unnamed lines by kind and preserve names',()=>{
  const f=['poly',1,0,0];
  const svg=drawGraph({example:true,curves:[f,['poly',1,0],['vertical',1],['poly',2],['tangent',f,0],f],labels:['f(x)',null,null,null,null,null]});
  for(const name of ['f(x)','직선 1','직선 2','직선 3','접선','곡선'])assert.ok(svg.includes('>'+name+'</div>'),name);
  assert.match(drawGraph({example:true,curves:[['vertical',1]]}),/>직선<\/div>/);
});

test('exploration uses validated geometry only and skips schematic or vertical-only plots',()=>{
  const graph={x:[-2,2],y:[-2,2],curves:[['poly',1,0,0]],labels:['f(x)'],formulas:['x^{2}']};
  const html=drawGraph(graph);
  const payload=JSON.parse(decodeURIComponent(html.match(/data-explore="([^"]+)"/)[1]));
  assert.deepEqual(payload.curves,graph.curves);
  assert.ok(!payload.formulas&&!payload.labels);
  assert.doesNotMatch(drawGraph({...graph,example:true}),/data-explore/);
  assert.doesNotMatch(diagram(['vertical',1]),/data-explore/);
  assert.doesNotMatch(diagram(['poly',1,0],[[1,0]]),/data-explore/);
});
test('trace coordinates match static SVG and preserve discontinuities',()=>{
  const plot=vm.runInNewContext(html.slice(html.indexOf('function answerGraph('),html.indexOf('function renderEvaluationMarkdown('))+';answerGraph');
  let m;
  plot(JSON.stringify({x:[-2,2],y:[-2,2],curves:[['vertical',0],['poly',1,0,0],['tan',1,1,0,0]]}),v=>m=v);
  assert.equal(m.curves[0].index,1);
  assert.equal(m.X(1),429);
  assert.equal(m.Y(m.curves[0].f(1)),97.5);
  assert.ok(Number.isNaN(m.curves[1].f(Math.PI/2)));
});

test('student folders include empty assignments and keep teachers separate',async()=>{
  const host={};let options,lectures=[];
  const client={rpc:async()=>{},from:table=>({select:()=>table==='teacher_students'
    ?{data:[{teacher_id:'a',folder_names:['수학','수학']},{teacher_id:'b',folder_names:['수학']}]}
    :{order:()=>({limit:()=>({data:lectures})})}})};
  const load=vm.runInNewContext(html.slice(html.indexOf('async function loadStudentWorkspace'),html.indexOf('function fillStudentLectureOptions'))+';loadStudentWorkspace',{
    document:{getElementById:()=>host},authClient:client,refreshQuestionUsage:async()=>{},escapeHTML:s=>s,fillStudentLectureOptions:v=>options=v});
  await load();
  assert.equal(host.innerHTML.match(/아직 등록된 강의/g).length,2);
  assert.equal(options.length,0);
  lectures=[{teacher_id:'a',folder_name:'수학',title:'미분',status:'ready'}];
  await load();
  assert.equal(host.innerHTML.match(/<details class="student-folder">/g).length,2);
  assert.equal(host.innerHTML.match(/아직 등록된 강의/g).length,1);
  assert.equal(options.length,1);
});
test('lecture concept and application stay under the heading, escaped and math-ready',()=>{
  const result=render('### 교점 찾기\r\n@lecture\r\n개념: 합은 $3a$\r\n적용: <img> 접점은\r\n두 번 셉니다.\r\n@end\r\n본문');
  assert.match(result,/<h4>교점 찾기<\/h4><div class="step-lecture-callout">/);
  assert.ok(result.includes('<strong>합은 \\(3a\\)</strong><p>&lt;img&gt; 접점은 두 번 셉니다.</p></div><p>본문</p>'));
  assert.doesNotMatch(result,/@lecture|@end/);
  assert.equal(render('**기존 해설**'),'<p><strong>기존 해설</strong></p>');
  assert.equal(render('@lecture\n개념: 미완성\n### 다음 단계\n풀이'),'<p>개념: 미완성</p><h4>다음 단계</h4><p>풀이</p>');
});
test('lecture markers also work inline and with mixed line breaks',()=>{
  for(const a of [' ','\n',''])for(const b of [' ','\n','']){
    const out=render('### 대칭성\n@lecture'+a+'개념: 도함수의 대칭축 적용: 두 입력값은 서로 대칭입니다.'+b+'@end\n\n본문');
    assert.match(out,/<strong>도함수의 대칭축<\/strong><p>두 입력값은 서로 대칭입니다\.<\/p><\/div><p>본문<\/p>/);
    assert.doesNotMatch(out,/@lecture|@end/);
  }
});
test('guided steps use the demo heading without duplicate numbers or uppercase math',async()=>{
  const element=()=>({isConnected:true,style:{},append(...children){this.children=children}});
  const reveal=vm.runInNewContext(html.slice(html.indexOf('function answerStepHeading'),html.indexOf('// MathJax glyphs'))+
    html.match(/    function escapeHTML.*\n    function renderTutorInlineMath.*/)[0]+';revealGeneratedAnswer',
    {document:{createElement:element},clearTimeout(){},clearMath(){},window:{},setTimeout:fn=>fn(),renderEvaluationMarkdown:render});
  for(const prefix of ['1. ','STEP 2 · ','3단계: ','']){
    const node=element();
    await reveal(node,'### '+prefix+'$g(1)$ 구하기\n\n본문',3);
    const [label,body]=node.children;
    assert.equal(label.className,'step-label');
    assert.equal(label.innerHTML,'<span>STEP 3 ·</span> \\(g(1)\\) 구하기');
    assert.equal(body.innerHTML,'<p>본문</p>');
  }
  const simple=element();
  await reveal(simple,'일반 풀이',1);
  assert.equal(simple.innerHTML,'<p>일반 풀이</p>');
});
test('trailing result blocks attach only to matching non-final headings',()=>{
  const {guidedAnswerParts:parse,renderReviewedAnswer:review}=vm.runInNewContext(
    html.slice(html.indexOf('function guidedAnswerParts'),html.indexOf('async function showGuidedAnswer'))+
    ';({guidedAnswerParts,renderReviewedAnswer})',{renderEvaluationMarkdown:render});
  const body='### A\n본문\n### B\n계산\n### C\n정답';
  const tail='\n@result 2\n$x=2$\n@end\n@result 1\n조건 <img>\n@end';
  const answer=body+tail+'\n@result 3\n정답\n@end\n@result 7\n범위 밖\n@end';
  const parsed=parse(answer.replaceAll('\n','\r\n'));
  assert.equal(parsed.steps.length,3);
  assert.equal(parsed.steps[2],'### C\n정답');
  assert.deepEqual(Array.from(parsed.results,pair=>[...pair]),[[1,'$x=2$'],[0,'조건 <img>']]);
  assert.match(review(answer),/조건 &lt;img&gt;.*<h4>B.*여기까지 구한 것.*x=2.*<h4>C/);
  assert.doesNotMatch(review(answer),/@result|@end|범위 밖/);
  assert.equal(parse(body+tail+tail).results.size,0);
  assert.equal(parse(body+'\n@result 1\n미완성').results.size,0);
  assert.equal(parse(body).results.size,0);
  const edge=require('node:fs').readFileSync('supabase/functions/answer-student-question/index.ts','utf8');
  const split=vm.runInNewContext(edge.slice(edge.indexOf('function answerSteps'),edge.indexOf('Deno.serve(')).replace('answer: string','answer')+';answerSteps');
  assert.deepEqual([...split(answer)],[...parsed.steps]);
});
test('only the signed-in admin student can select and submit past three answers',()=>{
  const select={},notice={};
  const ctx={document:{getElementById:id=>id==='student-question-quota'?notice:select},lastAuthUserId:'a',studentReadyLectures:[],escapeHTML:s=>s};
  vm.runInNewContext(html.slice(html.indexOf('let studentQuestionUsage='),html.indexOf('function studentQuotaReached')+html.slice(html.indexOf('function studentQuotaReached')).indexOf('\n    }')+6)+
    html.slice(html.indexOf('function fillStudentLectureOptions'),html.indexOf('async function functionErrorMessage'))+
    ";studentQuestionUsage.set('L',3)",ctx);
  for(const [role,admin,owner,allowed] of [['student',true,'a',true],['student',true,'b',false],['student',false,'a',false],['teacher',true,'a',false]]){
    ctx.setStudentQuota('a',{role,is_admin:admin});
    ctx.lastAuthUserId=owner;
    ctx.fillStudentLectureOptions([{id:'L',title:'수학',status:'ready'}]);
    assert.equal(ctx.studentQuotaReached('L'),!allowed);
    assert.equal(select.innerHTML.includes('disabled'),!allowed);
    assert.equal(select.innerHTML.includes('질문 무제한'),allowed);
  }
  ctx.setStudentQuota(null,null);
  assert.match(notice.textContent,/3회/);
});
test('admin teacher exemption follows lecture and signed-in student',async()=>{
  const select={},notice={};
  const ctx={document:{getElementById:id=>id==='student-question-quota'?notice:select},lastAuthUserId:'s',studentReadyLectures:[],escapeHTML:s=>s,
    authClient:{rpc:async name=>{assert.equal(name,'solit_my_unlimited_lectures');return {data:['A']}},
      from:()=>({select(){return this},eq(){return this},data:['A','B'].flatMap(lecture_id=>Array(3).fill({lecture_id}))})}};
  vm.runInNewContext(html.slice(html.indexOf('let studentQuestionUsage='),html.indexOf('let studentReadyLectures='))+
    html.slice(html.indexOf('async function refreshQuestionUsage'),html.indexOf('async function functionErrorMessage')),ctx);
  ctx.setStudentQuota('s',{role:'student',is_admin:false});
  await ctx.refreshQuestionUsage();
  ctx.fillStudentLectureOptions(['A','B'].map(id=>({id,title:id,status:'ready'})));
  assert.match(select.innerHTML,/value="A" >[^<]*무제한/);
  assert.match(select.innerHTML,/value="B" disabled>[^<]*3\/3회/);
  assert.equal(ctx.studentQuotaReached('A'),false);
  assert.equal(ctx.studentQuotaReached('B'),true);
  ctx.setStudentQuota(null,null);
  assert.equal(ctx.unlimitedStudentQuestions('A'),false);
});
test('student button follows real queue states, elapsed time, and retry reset',async()=>{
  const button={dataset:{},append(node){this.lastElementChild=node}};
  const states=[];
  let now=0;
  const ctx={lastAuthUserId:'s',retryStudentQuestionId:null,Date:{now:()=>now},
    document:{getElementById:()=>button,createElement:()=>({setAttribute(){}})},
    setTimeout(fn,ms){states.push(button.textContent+button.lastElementChild.textContent);now+=ms;fn()},
    authClient:{functions:{invoke:async()=>({data:{status:'queued',jobId:'j'}})},
      rpc:async()=>({data:now===3000?{status:'running'}:{status:'answered',answer:'정답'}})}};
  vm.runInNewContext(source+html.slice(html.indexOf('function studentProgress('),html.indexOf('function studentResultMessage(')),ctx);
  assert.equal(await ctx.generateStudentAnswer('q'),'정답');
  assert.deepEqual(states,['생성 대기 중…','해설 생성 중… · 0:03']);
  assert.equal(button.textContent,'해설 표시 중…');
  ctx.studentProgress(null);
  assert.equal(button.textContent,'질문하기');
  ctx.retryStudentQuestionId='q';
  ctx.studentProgress(null);
  assert.equal(button.textContent,'답변 다시 요청');
  assert.equal(button.dataset.progress,undefined);
});
