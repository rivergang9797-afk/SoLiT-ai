// Health probes never create lecture records or access customer files.
const API = "https://www.googleapis.com/drive/v3";
function required(name: string) {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error("Drive configuration missing");
  return value;
}
function bytes(value: string) { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); }
async function request(url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Google Drive HTTP " + response.status);
  }
  return response;
}
// Deliberately bypass the worker's cached access token.
export async function freshDriveConnection(service: any) {
  const { data, error } = await service.from("solit_google_drive_connection")
    .select("refresh_token_ciphertext,refresh_token_iv,root_folder_id").eq("singleton", true).maybeSingle();
  if (error || !data) throw new Error("공용 Drive 연결을 읽을 수 없습니다.");
  const key = await crypto.subtle.importKey("raw", bytes(required("DRIVE_TOKEN_ENCRYPTION_KEY")), "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(data.refresh_token_iv)}, key, bytes(data.refresh_token_ciphertext));
  const tokens = await (await request("https://oauth2.googleapis.com/token", {
    method:"POST",body:new URLSearchParams({client_id:required("GOOGLE_CLIENT_ID"),client_secret:required("GOOGLE_CLIENT_SECRET"),
      refresh_token:new TextDecoder().decode(plaintext),grant_type:"refresh_token"})
  })).json();
  if (!tokens.access_token) throw new Error("Drive OAuth 갱신 실패");
  return { token: String(tokens.access_token), root: data.root_folder_id as string | null };
}
export async function checkDriveFolder({ token, root }: {token:string,root:string|null}) {
  if (!root) throw new Error("Drive 강의 저장 폴더가 아직 생성되지 않았습니다.");
  const folder = await (await request(`${API}/files/${encodeURIComponent(root)}?fields=mimeType,trashed,capabilities(canAddChildren)`, {
    headers:{Authorization:"Bearer "+token}
  })).json();
  if (folder.trashed || folder.mimeType !== "application/vnd.google-apps.folder" || !folder.capabilities?.canAddChildren)
    throw new Error("Drive 저장 폴더 또는 쓰기 권한 확인 실패");
}
export async function driveRoundtrip(service: any, payload: string, probe?: (token:string,id:string)=>Promise<void>) {
  const connection = await freshDriveConnection(service);
  await checkDriveFolder(connection);
  const headers = {Authorization:"Bearer "+connection.token};
  let id = "";
  // Preallocate an ID so cleanup can also run when upload completion is uncertain.
  const generated = await (await request(API+"/files/generateIds?count=1&space=drive", {headers})).json();
  id = generated.ids?.[0];
  if (!id) throw new Error("Drive 테스트 ID 생성 실패");
  try {
    const upload = await request("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", {
      method:"POST", headers:{...headers,"Content-Type":"application/json","X-Upload-Content-Type":"text/plain","X-Upload-Content-Length":String(payload.length)},
      body:JSON.stringify({id,name:"SoLiT-health-check-"+id,parents:[connection.root],mimeType:"text/plain",appProperties:{solitHealthProbe:"true", ...(probe ? {solitLectureId:id,solitTeacherId:id} : {})}})
    });
    const location = upload.headers.get("Location");
    if (!location || !location.startsWith("https://www.googleapis.com/upload/drive/v3/files?")) throw new Error("Drive 업로드 세션 생성 실패");
    const uploaded = await (await request(location,{method:"PUT",headers:{"Content-Type":"text/plain","Content-Range":`bytes 0-${payload.length-1}/${payload.length}`},body:payload})).json();
    if (uploaded.id !== id) throw new Error("Drive 테스트 파일 ID 불일치");
    if (probe) await probe(connection.token,id);
    const media = await request(`${API}/files/${encodeURIComponent(id)}?alt=media`, {headers:{...headers,Range:`bytes=0-${payload.length-1}`}});
    if (media.status !== 206) throw new Error("Drive 범위 다운로드 실패");
    const result = await media.text();
    if (result !== payload) throw new Error("Drive 테스트 파일 내용 불일치");
    return result;
  } finally {
    const cleanup = await fetch(`${API}/files/${encodeURIComponent(id)}`, {method:"DELETE",headers,signal:AbortSignal.timeout(12000)});
    if (!cleanup.ok && cleanup.status !== 404) throw new Error("Drive 테스트 파일 정리 실패");
  }
}
