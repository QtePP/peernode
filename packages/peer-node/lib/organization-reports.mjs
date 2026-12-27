// Total only a complete, pinned set of consecutive report intervals.
// Initial scope and actual report length must be verified by the reader.
import { isDeepStrictEqual as equal } from 'node:util'
import { fingerprint } from './organization-policy.mjs'
const assert=(ok,reason)=>{if(!ok)throw Error('REPORT_'+reason)}
export const reportContractId=fingerprint(['test-intervals/1','non-overlap','sum-counts','max-ns','tie-lower-ordinal'])
export function reduceReports(rows){
  // Inputs are a COMPLETE collection of verified, consecutive intervals.
  // No raw test name, implementation, duration text or report footer is used.
  assert(Array.isArray(rows)&&rows.length>0&&rows.length<=256,'INVALID_REPORT')
  let cursor=1,best=null
  const counts={passed:0,failed:0,skipped:0}
  for(const r of rows){
    assert(r && Object.getPrototypeOf(r)===Object.prototype &&
      equal(Object.keys(r).sort(),['failed','first','last','ns','passed','skipped','slowest'])&&
      r.first===cursor&&Number.isSafeInteger(r.last)&&r.last>=cursor&&r.last<10**7&&
      Object.keys(counts).every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)&&
      r.passed+r.failed+r.skipped===r.last-r.first+1,'INVALID_RANGE')
    if(r.passed+r.failed===0)assert(r.slowest===null&&r.ns===null,'UNKNOWN_SKIP')
    else{
      assert(Number.isSafeInteger(r.slowest)&&r.slowest>=r.first&&r.slowest<=r.last&&Number.isSafeInteger(r.ns)&&r.ns>0,'MISSING_TIMING')
      if(!best||r.ns>best.ns||r.ns===best.ns&&r.slowest<best.slowest)best=r
    }
    for(const k of Object.keys(counts))counts[k]+=r[k]
    cursor=r.last+1
  }
  return {...counts,slowest:best?.slowest??null}
}
