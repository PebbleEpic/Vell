import test from "node:test";
import assert from "node:assert/strict";
import {managedGenerationLimit,MANAGED_DEFAULT_MS,MANAGED_MAX_MS} from "../dist/external/deadline.js";
test("managed turn limit uses explicit timeout, validated process config and bounded default",()=>{
 const old=process.env.VELL_MANAGED_TIMEOUT_MS;
 try{
  delete process.env.VELL_MANAGED_TIMEOUT_MS;assert.equal(managedGenerationLimit(),MANAGED_DEFAULT_MS);
  assert.equal(MANAGED_DEFAULT_MS,900000);assert.equal(MANAGED_MAX_MS,3600000);
  process.env.VELL_MANAGED_TIMEOUT_MS="1800000";assert.equal(managedGenerationLimit(),1800000);
  assert.equal(managedGenerationLimit(100),100);
  for(const invalid of ["0","Infinity","1000.1","999","3600001","1e4","bad"]){process.env.VELL_MANAGED_TIMEOUT_MS=invalid;assert.throws(()=>managedGenerationLimit(),/VELL_MANAGED_TIMEOUT_MS/);}
  assert.throws(()=>managedGenerationLimit(3600001),/Invalid/);assert.throws(()=>managedGenerationLimit(NaN),/Invalid/);
 } finally {if(old===undefined)delete process.env.VELL_MANAGED_TIMEOUT_MS;else process.env.VELL_MANAGED_TIMEOUT_MS=old;}
});
