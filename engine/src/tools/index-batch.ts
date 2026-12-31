/** Small ordered async batches. All in-flight work settles before cancellation
 * exits; a caller never commits a partially resolved batch to its cache. */
export const INDEX_CONCURRENCY=12;
export function checkIndexSignal(signal?:AbortSignal):void{
 if(signal?.aborted)throw Error("Repository index cancelled");
}
export async function orderedBatch<T,R>(items:readonly T[],work:(value:T,index:number)=>Promise<R>,signal?:AbortSignal,
 concurrency=INDEX_CONCURRENCY):Promise<R[]>{
 if(!Number.isSafeInteger(concurrency)||concurrency<1||concurrency>INDEX_CONCURRENCY)throw Error("Invalid index concurrency");
 const result:R[]=[];
 for(let at=0;at<items.length;at+=concurrency){
  checkIndexSignal(signal);
  const batch=await Promise.allSettled(items.slice(at,at+concurrency).map((item,i)=>work(item,at+i)));
  checkIndexSignal(signal);
  for(const row of batch){if(row.status==="rejected")throw row.reason;result.push(row.value);}
 }
 return result;
}
