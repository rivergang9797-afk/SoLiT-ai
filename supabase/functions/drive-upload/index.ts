import { eraseOriginal } from "../_shared/original-cleanup.ts";
import { publicUploadError } from "../_shared/public-errors.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const MEDIA_MIMES = new Set([
  "video/mp4", "video/quicktime", "video/webm",
  "audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg", "audio/flac", "audio/webm", "audio/aac",
]);
const VISUAL_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const MAX_IMAGE_BYTES = 10 * 1024 ** 2;
const MAX_PDF_BYTES = 100 * 1024 ** 2;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
}
function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`서버 환경변수 ${name}이 설정되지 않았습니다.`);
  return value;
}
function fromBase64(value: string) { return Uint8Array.from(atob(value), (char) => char.charCodeAt(0)); }
function serviceClient() {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { autoRefreshToken: false, persistSession: false } });
}
async function userFromRequest(request: Request) {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) throw new Error("로그인 세션이 필요합니다.");
  const client = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: authorization } }, auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) throw new Error("로그인 세션을 확인할 수 없습니다.");
  const { data: profile, error: profileError } = await client.from("profiles").select("role").eq("id", user.id).single();
  if (profileError) throw new Error("Teacher profile lookup failed: " + profileError.code);
  if (profile?.role !== "teacher") throw new Error("강사 계정만 강의 자료를 관리할 수 있습니다.");
  return { user, client };
}
async function decryptToken(ciphertext: string, ivText: string): Promise<string> {
  const keyBytes = fromBase64(env("DRIVE_TOKEN_ENCRYPTION_KEY"));
  if (keyBytes.length !== 32) throw new Error("Drive 암호화 키 설정이 올바르지 않습니다.");
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(ivText) }, key, fromBase64(ciphertext));
  return new TextDecoder().decode(plain);
}
async function driveAccessToken(service: ReturnType<typeof serviceClient>): Promise<string> {
  const { data: connection, error } = await service.from("solit_google_drive_connection")
    .select("refresh_token_ciphertext,refresh_token_iv").eq("singleton", true).maybeSingle();
  if (error || !connection) throw new Error("공용 Google Drive가 연결되지 않았습니다. 운영자에게 문의해 주세요.");
  const refreshToken = await decryptToken(connection.refresh_token_ciphertext, connection.refresh_token_iv);
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), refresh_token: refreshToken, grant_type: "refresh_token" }),
  });
  const tokens = await response.json();
  if (!response.ok || !tokens.access_token) throw new Error("공용 Google Drive 인증이 만료됐습니다. 운영자가 Drive를 다시 연결해 주세요.");
  return tokens.access_token as string;
}
async function driveRequest(token: string, url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error("Google Drive API error", response.status, detail.slice(0, 500));
    throw new Error(response.status === 403 ? "Google Drive 용량 또는 API 권한을 확인해 주세요." : "Google Drive 요청에 실패했습니다.");
  }
  return response;
}
async function createDriveFolder(token: string, name: string, parent?: string): Promise<string> {
  const body: Record<string, unknown> = { name, mimeType: FOLDER_MIME };
  if (parent) body.parents = [parent];
  const response = await driveRequest(token, `${DRIVE_API}/files?fields=id`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const folder = await response.json();
  if (!folder.id) throw new Error("Google Drive 폴더를 만들지 못했습니다.");
  return folder.id as string;
}
async function ensureDriveFolder(service: ReturnType<typeof serviceClient>, token: string, teacherId: string, folderId: string) {
  const { data: globalRoot, error: rootError } = await service.from("solit_google_drive_connection").select("root_folder_id").eq("singleton", true).maybeSingle();
  if (rootError) throw new Error("공용 Drive 폴더 정보를 읽지 못했습니다.");
  let rootId = globalRoot?.root_folder_id as string | null;
  if (!rootId) {
    rootId = await createDriveFolder(token, "SoLiT 강의 영상");
    const { error } = await service.from("solit_google_drive_connection").update({ root_folder_id: rootId }).eq("singleton", true).is("root_folder_id", null);
    if (error) throw new Error("공용 Drive 폴더 정보를 저장하지 못했습니다.");
    const { data: refreshed } = await service.from("solit_google_drive_connection").select("root_folder_id").eq("singleton", true).single();
    rootId = refreshed?.root_folder_id;
  }
  if (!rootId) throw new Error("Google Drive 루트 폴더를 확인하지 못했습니다.");
  const { data: teacherRoot, error: teacherRootError } = await service.from("solit_drive_teacher_roots").select("drive_folder_id").eq("teacher_id", teacherId).maybeSingle();
  if (teacherRootError) throw new Error("강사 Drive 폴더 정보를 읽지 못했습니다.");
  let teacherDriveId = teacherRoot?.drive_folder_id as string | null;
  if (!teacherDriveId) {
    teacherDriveId = await createDriveFolder(token, `강사 ${teacherId}`, rootId);
    const { error } = await service.from("solit_drive_teacher_roots").upsert({ teacher_id: teacherId, drive_folder_id: teacherDriveId });
    if (error) throw new Error("강사 Drive 폴더 정보를 저장하지 못했습니다.");
  }
  const { data: folder, error: folderError } = await service.from("teacher_lecture_folders")
    .select("id,folder_name,drive_folder_id").eq("id", folderId).eq("teacher_id", teacherId).single();
  if (folderError || !folder) throw new Error("선택한 강의 폴더를 찾을 수 없습니다.");
  let driveFolderId = folder.drive_folder_id as string | null;
  if (!driveFolderId) {
    driveFolderId = await createDriveFolder(token, folder.folder_name, teacherDriveId);
    const { error } = await service.from("teacher_lecture_folders").update({ drive_folder_id: driveFolderId }).eq("id", folderId).eq("teacher_id", teacherId);
    if (error) throw new Error("강의 폴더 정보를 저장하지 못했습니다.");
  }
  await driveRequest(token, `${DRIVE_API}/files/${encodeURIComponent(driveFolderId)}?fields=id`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: folder.folder_name }),
  });
  return { driveFolderId };
}
async function startUpload(request: Request) {
  const { user, client: userClient } = await userFromRequest(request);
  const body = await request.json();
  const title = String(body.title || "").trim();
  const folderId = String(body.folderId || "");
  const requestedFolderName = String(body.folderName || "").trim();
  const filename = String(body.filename || "").trim();
  const mimeType = String(body.mimeType || "");
  const sizeBytes = Number(body.sizeBytes);
  if (title.length < 1 || title.length > 160) throw new Error("강의 제목은 1~160자로 입력해 주세요.");
  if (!folderId || !filename || filename.length > 255) throw new Error("강의 폴더와 자료 파일을 확인해 주세요.");
  if (!MEDIA_MIMES.has(mimeType) && !VISUAL_MIMES.has(mimeType)) {
    throw new Error("지원하지 않는 강의 자료 형식입니다.");
  }
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new Error("자료 파일 크기를 확인할 수 없습니다.");
  const visualLimit = mimeType === "application/pdf" ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
  if (VISUAL_MIMES.has(mimeType) && sizeBytes > visualLimit) {
    throw new Error(`강의 자료는 파일당 ${visualLimit / 1024 ** 2} MiB까지 업로드할 수 있습니다.`);
  }

  const service = serviceClient();
  let folder: { id: string; folder_name: string } | null = null;
  let folderLookupError: { message: string } | null = null;
  if (/^[0-9a-f-]{36}$/i.test(folderId)) {
    const result = await userClient.from("teacher_lecture_folders").select("id,folder_name").eq("id", folderId).maybeSingle();
    folder = result.data; folderLookupError = result.error;
  }
  if (!folder && (requestedFolderName || !/^[0-9a-f-]{36}$/i.test(folderId))) {
    const folderName = requestedFolderName || folderId;
    const result = await userClient.from("teacher_lecture_folders").select("id,folder_name").eq("folder_name", folderName).maybeSingle();
    folder = result.data; folderLookupError = result.error;
  }
  if (folderLookupError) {
    console.error("Drive upload folder lookup failed", { teacherId: user.id, folderId, message: folderLookupError.message });
    throw new Error("강의 폴더 정보를 조회하지 못했습니다. 폴더 관리 화면을 새로고침한 뒤 다시 시도해 주세요.");
  }
  if (!folder) throw new Error("선택한 폴더가 현재 강사 계정에 등록되어 있지 않습니다. 폴더를 다시 선택해 주세요.");
  const token = await driveAccessToken(service);
  const { driveFolderId } = await ensureDriveFolder(service, token, user.id, folder.id);
  const lectureId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const safeFilename = filename.normalize("NFKC").replace(/[\\/\u0000-\u001f]/g, "_").slice(-240);
  const metadata = { name: `${lectureId}_${safeFilename}`, mimeType, parents: [driveFolderId], appProperties: { solitLectureId: lectureId, solitTeacherId: user.id } };
  const response = await driveRequest(token, `${DRIVE_UPLOAD}?uploadType=resumable&fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": mimeType, "X-Upload-Content-Length": String(sizeBytes) },
    body: JSON.stringify(metadata),
  });
  const uploadUrl = response.headers.get("Location");
  if (!uploadUrl || !uploadUrl.startsWith("https://www.googleapis.com/upload/drive/v3/files?")) throw new Error("Google Drive 업로드 세션을 만들지 못했습니다.");
  const { error: sessionError } = await service.rpc("reserve_lecture_upload", {
    p_session_id: sessionId, p_lecture_id: lectureId, p_teacher_id: user.id, p_folder_id: folder.id,
    p_drive_folder_id: driveFolderId, p_title: title, p_original_filename: filename,
    p_mime_type: mimeType, p_size_bytes: sizeBytes, p_upload_session_uri: uploadUrl,
  });
  if (sessionError) {
    await fetch(uploadUrl, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    throw new Error(sessionError.message || "업로드 정보를 저장하지 못했습니다.");
  }
  return json({ uploadSessionId: sessionId, uploadUrl, lectureId });
}
async function completeUpload(request: Request) {
  const { user } = await userFromRequest(request);
  const body = await request.json();
  const sessionId = String(body.uploadSessionId || "");
  let driveFileId = String(body.driveFileId || "");
  if (!sessionId) throw new Error("업로드 완료 정보를 확인할 수 없습니다.");
  const service = serviceClient();
  const { data: session, error: sessionError } = await service.from("solit_drive_upload_sessions").select("*")
    .eq("id", sessionId).eq("teacher_id", user.id).single();
  if (sessionError || !session) throw new Error("업로드 세션이 만료됐거나 권한이 없습니다.");
  if (session.completed_at) return json({ completed: true, lectureId: session.lecture_id });
  if (new Date(session.expires_at).getTime() < Date.now()) throw new Error("업로드 세션이 만료됐습니다. 다시 업로드해 주세요.");
  const token = await driveAccessToken(service);
  if (!driveFileId) {
    if (!session.upload_session_uri) throw new Error("업로드 복구 정보를 찾지 못했습니다. 업로드 설정을 확인해 주세요.");
    const statusResponse = await fetch(session.upload_session_uri, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Range": `bytes */${session.size_bytes}` },
    });
    if (statusResponse.status === 308) {
      const range = statusResponse.headers.get("Range") || "";
      const lastByte = Number(range.match(/-(\d+)$/)?.[1] ?? -1);
      return json({ completed: false, nextByte: lastByte + 1 });
    }
    if (statusResponse.status === 404 || statusResponse.status === 410) throw new Error("Google Drive 업로드 세션이 만료됐습니다. 다시 업로드해 주세요.");
    if (statusResponse.status !== 200 && statusResponse.status !== 201) {
      const detail = await statusResponse.text().catch(() => "");
      console.error("Google Drive upload status check failed", statusResponse.status, detail.slice(0, 500));
      throw new Error("Google Drive에서 업로드 완료 여부를 확인하지 못했습니다.");
    }
    const uploaded = await statusResponse.json();
    driveFileId = String(uploaded.id || "");
    if (!driveFileId) throw new Error("Google Drive 완료 응답에서 파일 ID를 찾지 못했습니다.");
  }
  const response = await driveRequest(token, `${DRIVE_API}/files/${encodeURIComponent(driveFileId)}?fields=id,name,mimeType,size,parents,trashed,appProperties`);
  const file = await response.json();
  if (file.trashed || file.mimeType !== session.mime_type || Number(file.size) !== Number(session.size_bytes)
    || !Array.isArray(file.parents) || !file.parents.includes(session.drive_folder_id)
    || file.appProperties?.solitLectureId !== session.lecture_id || file.appProperties?.solitTeacherId !== user.id) {
    throw new Error("Drive에 저장된 파일 정보가 요청한 업로드와 일치하지 않습니다.");
  }
  const { data: folder, error: folderError } = await service.from("teacher_lecture_folders").select("folder_name").eq("id", session.folder_id).eq("teacher_id", user.id).single();
  if (folderError || !folder) throw new Error("강의 폴더가 삭제되어 업로드를 완료할 수 없습니다.");
  const { error: insertError } = await service.from("lectures").upsert({
    id: session.lecture_id, teacher_id: user.id, title: session.title, folder_name: folder.folder_name,
    original_state: "retained", storage_path: null, storage_provider: "google_drive", drive_file_id: driveFileId,
    original_filename: session.original_filename, mime_type: session.mime_type, size_bytes: session.size_bytes, status: "uploaded",
  }, { onConflict: "id", ignoreDuplicates: true });
  if (insertError) throw new Error("업로드된 영상을 강의 목록에 등록하지 못했습니다.");
  const { error: updateError } = await service.from("solit_drive_upload_sessions").update({ drive_file_id: driveFileId, completed_at: new Date().toISOString() }).eq("id", sessionId);
  if (updateError) console.error("Could not mark Drive upload session completed", updateError.message);
  return json({ completed: true, lectureId: session.lecture_id });
}
async function deleteLecture(request: Request, lectureId: unknown) {
  const { user } = await userFromRequest(request);
  if (typeof lectureId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(lectureId)) {
    return json({ error: "삭제할 강의를 확인해 주세요." }, 400);
  }
  const service = serviceClient();
  const { data: lecture, error: lookupError } = await service.from("lectures")
    .select("id,drive_file_id,storage_path,size_bytes")
    .eq("id", lectureId).eq("teacher_id", user.id).maybeSingle();
  if (lookupError) throw new Error("강의 정보를 확인하지 못했습니다.");
  if (!lecture) return json({ deleted: true });

  if (lecture.drive_file_id) {
    const { data: session, error: sessionError } = await service.from("solit_drive_upload_sessions")
      .select("drive_folder_id").eq("lecture_id", lecture.id).eq("teacher_id", user.id).maybeSingle();
    if (sessionError || !session?.drive_folder_id) throw new Error("원본 파일을 확인하지 못했습니다.");
    const state = await eraseOriginal({
      lecture_id: lecture.id, teacher_id: user.id, file_id: lecture.drive_file_id,
      bytes: Number(lecture.size_bytes), folder_id: session.drive_folder_id,
    }, await driveAccessToken(service));
    if (state !== "deleted") throw new Error("원본 파일을 삭제하지 못했습니다.");
    // Preserve the confirmed deletion if the subsequent cascade fails.
    const saved = await service.from("lectures").update({
      original_state: "deleted", original_deleted_at: new Date().toISOString(), drive_file_id: null,
    }).eq("id", lecture.id).eq("teacher_id", user.id).eq("drive_file_id", lecture.drive_file_id);
    if (saved.error) throw new Error("원본 삭제 상태를 저장하지 못했습니다.");
  } else if (lecture.storage_path) {
    const { error } = await service.storage.from("lecture-videos").remove([lecture.storage_path]);
    if (error) throw new Error("원본 파일을 삭제하지 못했습니다.");
  }

  const { error } = await service.from("lectures").delete().eq("id", lectureId).eq("teacher_id", user.id);
  if (error) throw new Error("강의 목록에서 삭제하지 못했습니다. 다시 시도해 주세요.");
  return json({ deleted: true });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "요청 방식을 확인해 주세요." }, 405);
  try {
    const body = await request.clone().json().catch(() => ({}));
    if (body.action === "start") return await startUpload(request);
    if (body.action === "delete") return await deleteLecture(request, body.lectureId);
    if (body.action === "complete") return await completeUpload(request);
    return json({ error: "지원하지 않는 요청입니다." }, 400);
  } catch (error) {
    const result = publicUploadError(error);
    console.error("Lecture upload request failed:", error instanceof Error ? error.message : "unknown");
    return json({ error: result.message }, result.status);
  }
});
