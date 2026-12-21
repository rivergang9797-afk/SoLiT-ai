import { cleanupReaders, grantStore } from "../_shared/drive-reader.ts";
import { workerChecks } from "../_shared/worker-health.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { freshDriveConnection, checkDriveFolder } from "../_shared/health-drive.ts";

type Status = "operational" | "degraded" | "offline" | "unknown";
type Result = {component:string,status:Status,detail:string,checked_at:string};
const now = () => new Date().toISOString();
const make = (component:string,status:Status,detail:string):Result => ({component,status,detail,checked_at:now()});
const env = (name:string) => Deno.env.get(name)?.trim() || "";
const json = (data:unknown,status=200) => new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const http = (url:string,init:RequestInit={}) => fetch(url,{...init,signal:AbortSignal.timeout(15000)});
const MINUTE = 60_000;
const stale = (time:string|undefined,minutes:number) => !time || !Number.isFinite(Date.parse(time)) || Date.now()-Date.parse(time)>minutes*MINUTE;
async function authorized(req:Request) {
  const secret=env("SOLIT_HEALTH_TOKEN"), supplied=req.headers.get("X-Health-Token")||"";
  if (!secret || !supplied) return false;
  const encode = (s:string) => new TextEncoder().encode(s);
  const [a,b]=await Promise.all([crypto.subtle.digest("SHA-256",encode(secret)),crypto.subtle.digest("SHA-256",encode(supplied))]);
  return new Uint8Array(a).reduce((d,v,i)=>d|(v^new Uint8Array(b)[i]),0)===0;
}
async function probe(component:string, fn:()=>Promise<string>):Promise<Result> {
  try { return make(component,"operational",await fn()); }
  catch { return make(component,"offline","요청 또는 응답 검증에 실패했습니다."); }
}
async function checkGemini():Promise<Result> {
  const key=env("GEMINI_API_KEY"), model=env("GEMINI_MODEL")||"gemini-3.6-flash";
  if(!key) return make("gemini","offline","Gemini API 키 미설정");
  try {
    const response=await http(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,{
      method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":key},
      body:JSON.stringify({contents:[{parts:[{text:"Reply only with OK."}]}],generationConfig:{maxOutputTokens:256,temperature:0}})
    });
    if(!response.ok) return make("gemini",response.status===429||response.status===503?"degraded":"offline","Gemini HTTP "+response.status);
    const data=await response.json();
    const answer=(data.candidates?.[0]?.content?.parts||[]).filter((p:any)=>!p.thought).map((p:any)=>p.text||"").join("");
    return make("gemini",answer.trim()?"operational":"degraded",answer.trim()?"테스트 답변 생성 성공":"응답 본문 없음");
  } catch {return make("gemini","degraded","Gemini 응답 시간 초과 또는 연결 실패");}
}
Deno.serve(async req=>{
  if(req.method!=="POST")return json({error:"Method not allowed"},405);
  if(!await authorized(req))return json({error:"Unauthorized"},401);
  const url=env("SUPABASE_URL"), serviceKey=env("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!serviceKey)return json({error:"Server configuration missing"},503);
  const service=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>fetch(input,{...init,signal:AbortSignal.timeout(12000)})}});
  try {
    const old=await service.from("solit_system_health").select("*");
    if(old.error) return json({error:"Health DB read failed"},503);
    const previous=new Map<string,Result>((old.data||[]).map((r:Result)=>[r.component,r]));
    const due=(key:string,minutes:number)=>stale(previous.get(key)?.checked_at,minutes);
    const connection = freshDriveConnection(service);
    const checks:Promise<Result>[]=[
      (async()=>{
        try {
          const count = await cleanupReaders((await connection).token,grantStore(service));
          return make("drive_cleanup","operational",`Drive 잔여 권한 정리 완료 · ${count}건`);
        } catch {
          return make("drive_cleanup","degraded","Drive 권한 정리 실패 또는 미처리 항목 존재");
        }
      })(),
      probe("netlify",async()=>{
        const r=await http(env("SOLIT_APP_URL")||"https://solve-like-my-teacher.netlify.app");
        if(!r.ok||!(await r.text()).includes("SoLiT"))throw Error();
        return "홈페이지 HTTP 응답 정상";
      }),
      probe("database",async()=>{
        const {error}=await service.from("profiles").select("id",{head:true,count:"exact"}).limit(1);
        if(error)throw error; return "DB 읽기 정상";
      }),
      probe("auth",async()=>{
        const r=await http(url+"/auth/v1/settings",{headers:{apikey:env("SUPABASE_ANON_KEY")}});
        if(!r.ok||typeof (await r.json())!=="object")throw Error();return "Auth 설정 API 정상 (로그인 자체는 미검증)";
      }),
      probe("edge",async()=>{
        const r=await http(url+"/functions/v1/answer-student-question",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
        if(r.status!==401||(await r.json()).error!=="로그인 후 다시 시도해 주세요.")throw Error();
        return "답변 함수 진입 및 인증 거부 정상";
      }),
      (async()=>{
        const query=()=>service.from("solit_lecture_analysis_jobs").select("id",{head:true,count:"exact"});
        const [queued,expired,oldQueue]=await Promise.all([
          query().eq("status","queued"),query().eq("status","processing").lt("locked_until",now()),
          query().eq("status","queued").lt("available_at",new Date(Date.now()-15*MINUTE).toISOString())
        ]);
        if(queued.error||expired.error||oldQueue.error)return make("queue","unknown","분석 대기열 조회 실패");
        return make("queue",(expired.count||oldQueue.count)?"degraded":"operational",`대기 ${queued.count||0}건 · 임대 만료 ${expired.count||0}건 · 15분 이상 대기 ${oldQueue.count||0}건`);
      })(),
      (async()=>{
        let conn;
        try {conn=await connection;}
        catch {return make("drive","offline","OAuth 갱신 실패 또는 연결 정보 없음");}
        try {await checkDriveFolder(conn);return make("drive","operational","OAuth 갱신 및 저장 폴더 쓰기 권한 확인");}
        catch {return make("drive","degraded","OAuth 갱신 성공 · 저장 폴더 또는 권한 확인 실패");}
      })()
    ];
    if(due("gemini",30))checks.push(checkGemini());
    if(due("sheets",30))checks.push((async()=>{
      const endpoint=env("SOLIT_ANALYTICS_HEALTH_URL"),token=env("SOLIT_ANALYTICS_HEALTH_TOKEN");
      if(!endpoint||!token)return make("sheets","unknown","Apps Script Health URL 미설정");
      try{
        const u=new URL(endpoint);
        if(u.protocol!=="https:"||u.hostname!=="script.google.com")throw Error();
        const r=await http(u.toString(),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"health",token})});
        if(!r.ok||!(await r.json()).success)throw Error();
        return make("sheets","operational","시트 접근 및 테스트 쓰기 확인");
      }catch{return make("sheets","offline","Apps Script health 응답 실패");}
    })());
    const {data:workers,error:presenceError}=await service.from("solit_analysis_worker_presence")
      .select("worker_type,last_seen,drive_roundtrip,worker_gemini,worker_stt")
      .gt("last_seen",new Date(Date.now()-2*MINUTE).toISOString());
    const results=[...await Promise.all(checks), ...workerChecks(presenceError ? null : workers)];
    const {error}=await service.from("solit_system_health").upsert(results,{onConflict:"component"});
    if(error)return json({error:"Health DB write failed"},503);
    const {data,error:readError}=await service.from("solit_system_health").select("*");
    if(readError)return json({error:"Health DB read failed"},503);
    const output:Result[]=data||[];
    return json({checks:output});
  } catch {return json({error:"Health check failed"},503);}
});
