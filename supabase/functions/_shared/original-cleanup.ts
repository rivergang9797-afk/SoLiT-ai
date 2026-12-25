type Original = {lecture_id:string;teacher_id:string;file_id:string;bytes:number;folder_id:string};
export async function eraseOriginal(row:Original,token:string,http:typeof fetch=fetch) {
  if (!token || !row.folder_id || !row.teacher_id || !row.lecture_id ||
      !/^[A-Za-z0-9_-]+$/.test(row.file_id) || !Number.isSafeInteger(row.bytes) || row.bytes<=0)
    throw Error("Invalid original metadata");
  const url="https://www.googleapis.com/drive/v3/files/"+row.file_id;
  const request=(suffix:string,method:string)=>http(url+suffix,{
    method,redirect:"error",headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(8000)
  });
  const meta=await request("?fields=id,size,mimeType,parents,appProperties,ownedByMe","GET");
  // Drive also returns 404 when access is lost. Never certify deletion on that basis.
  if(meta.status===404)return "unconfirmed";
  if(!meta.ok)throw Error("Drive lookup failed");
  const f=await meta.json();
  if(f.id!==row.file_id || f.ownedByMe!==true || !f.mimeType ||
     f.mimeType.startsWith("application/vnd.google-apps.") || Number(f.size)!==row.bytes ||
     !Array.isArray(f.parents) || !f.parents.includes(row.folder_id) ||
     f.appProperties?.solitLectureId!==row.lecture_id || f.appProperties?.solitTeacherId!==row.teacher_id)
    throw Error("Drive original mismatch");
  const result=await request("","DELETE");
  if(result.status===404)return "unconfirmed";
  if(result.status!==204 && result.status!==200)throw Error("Drive deletion failed");
  return "deleted";
}

export async function cleanupOriginals(service:any,getToken:()=>Promise<string>,jobId:string|null=null) {
  const {data,error}=await service.rpc("claim_original_cleanup",{p_job_id:jobId});
  if(error)throw Error("Cannot claim originals");
  if(!data.length)return 0;
  const token=getToken();
  const outcomes=await Promise.allSettled(data.map(async(row:Original)=>{
    let state="retry";
    try { state=await eraseOriginal(row,await token); } catch { /* retry via system-health */ }
    const patch=state==="deleted"
      ? {original_state:state,original_deleted_at:new Date().toISOString(),drive_file_id:null}
      : {original_state:state,original_next_attempt:new Date(Date.now()+240000).toISOString()};
    const saved=await service.from("lectures").update(patch).eq("id",row.lecture_id)
      .eq("teacher_id",row.teacher_id).eq("drive_file_id",row.file_id)
      .eq("original_state","pending").select("id").maybeSingle();
    if(saved.error || !saved.data || state!=="deleted")throw Error("Original cleanup incomplete");
  }));
  if(outcomes.some(r=>r.status==="rejected"))throw Error("Original cleanup pending");
  return outcomes.length;
}
