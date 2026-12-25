import { seal } from "../_shared/analysis-crypto.ts";
import { cleanupOriginals } from "../_shared/original-cleanup.ts";
import { grantStore, driveReader, readerConfig, ReaderError } from "../_shared/drive-reader.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { driveRoundtrip } from "../_shared/health-drive.ts";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
const encoder = new TextEncoder();
let cachedAccessToken = "";
let cachedAccessTokenExpiresAt = 0;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`서버 환경변수 ${name}이 설정되지 않았습니다.`);
  return value;
}

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function serviceClient() {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function authorized(request: Request): Promise<boolean> {
  const supplied = request.headers.get("X-Analysis-Worker-Token") || "";
  const expected = env("SOLIT_ANALYSIS_WORKER_TOKEN");
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0 && supplied.length > 0;
}

async function decryptDriveRefreshToken(ciphertext: string, ivText: string): Promise<string> {
  const keyBytes = fromBase64(env("DRIVE_TOKEN_ENCRYPTION_KEY"));
  if (keyBytes.length !== 32) throw new Error("Drive 암호화 키 설정이 올바르지 않습니다.");
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(ivText) }, key, fromBase64(ciphertext),
  );
  return new TextDecoder().decode(plain);
}

async function driveAccessToken(service: ReturnType<typeof serviceClient>): Promise<string> {
  if (cachedAccessToken && Date.now() < cachedAccessTokenExpiresAt - 60_000) return cachedAccessToken;
  const { data: connection, error } = await service.from("solit_google_drive_connection")
    .select("refresh_token_ciphertext,refresh_token_iv").eq("singleton", true).maybeSingle();
  if (error || !connection) throw new Error("운영자 Google Drive 연결을 확인할 수 없습니다.");
  const refreshToken = await decryptDriveRefreshToken(
    connection.refresh_token_ciphertext, connection.refresh_token_iv,
  );
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("GOOGLE_CLIENT_ID"),
      client_secret: env("GOOGLE_CLIENT_SECRET"),
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const tokens = await response.json();
  if (!response.ok || !tokens.access_token) throw new Error("운영자 Google Drive 인증을 갱신하지 못했습니다.");
  cachedAccessToken = tokens.access_token as string;
  cachedAccessTokenExpiresAt = Date.now() + Number(tokens.expires_in || 3600) * 1000;
  return cachedAccessToken;
}

async function getLockedJob(service: ReturnType<typeof serviceClient>, jobId: string, workerId: string) {
  const { data: job, error } = await service.from("solit_lecture_analysis_jobs")
    .select("id,lecture_id,status,locked_by,locked_until")
    .eq("id", jobId).eq("locked_by", workerId).eq("status", "processing").maybeSingle();
  if (error || !job || !job.locked_until || new Date(job.locked_until).getTime() <= Date.now()) {
    throw new Error("분석 작업의 임대 시간이 끝났거나 소유권이 없습니다.");
  }
  return job;
}

async function downloadChunk(
  service: ReturnType<typeof serviceClient>, jobId: string, workerId: string, start: number, end: number,
) {
  const job = await getLockedJob(service, jobId, workerId);
  const { data: lecture, error } = await service.from("lectures")
    .select("drive_file_id,storage_provider,storage_path,size_bytes")
    .eq("id", job.lecture_id).maybeSingle();
  if (error || !lecture) throw new Error("분석 대상 강의 정보를 찾을 수 없습니다.");
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start
    || end - start + 1 > MAX_CHUNK_BYTES || end >= Number(lecture.size_bytes)) {
    throw new Error("영상 다운로드 범위가 올바르지 않습니다.");
  }

  const range = `bytes=${start}-${end}`;
  let upstream: Response;
  if (lecture.storage_provider === "google_drive" && lecture.drive_file_id) {
    const token = await driveAccessToken(service);
    upstream = await fetch(
      `${DRIVE_API}/files/${encodeURIComponent(lecture.drive_file_id)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}`, Range: range } },
    );
  } else if (lecture.storage_path) {
    const path = String(lecture.storage_path).split("/").map(encodeURIComponent).join("/");
    upstream = await fetch(`${env("SUPABASE_URL")}/storage/v1/object/authenticated/lecture-videos/${path}`, {
      headers: {
        apikey: env("SUPABASE_SERVICE_ROLE_KEY"),
        Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`,
        Range: range,
      },
    });
  } else {
    throw new Error("영상 저장 위치를 확인할 수 없습니다.");
  }

  if (upstream.status !== 206 || !upstream.body) {
    await upstream.body?.cancel().catch(() => {});
    console.error("Video range download failed", upstream.status, job.lecture_id);
    return json({ error: "영상 일부를 가져오지 못했습니다. 다시 시도해 주세요." }, 502);
  }
  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Cache-Control": "no-store",
    "Accept-Ranges": "bytes",
    "Content-Length": String(end - start + 1),
  });
  const contentRange = upstream.headers.get("Content-Range");
  if (contentRange) headers.set("Content-Range", contentRange);
  return new Response(upstream.body, { status: 206, headers });
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

async function sendAnalysisCompleteEmail(service: ReturnType<typeof serviceClient>, jobId: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY")?.trim();
  const from = Deno.env.get("ANALYSIS_EMAIL_FROM")?.trim();
  if (!apiKey || !from) {
    console.warn("Analysis email not sent: RESEND_API_KEY or ANALYSIS_EMAIL_FROM is not configured.");
    return;
  }

  const { data: job, error: jobError } = await service.from("solit_lecture_analysis_jobs")
    .select("lecture_id").eq("id", jobId).maybeSingle();
  if (jobError || !job) throw new Error("완료된 분석 작업의 강의를 찾지 못했습니다.");

  const { data: lecture, error: lectureError } = await service.from("lectures")
    .select("teacher_id,title").eq("id", job.lecture_id).maybeSingle();
  if (lectureError || !lecture) throw new Error("완료된 강의 정보를 찾지 못했습니다.");

  const { data: userResult, error: userError } = await service.auth.admin.getUserById(lecture.teacher_id);
  const recipient = userResult?.user?.email;
  if (userError || !recipient) throw new Error("분석 완료 알림을 받을 강사 이메일을 찾지 못했습니다.");

  const appUrl = Deno.env.get("SOLIT_APP_URL")?.trim()
    || "https://solve-like-my-teacher.netlify.app/app.html#teacher-dashboard";
  const title = String(lecture.title);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [recipient],
      subject: `강의 분석이 완료됐습니다 · ${title}`,
      html: `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#20332c"><h2>강의 분석이 완료됐습니다</h2><p><strong>${escapeHtml(title)}</strong> 강의 분석을 마쳤습니다.</p><p><a href="${escapeHtml(appUrl)}" style="display:inline-block;padding:12px 18px;border-radius:8px;background:#245941;color:#fff;text-decoration:none">강사 화면에서 확인하기</a></p><p style="color:#68756e;font-size:13px">SoLiT</p></div>`,
      text: `강의 분석이 완료됐습니다.\n\n${title} 강의 분석을 마쳤습니다.\n강사 화면에서 확인하기: ${appUrl}\n`,
    }),
  });
  if (!response.ok) throw new Error(`Resend returned HTTP ${response.status}`);
}

async function handleAction(request: Request) {
  const body = await request.json().catch(() => ({}));
  const service = serviceClient();
  const action = String(body.action || "");
  const workerId = String(body.workerId || "");

  const grants = grantStore(service);
  const requireCleanup = async () => {
    const {data,error} = await service.from("solit_system_health").select("status,checked_at")
      .eq("component","drive_cleanup").maybeSingle();
    if (error || data?.status!=="operational" || !(Date.parse(data.checked_at)>Date.now()-30*60000))
      throw new ReaderError("cleanup_not_ready");
  };
  const reader = () => readerConfig(Deno.env.get("SOLIT_DRIVE_READER_EMAIL"),body.reader);
  const denied = (err:unknown) => {
    const reason = err instanceof ReaderError ? err.message : "drive_auth_or_transport_error";
    console.warn("Drive reader operation failed",action,reason);
    return json({direct:false,reason});
  };
  if (action === "drive_reader_probe") {
    try {
      const email = reader();
      await requireCleanup();
      const payload = "solit-health-" + crypto.randomUUID();
      await driveRoundtrip(service,payload,async (token,id)=>{
        const test = {id,teacher_id:id,drive_file_id:id,size_bytes:payload.length};
        await driveReader(token,test,email,false,grants,payload);
        await driveReader(token,test,email,true,grants,payload);
      });
      return json({direct:true});
    } catch (err) { return denied(err); }
  }

  if (action === "health_drive_probe") {
    const payload = String(body.payload || "");
    if (!/^solit-health-[0-9a-f-]{36}$/.test(payload)) return json({error:"Invalid probe"},400);
    try { return json({payload:await driveRoundtrip(service,payload)}); }
    catch { return json({error:"Drive roundtrip failed"},502); }
  }

  if (action === "modal_tick") {
    if (!/^[0-9a-f-]{36}$/i.test(workerId)) return json({error:"Invalid scheduler"},400);
    const {data,error}=await service.rpc("solit_modal_tick",{p_id:workerId});
    if (error) return json({error:"Modal queue lookup failed"},500);
    return json(data);
  }

  if (action === "health_target") {
    const {data,error} = await service.from("solit_analysis_worker_presence")
      .select("worker_id").gt("last_seen",new Date(Date.now()-120000).toISOString())
      .order("worker_type",{ascending:false}).order("last_seen",{ascending:false}).limit(1).maybeSingle();
    if (error) return json({error:"Worker lookup failed"},500);
    return json({active:data?.worker_id === workerId});
  }

  if (action === "health_report" || action === "worker_presence") {
    const workerType = body.workerType;
    if (!/^[0-9a-f-]{36}$/i.test(workerId) || !["local","modal","vessl"].includes(workerType)) {
      return json({error:"Invalid worker"},400);
    }
    const presence = service.from("solit_analysis_worker_presence");
    if (action === "health_report") {
      const component = String(body.component || "");
      if (!["drive_roundtrip","worker_gemini","worker_stt"].includes(component))
        return json({error:"Invalid component"},400);
      const provider = component === "worker_stt" ?
        (["local","cloudflare","groq","deepinfra"].includes(body.provider) ? body.provider : "unknown") : undefined;
      const {error} = await presence.update({
        [component]: {ok:body.ok === true, checked_at:new Date().toISOString(), provider}
      }).eq("worker_id",workerId).eq("worker_type",workerType);
      if (error) return json({error:"Health report failed"},500);
      return json({ok:true});
    }
    if (body.active === false) {
      const {error} = await presence.delete().eq("worker_id",workerId).eq("worker_type",workerType);
      if (error) throw new Error("워커 종료 상태 저장 실패");
      return json({ok:true});
    }
    const {error} = await presence.upsert({
      worker_id:workerId, worker_type:workerType, last_seen:new Date().toISOString()
    },{onConflict:"worker_id"});
    if (error) throw new Error("워커 상태 저장 실패");
    return json({ok:true});
  }

  if (action === "claim") {
    if (!/^[0-9a-f]{64}$/i.test(Deno.env.get("SOLIT_ANALYSIS_KEY") || "")) {
      return json({ error: "분석 저장 설정을 확인해 주세요." }, 503);
    }
    if (!/^[0-9a-f-]{36}$/i.test(workerId)) return json({ error: "분석 프로그램 ID가 올바르지 않습니다." }, 400);
    const workerType = String(body.workerType || "");
    if (workerType !== "local" && workerType !== "modal" && workerType !== "vessl") {
      return json({ error: "분석 프로그램 유형이 올바르지 않습니다." }, 400);
    }
    const { data, error } = await service.rpc("claim_lecture_analysis_job", {
      p_worker_id: workerId, p_worker_type: workerType,
    });
    if (error) throw new Error("분석 대기열을 확인하지 못했습니다.");
    return json({ job: data || null });
  }

  const jobId = String(body.jobId || "");
  if (!/^[0-9a-f-]{36}$/i.test(jobId) || !/^[0-9a-f-]{36}$/i.test(workerId)) {
    return json({ error: "분석 작업 정보가 올바르지 않습니다." }, 400);
  }

  if (action === "drive_access" || action === "drive_release") {
    const job = await getLockedJob(service, jobId, workerId);
    let email:string;
    try { email = reader(); } catch (err) { return denied(err); }
    const {data:lecture,error} = await service.from("lectures")
      .select("id,teacher_id,drive_file_id,storage_provider,size_bytes")
      .eq("id",job.lecture_id).maybeSingle();
    if (error || !lecture) return json({error:"Lecture unavailable"},404);
    if (lecture.storage_provider !== "google_drive" || !lecture.drive_file_id)
      return json({direct:false,reason:"not_drive_file"});
    try {
      if (action==="drive_access") await requireCleanup();
      await driveReader(await driveAccessToken(service),lecture,email,action==="drive_release",
                        grants,jobId+":"+workerId);
      return json({direct:true,fileId:lecture.drive_file_id});
    } catch (err) { return denied(err); }
  }

  if (action === "download") {
    const start = Number(request.headers.get("X-Byte-Start"));
    const end = Number(request.headers.get("X-Byte-End"));
    return await downloadChunk(service, jobId, workerId, start, end);
  }

  if (action === "heartbeat") {
    const { data, error } = await service.rpc("heartbeat_lecture_analysis_job", {
      p_job_id: jobId, p_worker_id: workerId,
    });
    if (error || data !== true) return json({ error: "분석 작업 임대를 갱신하지 못했습니다." }, 409);
    return json({ ok: true });
  }

  if (action === "complete") {
    if (!body.profile || typeof body.profile !== "object" || Array.isArray(body.profile) || !Object.keys(body.profile).length) {
      return json({ error: "분석 프로필 형식이 올바르지 않습니다." }, 400);
    }
    const job = await getLockedJob(service, jobId, workerId);
    const key = Deno.env.get("SOLIT_ANALYSIS_KEY");
    const { error } = await service.rpc("complete_lecture_analysis_job", {
      p_job_id: jobId,
      p_worker_id: workerId,
      p_profile: seal(body.profile, "profile:" + job.lecture_id, key),
      p_validation_report: seal(body.validationReport || {}, "report:" + job.lecture_id, key),
    });
    if (error) return json({ error: "분석 결과를 저장하지 못했습니다." }, 409);
    // Failure here must not roll back the analysis or start another model run.
    try {
      await cleanupOriginals(service, () => driveAccessToken(service), jobId);
    } catch {
      console.warn("Original cleanup deferred to system-health");
    }
    try {
      await sendAnalysisCompleteEmail(service, jobId);
    } catch (notificationError) {
      console.error("Lecture analysis completed, but email notification failed:",
        notificationError instanceof Error ? notificationError.message : "unknown error");
    }
    return json({ ok: true });
  }

  if (action === "fail") {
    const message = String(body.error || "분석 중 오류가 발생했습니다.").slice(0, 1500);
    const { error } = await service.rpc("fail_lecture_analysis_job", {
      p_job_id: jobId, p_worker_id: workerId, p_error: message,
    });
    if (error) return json({ error: "분석 실패 상태를 저장하지 못했습니다." }, 409);
    return json({ ok: true });
  }

  return json({ error: "지원하지 않는 요청입니다." }, 400);
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST") return json({ error: "요청 방식을 확인해 주세요." }, 405);
  // Do not disclose missing worker secrets before authentication succeeds.
  try {
    if (!await authorized(request)) return json({ error: "요청 권한을 확인할 수 없습니다." }, 401);
  } catch {
    console.error("Analysis worker authentication configuration unavailable");
    return json({ error: "요청을 처리하지 못했습니다." }, 503);
  }
  try {
    return await handleAction(request);
  } catch (error) {
    console.error("Lecture worker request failed:", error instanceof Error ? error.message : "unknown error");
    return json({ error: error instanceof Error ? error.message : "요청을 처리하지 못했습니다." }, 500);
  }
});
