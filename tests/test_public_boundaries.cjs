const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');
const {test} = require('node:test');
const root = require('node:path').resolve(__dirname,'..');
function load(path, names){
  const ctx=vm.createContext({});
  const src=stripTypeScriptTypes(fs.readFileSync(root+'/'+path,'utf8')).replace(/^export /gm,'');
  vm.runInContext(src+'\nthis.out={'+names.join(',')+'};',ctx);
  return ctx.out;
}
test('unknown vendor, SQL and secret errors are never returned',()=>{
  const ctx=vm.createContext({});
  const src=stripTypeScriptTypes(fs.readFileSync(root+'/supabase/functions/_shared/public-errors.ts','utf8')).replace(/^export /gm,'');
  vm.runInContext(src,ctx);
  for(const fn of ['publicUploadError','publicAnswerError','publicOAuthError']){
    for(const text of ['Google Drive API token invalid','강의 secret SUPABASE_SERVICE_ROLE_KEY','column user_secret not found','DRIVE_TOKEN_ENCRYPTION_KEY missing']){
      assert.ok(!JSON.stringify(vm.runInContext(fn+'(new Error('+JSON.stringify(text)+'))',ctx)).includes(text));
    }
  }
});
test('specific quota error remains actionable',()=>{
  const ctx=vm.createContext({});
  const src=stripTypeScriptTypes(fs.readFileSync(root+'/supabase/functions/_shared/public-errors.ts','utf8')).replace(/^export /gm,'');
  const result=vm.runInContext(src+'\npublicUploadError(new Error("무료 강의 등록 한도(3개)를 모두 사용했습니다."))',ctx);
  assert.equal(result.status,409);assert.match(result.message,/무료 강의/);
});
test('private evidence and unknown profile metadata are omitted',()=>{
  const {publicTeachingProfile}=load('supabase/functions/_shared/answer-profile.ts',['publicTeachingProfile']);
  const result=publicTeachingProfile({lecture_id:'private-id',topic:'cubic',internal:'private',relations:[{name:'a',statement:'b',evidence:['private'],use_steps:['c']}]});
  assert.equal(result.topic,'cubic');assert.equal(result.relations[0].use_steps[0],'c');
  assert.ok(!JSON.stringify(result).includes('private'));
});
test('unauthorized analytics requests never open the spreadsheet',()=>{
  let opened=0;
  const ctx=vm.createContext({SpreadsheetApp:{openByUrl(){opened++;throw Error('must not open spreadsheet')}},ContentService:{MimeType:{JSON:'json',JAVASCRIPT:'js'},createTextOutput(text){return {text,setMimeType(){return this}}}},console});
  vm.runInContext(fs.readFileSync(root+'/website/analytics/Code.gs','utf8'),ctx);
  for(const params of [{action:'read',table:'tab_final'},{action:'delete',table:'visitors'},{action:'update',table:'scroll_events'},{action:'insert',table:'system_health'}]){
    assert.equal(JSON.parse(ctx.doGet({parameter:params}).text).success,false);
  }
  assert.equal(opened,0);
  assert.equal(ctx.safeCell_('=IMPORTXML("x","y")'),"'=IMPORTXML(\"x\",\"y\")");
});
test('analytics URL removes auth and arbitrary query data',()=>{
  const ctx=vm.createContext({URL,window:{location:{origin:'https://solit.example'}}});
  vm.runInContext(fs.readFileSync(root+'/website/public-analytics.js','utf8'),ctx);
  const safe=ctx.window.SOLIT_PUBLIC_ANALYTICS.safeUrl;
  assert.equal(safe('https://solit.example/app.html?code=private&utm_source=ig&drive_message=private#access_token=secret',true),'https://solit.example/app.html?utm_source=ig');
  assert.equal(safe('https://example.com/private/path?token=secret',false),'https://example.com/');
});
