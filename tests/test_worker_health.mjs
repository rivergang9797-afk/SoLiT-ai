import test from 'node:test';
import assert from 'node:assert/strict';
import {workerChecks} from '../supabase/functions/_shared/worker-health.ts';
const now = Date.now();
const iso = minutes => new Date(now - minutes * 60000).toISOString();
const local = {worker_type:'local', last_seen:iso(0),
  worker_stt:{checked_at:iso(1), provider:'cloudflare',ok:true}};
const vessl = {worker_type:'vessl',last_seen:iso(1)};
const check = rows => Object.fromEntries(workerChecks(rows,now).map(r=>[r.component,r]));
test('local fallback at two minutes',()=>{
  const r=check([local,{...vessl,last_seen:iso(2)}]);
  assert.equal(r.worker.status,'operational');
  assert.equal(r.vessl.status,'offline');
  assert.match(r.worker_stt.detail,/cloudflare/);
});
test('VESSL takes priority without borrowing local reports',()=>{
  const r=check([local,vessl]);
  assert.match(r.worker.detail,/vessl/);
  assert.equal(r.worker_stt.status,'unknown');
});
test('outage, lookup error, expired and failed checks',()=>{
  assert.equal(check([]).worker.status,'offline');
  assert.equal(check(null).worker.status,'unknown');
  assert.equal(check([{...local,worker_stt:{checked_at:iso(46),ok:true}}]).worker_stt.status,'unknown');
  assert.equal(check([{...local,worker_stt:{checked_at:iso(1),ok:false}}]).worker_stt.status,'offline');
});
test('Modal takes priority over local and falls back after two minutes',()=>{
  const modal={...local,worker_type:'modal'};
  assert.match(check([local,modal]).worker.detail,/modal/);
  assert.match(check([local,modal,vessl]).worker.detail,/vessl/);
  assert.match(check([local,{...modal,last_seen:iso(2)}]).worker.detail,/local/);
});
