import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}
function redirect(url: string) {
  return new Response(null, { status: 302, headers: { Location: url } });
}
function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`서버 환경변수 ${name}이 설정되지 않았습니다.`);
  return value;
}
function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
function base64Url(bytes: Uint8Array): string {
  return base64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function encryptToken(token: string) {
  const keyBytes = fromBase64(env("DRIVE_TOKEN_ENCRYPTION_KEY"));
  if (keyBytes.length !== 32) throw new Error("DRIVE_TOKEN_ENCRYPTION_KEY는 Base64로 인코딩한 32바이트 키여야 합니다.");
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(token));
  return { ciphertext: base64(new Uint8Array(encrypted)), iv: base64(iv) };
}
async function decryptToken(ciphertext: string, ivText: string): Promise<string> {
  const keyBytes = fromBase64(env("DRIVE_TOKEN_ENCRYPTION_KEY"));
  if (keyBytes.length !== 32) throw new Error("DRIVE_TOKEN_ENCRYPTION_KEY 설정이 올바르지 않습니다.");
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(ivText) }, key, fromBase64(ciphertext));
  return new TextDecoder().decode(plain);
}
function serviceClient() {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
async function userFromRequest(request: Request) {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) throw new Error("로그인 세션이 필요합니다.");
  const userClient = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: authorization } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) throw new Error("로그인 세션을 확인할 수 없습니다.");
  return user;
}
function isDriveOperator(userId: string) {
  return userId === env("DRIVE_OPERATOR_USER_ID");
}
function appRedirect(status: "connected" | "error", message: string) {
  const target = new URL(env("GOOGLE_DRIVE_APP_REDIRECT_URL"));
  target.searchParams.set("drive", status);
  if (status === "error") target.searchParams.set("drive_message", message.slice(0, 180));
  return target.toString();
}
async function startConnection(request: Request) {
  const user = await userFromRequest(request);
  if (!isDriveOperator(user.id)) throw new Error("SoLiT 운영자 계정만 공용 Google Drive를 연결할 수 있습니다.");
  const state = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const stateHash = await sha256(state);
  const service = serviceClient();
  await service.from("google_drive_oauth_states").delete().lt("expires_at", new Date().toISOString());
  const { error } = await service.from("google_drive_oauth_states").insert({
    state_hash: stateHash,
    operator_user_id: user.id,
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  if (error) throw new Error("Drive 연결 상태를 시작하지 못했습니다.");

  const url = new URL(GOOGLE_AUTH_URL);
  url.search = new URLSearchParams({
    client_id: env("GOOGLE_CLIENT_ID"),
    redirect_uri: env("GOOGLE_REDIRECT_URI"),
    response_type: "code",
    scope: `openid email ${DRIVE_SCOPE}`,
    access_type: "offline",
    prompt: "consent",
    state,
  }).toString();
  return json({ authorizationUrl: url.toString() });
}
async function handleCallback(request: Request) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  if (!state) return redirect(appRedirect("error", "OAuth state가 없습니다. 다시 연결해 주세요."));
  const service = serviceClient();
  const { data: operatorUserId, error: stateError } = await service.rpc(
    "consume_google_drive_oauth_state",
    { p_state_hash: await sha256(state) },
  );
  if (stateError || !operatorUserId || !isDriveOperator(operatorUserId)) return redirect(appRedirect("error", "연결 요청이 만료됐습니다. 다시 시도해 주세요."));

  const googleError = url.searchParams.get("error");
  if (googleError) return redirect(appRedirect("error", googleError === "access_denied" ? "Google Drive 연결이 취소됐습니다." : "Google 인증을 완료하지 못했습니다."));
  const code = url.searchParams.get("code");
  if (!code) return redirect(appRedirect("error", "Google 인증 코드를 받지 못했습니다."));

  try {
    const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env("GOOGLE_CLIENT_ID"),
        client_secret: env("GOOGLE_CLIENT_SECRET"),
        redirect_uri: env("GOOGLE_REDIRECT_URI"),
        grant_type: "authorization_code",
      }),
    });
    const tokens = await tokenResponse.json();
    if (!tokenResponse.ok) throw new Error("Google 토큰 교환에 실패했습니다.");

    let refreshToken = tokens.refresh_token as string | undefined;
    if (!refreshToken) {
      const { data: previous } = await service.from("solit_google_drive_connection")
        .select("refresh_token_ciphertext,refresh_token_iv").eq("singleton", true).maybeSingle();
      if (previous) refreshToken = await decryptToken(previous.refresh_token_ciphertext, previous.refresh_token_iv);
    }
    if (!refreshToken) throw new Error("Google이 장기 연결 토큰을 반환하지 않았습니다. 연결을 다시 시도해 주세요.");

    const userInfoResponse = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    const userInfo = await userInfoResponse.json();
    if (!userInfoResponse.ok || !userInfo.email) throw new Error("연결된 Google 계정을 확인할 수 없습니다.");
    const encrypted = await encryptToken(refreshToken);
    const { error: saveError } = await service.from("solit_google_drive_connection").upsert({
      singleton: true,
      google_email: userInfo.email,
      refresh_token_ciphertext: encrypted.ciphertext,
      refresh_token_iv: encrypted.iv,
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    if (saveError) throw new Error("암호화된 연결 정보를 저장하지 못했습니다.");
    return redirect(appRedirect("connected", ""));
  } catch (error) {
    console.error("Google Drive OAuth callback failed:", error instanceof Error ? error.message : "unknown error");
    return redirect(appRedirect("error", error instanceof Error ? error.message : "Google Drive 연결에 실패했습니다."));
  }
}
async function connectionAction(request: Request, action: string) {
  const user = await userFromRequest(request);
  const service = serviceClient();
  if (action === "status") {
    if (!isDriveOperator(user.id)) return json({ isOperator: false, connected: false });
    const { data, error } = await service.from("solit_google_drive_connection")
      .select("google_email,connected_at").eq("singleton", true).maybeSingle();
    if (error) throw new Error("Drive 연결 상태를 불러오지 못했습니다.");
    return json({ isOperator: true, connected: Boolean(data), email: data?.google_email || null, connectedAt: data?.connected_at || null });
  }
  if (!isDriveOperator(user.id)) throw new Error("SoLiT 운영자 계정만 공용 Google Drive를 관리할 수 있습니다.");
  if (action === "disconnect") {
    const { data, error } = await service.from("solit_google_drive_connection")
      .select("refresh_token_ciphertext,refresh_token_iv").eq("singleton", true).maybeSingle();
    if (error) throw new Error("Drive 연결을 확인하지 못했습니다.");
    if (data) {
      const token = await decryptToken(data.refresh_token_ciphertext, data.refresh_token_iv);
      try {
        await fetch(GOOGLE_REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token }),
        });
      } catch { /* Remove the local credential even if Google's revoke endpoint is unavailable. */ }
      const { error: deleteError } = await service.from("solit_google_drive_connection").delete().eq("singleton", true);
      if (deleteError) throw new Error("Drive 연결 정보를 삭제하지 못했습니다.");
    }
    return json({ connected: false });
  }
  return json({ error: "지원하지 않는 요청입니다." }, 400);
}
Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.searchParams.has("code") || url.searchParams.has("error"))) {
      return await handleCallback(request);
    }
    if (request.method !== "POST") return json({ error: "요청 방식을 확인해 주세요." }, 405);
    const body = await request.json().catch(() => ({}));
    if (body.action === "start") return await startConnection(request);
    return await connectionAction(request, String(body.action || ""));
  } catch (error) {
    const message = error instanceof Error ? error.message : "요청을 처리하지 못했습니다.";
    const status = message.includes("로그인") ? 401 : message.includes("운영자 계정") ? 403 : 500;
    return json({ error: message }, status);
  }
});
