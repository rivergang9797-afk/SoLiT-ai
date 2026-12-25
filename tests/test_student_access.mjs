import test from 'node:test'
import assert from 'node:assert/strict'
import {checkStudentAccess} from '../supabase/functions/_shared/student-access.ts'
test('health detects missing student permissions without reading records',async()=>{
  for(const [failure,expected] of [[null,null],['student_questions','학생 질문 조회 실패'],['teacher_students','수강 정보 조회 실패'],['write','학생 답변 저장 권한 확인 실패']]){
    const service={
      from(table){return {select(){return {limit(n){assert.equal(n,0);return {error:table===failure}}}}}},
      rpc(name){assert.equal(name,'solit_student_answer_access');return {data:failure!=='write'}}
    }
    assert.equal(await checkStudentAccess(service),expected)
  }
})
