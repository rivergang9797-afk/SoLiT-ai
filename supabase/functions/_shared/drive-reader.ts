export class ReaderError extends Error {}

export function readerConfig(configured:string | undefined, supplied:unknown) {
  const email = configured?.trim().toLowerCase();
  if (!email) throw new ReaderError("reader_secret_missing");
  if (!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))
    throw new ReaderError("reader_secret_invalid");
  if (email !== supplied) throw new ReaderError("reader_email_mismatch");
  return email;
}

async function failure(stage:string, response:Response) {
  const body = await response.json().catch(()=>null);
  const error = body?.error;
  const reason = error?.errors?.[0]?.reason ?? error?.status;
  const suffix = typeof reason === "string" && /^[a-zA-Z0-9_]{1,64}$/.test(reason) ? reason : "unknown";
  const hint = /expir/i.test(String(error?.message || "")) ? "_expiration" : "";
  return new ReaderError(stage + "_" + response.status + "_" + suffix + hint);
}

type Lecture = {id:string; teacher_id:string; drive_file_id:string; size_bytes:number};
type Grant = {file_id:string; grant_id:string; owner_key:string; reader_email:string; permission_id:string|null};
type Permission = {id:string; type:string; role:string; emailAddress?:string; expirationTime?:string;
  permissionDetails?: {inherited:boolean}[]};

function drive(token:string, fileId:string) {
  const base = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId);
  const headers = {Authorization:"Bearer " + token, "Content-Type":"application/json"};
  return (path:string, options:RequestInit={}) => fetch(base+path, {
    ...options, headers, signal:AbortSignal.timeout(12000),
  });
}

const fields = "permissions(id,type,emailAddress,role,expirationTime,permissionDetails(inherited))";
function findReader(file:{permissions?:Permission[]}, email:string) {
  if (!Array.isArray(file.permissions)) throw new ReaderError("permissions_unavailable");
  return file.permissions.find(p=>p.emailAddress?.toLowerCase()===email);
}

export function grantStore(service:any) {
  const table = () => service.from("solit_drive_reader_grants");
  async function read(query:any) {
    const {data,error} = await query;
    if (error) throw new ReaderError("grant_registry_unavailable");
    return data;
  }
  return {
    async reserve(file_id:string, owner_key:string, reader_email:string):Promise<Grant> {
      return read(table().insert({file_id,owner_key,reader_email}).select().single());
    },
    async save(g:Grant, permission_id:string) {
      await read(table().update({permission_id}).eq("grant_id",g.grant_id).select("grant_id").single());
    },
    async lookup(file:string, owner:string):Promise<Grant|null> {
      return read(table().select("*").eq("file_id",file).eq("owner_key",owner).maybeSingle());
    },
    async due():Promise<Grant[]> {
      const now = new Date().toISOString();
      return read(table().select("*").lte("cleanup_at",now).lt("claimed_until",now)
        .order("cleanup_at").limit(11));
    },
    async claim(g:Grant) {
      const now = Date.now();
      return !!await read(table().update({claimed_until:new Date(now+90000).toISOString()})
        .eq("grant_id",g.grant_id).lt("claimed_until",new Date(now).toISOString())
        .select("grant_id").maybeSingle());
    },
    async finish(g:Grant) {
      await read(table().delete().eq("grant_id",g.grant_id));
    },
  };
}
type Store = ReturnType<typeof grantStore>;

async function revoke(token:string, store:Store, g:Grant) {
  // Serialize immediate release and sweep. Keep the row until Google confirms deletion.
  if (!await store.claim(g)) throw new ReaderError("cleanup_in_progress");
  const call = drive(token,g.file_id);
  const response = await call("?fields="+fields);
  // The test fixture is hard-deleted by driveRoundtrip even on failure.
  if (response.status===404 && g.owner_key.startsWith("solit-health-")) {
    await store.finish(g);
    return;
  }
  if (!response.ok) throw await failure("cleanup_metadata",response);
  const permission = findReader(await response.json(),g.reader_email);
  if (permission) {
    if (!permission.id || (g.permission_id && permission.id!==g.permission_id) ||
        permission.type!=="user" || permission.role!=="reader" || permission.expirationTime ||
        permission.permissionDetails?.some(d=>d.inherited))
      throw new ReaderError("cleanup_permission_conflict");
    const result = await call("/permissions/"+encodeURIComponent(permission.id),{method:"DELETE"});
    if (!result.ok && result.status!==404) throw await failure("revoke",result);
  }
  await store.finish(g);
}

export async function cleanupReaders(token:string,store:Store) {
  const grants = await store.due();
  const results = await Promise.allSettled(grants.slice(0,10).map(g=>revoke(token,store,g)));
  if (grants.length>10 || results.some(r=>r.status==="rejected"))
    throw new ReaderError("reader_cleanup_pending");
  return results.length;
}

export async function driveReader(token:string, lecture:Lecture, email:string, release:boolean,
                                  store:Store, owner:string) {
  const id = lecture.drive_file_id;
  if (release) {
    const grant = await store.lookup(id,owner);
    if (grant) await revoke(token,store,grant);
    return;
  }
  const call = drive(token,id);
  const metadata = await call("?fields=size,trashed,appProperties,"+fields);
  if (!metadata.ok) throw await failure("metadata",metadata);
  const file = await metadata.json();
  if (file.trashed || Number(file.size)!==Number(lecture.size_bytes))
    throw new ReaderError("file_size_or_trash_mismatch");
  if (file.appProperties?.solitLectureId!==lecture.id ||
      file.appProperties?.solitTeacherId!==lecture.teacher_id)
    throw new ReaderError("file_owner_or_lecture_mismatch");
  if (findReader(file,email)) throw new ReaderError("existing_permission_conflict");

  // Record intent before calling Google, including when POST succeeds but its response is lost.
  const grant = await store.reserve(id,owner,email);
  const result = await call("/permissions?sendNotificationEmail=false&fields=id,role",{
    method:"POST",body:JSON.stringify({type:"user",role:"reader",emailAddress:email}),
  });
  if (!result.ok) {
    if ([400,401,403,404].includes(result.status)) await store.finish(grant);
    throw await failure("grant",result);
  }
  const granted = await result.json();
  if (!granted.id || granted.role!=="reader") throw new ReaderError("unexpected_grant");
  try {
    await store.save(grant,granted.id);
  } catch (error) {
    await revoke(token,store,{...grant,permission_id:granted.id});
    throw error;
  }
}
