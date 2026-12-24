"""Replay saved teacher previews with only the review request billed."""
import sys, os, json, time, base64
from pathlib import Path
from unittest.mock import patch
import httpx
from dotenv import load_dotenv
here=Path(__file__).resolve().parents[2]/"work/flash009"
root=here.parents[1]
sys.path.insert(0,str(root))
from experiments.answer_review import worker
load_dotenv(root/'.env')
prompt=(root/'experiments/answer_review/review.ts').read_text().split('`')[1]
image=(root/'data/lecture_tutor/homework/009.png').read_bytes()
complete=worker.complete
def strict_schema(node):
    schema = {**node, "type": node["type"].lower()}
    if "properties" in node:
        schema["additionalProperties"] = False
        schema["properties"] = {k: strict_schema(v) for k,v in node["properties"].items()}
    if "items" in node:
        schema["items"] = strict_schema(node["items"])
    return schema

def gpt_review(api, system, parts, config, timeout):
    payload = dict(model=target, store=False, instructions=system,
        reasoning={"effort":"medium"}, max_output_tokens=config["maxOutputTokens"],
        input=[{"role":"user","content":[
            {"type":"input_text","text":parts[0]["text"]},
            {"type":"input_image","image_url":"data:image/png;base64,"+parts[1]["inline_data"]["data"]}]}],
        text={"format":{"type":"json_schema","name":"review","strict":True,
                        "schema":strict_schema(config["responseSchema"])}})
    response=api.post("https://api.openai.com/v1/responses",json=payload,
        headers={"Authorization":"Bearer "+os.environ["OPENAI_API_KEY"]},timeout=timeout)
    response.raise_for_status()
    data=response.json()
    if data["status"]!="completed":
        raise ValueError("incomplete review")
    return "".join(c["text"] for m in data["output"] if m["type"]=="message"
                   for c in m["content"] if c["type"]=="output_text")

def run(index):
    item=rows[index]
    dest=out/f'{index}.json'
    if dest.exists():return
    record={'index':index,'model':target}
    def replay(client,model,system,parts,config,timeout,phase):
        if phase=='generate':return item['answer']
        assert system==prompt and base64.b64decode(parts[1]['inline_data']['data'])==image
        start=time.monotonic()
        def collect(response):
            if response.is_success:
                response.read()
                data=response.json()
                record.update(usage=data.get('usageMetadata',data.get('usage')),version=data.get('modelVersion',data.get('model')))
        with httpx.Client(event_hooks={'response':[collect]}) as api:
            raw=gpt_review(api,system,parts,config,timeout) if gpt else complete(api,target,system,parts,config,timeout,phase)
        record.update(seconds=round(time.monotonic()-start,2),review=json.loads(raw))
        return raw
    job=dict(model='unused',system='',parts=[{'text':''}],generationConfig={'maxOutputTokens':32768},
             reviewSystem=prompt,questionText='',imageUrl='https://local.invalid/image',mimeType='image/png')
    if item['kind']=='teacher_step_help':
        step=worker.STEP.split(rows[4]['answer'])[2]
        job.update(stepIndex=2)
        job['parts'].append({'text':f'[현재 단계]\n{step}\n\n[막힌 부분]\n이 단계 전체를 쉽게 설명해 주세요.'})
    with patch.object(worker,'complete',replay),httpx.Client(transport=httpx.MockTransport(lambda r:httpx.Response(200,content=image))) as local:
        try:
            record['answer']=worker.generate(local,job)
        except httpx.HTTPStatusError as e:
            print('HTTP',e.response.status_code,flush=True)
            try:print(e.response.json()['error']['status'])
            except Exception:pass
            raise SystemExit(1)
        except Exception as e:
            print(index,type(e).__name__,flush=True)
            if 'review' not in record:raise SystemExit(1)
            record['rejected']=True
    dest.write_text(json.dumps(record,ensure_ascii=False,indent=2))
rows=json.loads((here/'input.json').read_text())
gpt=sys.argv[1:2]==['--gpt']
if gpt and not os.getenv('OPENAI_API_KEY'):
    raise SystemExit('OPENAI_API_KEY missing')
pro=sys.argv[1:2]==['--pro']
target='gpt-6.2-sol' if gpt else 'gemini-3.1-pro-preview' if pro else 'gemini-3.6-flash'
out=here/'gpt' if gpt else here/'pro' if pro else here
out.mkdir(exist_ok=True)
for i in map(int,sys.argv[2 if pro or gpt else 1:]):run(i)
