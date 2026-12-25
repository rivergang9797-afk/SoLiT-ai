// Node 24+. Verify all existing envelopes before migrating any plaintext.
import {seal,unseal} from '../supabase/functions/_shared/analysis-crypto.ts'
const {SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY:token,SOLIT_ANALYSIS_KEY:key}=process.env
const url=new URL('/rest/v1/lecture_analysis_results',SUPABASE_URL)
if(url.protocol!=='https:' || !token) throw Error('Missing HTTPS project URL or service key')
seal({},'check',key)
async function request(filters,patch){
  url.search=new URLSearchParams(filters)
  const res=await fetch(url,{method:patch?'PATCH':'GET',redirect:'error',
    headers:{apikey:token,Authorization:'Bearer '+token,'Content-Type':'application/json',Prefer:'return=representation'},
    body:patch?JSON.stringify(patch):undefined})
  if(!res.ok) throw Error('Migration request failed '+res.status)
  return res.json()
}
async function scan(write){
  let last='',count=0
  for(;;){
    const rows=await request({select:'lecture_id,profile,validation_report,analyzed_at',order:'lecture_id.asc',
      limit:'20',...(last?{lecture_id:'gt.'+last}:{})})
    if(!rows.length)return count
    for(const row of rows){
      last=row.lecture_id
      const patch={}
      for(const [field,label] of [['profile','profile'],['validation_report','report']]){
        const context=label+':'+last
        const value=unseal(row[field],context,key)
        if(row[field]._solitEncrypted!==1)patch[field]=seal(value,context,key)
      }
      if(!Object.keys(patch).length)continue
      count++
      if(write){
        const result=await request({lecture_id:'eq.'+last,analyzed_at:'eq.'+row.analyzed_at},patch)
        if(result.length!==1)throw Error('Concurrent modification. Recheck before retrying.')
      }
    }
  }
}
console.log('Rows requiring encryption:',await scan(false))
if(process.argv.includes('--apply')){
  console.log('Updated:',await scan(true))
  if(await scan(false))throw Error('Plaintext remains')
  console.log('All records verified')
}
