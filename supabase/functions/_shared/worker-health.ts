type Probe = { ok: boolean; checked_at: string; provider?: string };
type Worker = {
  worker_type: "local" | "modal" | "vessl";
  last_seen: string;
  drive_roundtrip?: Probe;
  worker_gemini?: Probe;
  worker_stt?: Probe;
};

export function workerChecks(rows: Worker[] | null, now = Date.now()) {
  const checked_at = new Date(now).toISOString();
  const results = [];
  let active: Worker | undefined;
  // Match claim_lecture_analysis_job's VESSL priority and two-minute cutoff.
  for (const component of ["vessl", "modal", "local"] as const) {
    const latest = rows?.filter(r => r.worker_type === component &&
      Date.parse(r.last_seen) > now - 120000)
      .sort((a,b) => Date.parse(b.last_seen) - Date.parse(a.last_seen))[0];
    active ??= latest;
    results.push({component, checked_at, status: latest ? "operational" : rows ? "offline" : "unknown",
      detail: latest ? "최근 2분 이내 생존 신호 확인" : rows ? "생존 신호 없음" : "조회 실패"});
  }
  results.push({component:"worker", checked_at, status: active ? "operational" : rows ? "offline" : "unknown",
    detail: active ? "작업 우선 워커 · " + active.worker_type : rows ? "온라인 워커 없음" : "조회 실패"});
  for (const [component, ttl] of [["drive_roundtrip",75],["worker_gemini",45],["worker_stt",45]] as const) {
    const report = active?.[component];
    const fresh = report && Date.parse(report.checked_at) > now - ttl * 60000;
    const label = [active?.worker_type, report?.provider].filter(Boolean).join(" / ");
    results.push({component, checked_at: fresh ? report.checked_at : checked_at,
      status: fresh ? (report.ok ? "operational" : "offline") : "unknown",
      detail: fresh ? label + (report.ok ? " 요청 성공" : " 점검 실패") :
        active ? active.worker_type + " 점검 대기 또는 결과 만료" : "활성 워커 미확인"});
  }
  return results;
}
