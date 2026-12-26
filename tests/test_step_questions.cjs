// Run with jsdom available to Node.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync('website/app.html','utf8');
const edge=fs.readFileSync('supabase/functions/answer-student-question/index.ts','utf8');
function promptFor(body){
  const start=edge.indexOf('const difficulty =');
  const parts=[];
  vm.runInNewContext(edge.slice(start,edge.indexOf('\n    }',start)),{parts,body,step:'첫 단계'});
  return parts[0].text;
}
test('follow-up context distinguishes free text, selected math, and generic help',()=>{
  assert.equal(promptFor({difficulty:'왜?',selectedText:'$2^n$'}),'[현재 단계]\n첫 단계\n\n[선택한 부분]\n$2^n$\n\n[막힌 부분]\n왜?');
  assert.match(promptFor({selectedText:'차수'}),/선택한 부분을 쉽게/);
  assert.match(promptFor({difficulty:'왜?'}),/막힌 부분\]\n왜\?$/);
  assert.match(promptFor({}),/이 단계 전체/);
});
let JSDOM;
try{({JSDOM}=require('jsdom'))}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e}
test('select, retry, send once and restore saved explanation',{skip:!JSDOM},async()=>{
  const dom=new JSDOM('<main></main>');
  const {window}=dom,{document}=window, host=document.querySelector('main');
  const show=vm.runInNewContext(html.slice(html.indexOf('function selectedStepText'),html.indexOf('async function waitForAnswer'))+';showGuidedAnswer',{
    document,window,clearMath(){},typesetMath(){},reviewControls:()=>document.createElement('span'),
    publicMessage:e=>e.message,renderEvaluationMarkdown:t=>t,revealGeneratedAnswer:async(el,t)=>{el.textContent=t}
  });
  const calls=[],main={step_index:-1},saved={step_index:0,explanation:'해설'};
  const ask=async(i,step,refresh,details)=>{
    if(refresh)return saved;
    calls.push(details);
    if(calls.length===1)throw Error('재시도');
    return saved.explanation;
  };
  const get=s=>host.querySelector(s);
  await show(host,'차수를 결정',ask,[main]);
  const body=get('.step-source'),math=document.createElement('mjx-container');
  body.append(math);
  window.MathJax={startup:{document:{getMathItemsWithin:()=>[{typesetRoot:math,math:'2^n'}]}}};
  const range=document.createRange();range.selectNodeContents(body);
  range.getBoundingClientRect=()=>({left:0,bottom:10});
  window.getSelection().addRange(range);
  document.dispatchEvent(new window.Event('selectionchange'));
  assert.equal(get('.step-pick').hidden,false);
  get('.step-pick').click();
  assert.equal(get('.step-quote span').textContent,'차수를 결정 $2^n$');
  const input=get('textarea'),send=get('.step-send button');
  input.value='왜?';input.dispatchEvent(new window.Event('input'));
  const pending=send.onclick();
  assert.ok(get('.answer-loading'));
  await pending;
  assert.equal(get('.answer-loading'),null);
  assert.equal(input.value,'왜?');assert.equal(send.disabled,false);
  await Promise.all([send.onclick(),send.onclick()]);
  assert.equal(get('.answer-loading'),null);
  assert.equal(calls.length,2);assert.equal(calls[1].difficulty,'왜?');
  assert.equal(calls[1].selectedText,'차수를 결정 $2^n$');
  assert.equal(get('textarea'),null);
  await show(host,'차수를 결정',ask,[main,saved]);
  assert.equal(get('textarea'),null);assert.equal(get('.answer-step-help').textContent,'해설');
  await show(host,'차수',ask);
  await get('.answer-step-actions .quiet').onclick();
  assert.equal(calls[2].difficulty,'');assert.equal(calls[2].selectedText,'');
  assert.ok(get('textarea'));
  dom.window.close();
});
test('completed steps fold and reopen without losing results, old answers or drafts',{skip:!JSDOM},async()=>{
  const dom=new JSDOM('<main></main>');
  const {window}=dom,{document}=window,host=document.querySelector('main');
  window.HTMLElement.prototype.scrollIntoView=()=>{};
  const show=vm.runInNewContext(html.slice(html.indexOf('function renderEvaluationMarkdown'),html.indexOf('async function waitForAnswer'))+';showGuidedAnswer',{
    window,document,clearMath(){},typesetMath(){},renderTutorInlineMath:t=>t,clearTimeout(){},setTimeout:fn=>fn()
  });
  for(const tail of ['','\n@result 1\n핵심 결과\n@end']){
    await show(host,'### 1. 첫 단계\n상세 풀이\n### 결론\n정답'+tail,()=>assert.fail());
    const card=host.firstElementChild;
    card.querySelector('textarea').value='작성 중';
    card.querySelector('.answer-step-actions .primary').click();
    await new Promise(resolve=>setImmediate(resolve));
    const toggle=card.querySelector('.step-fold');
    assert.equal(toggle.getAttribute('aria-expanded'),'false');
    assert.equal(toggle.textContent,'STEP 1 · 첫 단계');
    assert.equal(card.classList.contains('is-folded'),true);
    assert.equal(!!card.querySelector('.step-main > .step-result'),!!tail);
    toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'),'true');
    assert.equal(card.querySelector('textarea').value,'작성 중');
    toggle.click();
    assert.equal(host.children.length,2);
    host.lastElementChild.querySelector('.answer-step-actions .primary').click();
    assert.equal(host.lastElementChild.classList.contains('is-folded'),false);
  }
  dom.window.close();
});
