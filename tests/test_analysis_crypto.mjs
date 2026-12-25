import test from 'node:test'
import assert from 'node:assert/strict'
import {seal,unseal} from '../supabase/functions/_shared/analysis-crypto.ts'
const key='ae'.repeat(32)
test('profile, report and queue round trip, random IV, authenticated context',()=>{
  for(const [context,value] of [['profile:a',{topic:'미분'}],['report:a',{ok:true}],['parts:b',[{text:'미분'}]]]){
    const box=seal(value,context,key)
    assert.notEqual(box.iv,seal(value,context,key).iv)
    assert.deepEqual(unseal(JSON.parse(JSON.stringify(box)),context,key),value)
    assert.throws(()=>unseal(box,context+'x',key))
    assert.throws(()=>unseal(box,context,'ab'.repeat(32)))
    assert.throws(()=>unseal({...box,data:'AAAA'},context,key))
    assert.throws(()=>seal(value,context,undefined))
    assert.deepEqual(unseal(value,context,key),value)
  }
})
