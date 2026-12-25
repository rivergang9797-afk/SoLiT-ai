import { unseal } from "../_shared/analysis-crypto.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { timingSafeEqual } from "node:crypto";

const encoder = new TextEncoder();
Deno.serve(async req => {
  const key = encoder.encode(Deno.env.get("SOLIT_ANSWER_WORKER_TOKEN") || "");
  const supplied = encoder.encode(req.headers.get("X-Answer-Token") || "");
  if (req.method !== "POST" || key.length < 32 || key.length !== supplied.length ||
      !timingSafeEqual(key, supplied)) return new Response(null, {status:401});
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    {auth:{persistSession:false,autoRefreshToken:false}});
  const jobs = () => db.from("solit_answer_jobs");
  const files = db.storage.from("question-images");
  const body = await req.json().catch(()=>null);
  const id = body?.job_id;
  const clean = async (job: {id:string;preview_path:string|null}) => {
    if (!job.preview_path) return;
    const {error} = await files.remove([job.preview_path]);
    if (!error) await jobs().update({preview_path:null}).eq("id",job.id);
  };
  const unavailable = () => new Response(null,{status:503});
  if (body?.action === "recover") {
    const {data,error} = await db.rpc("solit_answer_recovery");
    if (error) return unavailable();
    const {data:pending} = await jobs().select("id,preview_path").not("preview_path","is",null)
      .in("status",["answered","failed"]).limit(20);
    await Promise.allSettled((pending || []).map(clean));
    return Response.json({ids:data});
  }
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return new Response(null,{status:400});
  if (body.action === "claim") {
    const {data,error} = await jobs().update({status:"running"}).eq("id",id).eq("status","queued")
      .select("payload").maybeSingle();
    if (error) return unavailable();
    if (!data) return Response.json({job:null});
    const {imagePath,...job} = data.payload;
    try {
      job.parts = unseal(job.parts, "parts:" + id.toLowerCase(), Deno.env.get("SOLIT_ANALYSIS_KEY"));
    } catch {
      await jobs().update({status:"failed"}).eq("id",id).eq("status","running");
      return unavailable();
    }
    if (imagePath) {
      const signed = await files.createSignedUrl(imagePath,120);
      if (signed.error) {
        await jobs().update({status:"failed"}).eq("id",id).eq("status","running");
        return Response.json({job:null});
      }
      job.imageUrl = signed.data.signedUrl;
    }
    return Response.json({job},{headers:{"Cache-Control":"no-store"}});
  }
  if (body.action === "finish") {
    const answer = body.answer;
    if (!(answer === null || (typeof answer === "string" && answer.trim() && answer.length <= 200000)))
      return new Response(null,{status:400});
    const {data,error} = await jobs().update({status:answer ? "answered":"failed",answer})
      .eq("id",id).eq("status","running").select("id,preview_path").maybeSingle();
    if (error) return unavailable();
    if (data) await clean(data);
    return Response.json({saved:Boolean(data)});
  }
  return new Response(null,{status:400});
});
