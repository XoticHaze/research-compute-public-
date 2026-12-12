// Pure manifest and provider-bucket contract for existing native Static Assets publisher.
// Caller owns authenticated target, immutable manifest pin, source bytes, and execution admission.
// Does not upload, allocate credentials, split provider buckets, persist tokens, or enable any operation.
export function boundedPlan(entries,buckets,limits){
  const fail=(m)=>{throw Error(m)};
  const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
  if(!limits||!integer(limits.maxFiles,1,20000)||!integer(limits.maxFileBytes,1,25*1024*1024)||!integer(limits.maxTotalBytes,1,Number.MAX_SAFE_INTEGER)||!integer(limits.maxBucketEncodedBytes,1,Number.MAX_SAFE_INTEGER)||!integer(limits.maxBucketObjects,1,48))fail("static_limits_invalid");
  if(!Array.isArray(entries)||entries.length<1||entries.length>limits.maxFiles||!Array.isArray(buckets)||buckets.length>entries.length)fail("static_manifest_or_buckets_invalid");
  const paths=new Set(),objects=new Map();let total=0;
  for(const e of entries){
    if(!e||Object.keys(e).sort().join(",")!=="bytes,hash,mime,path,sha256"||typeof e.path!=="string"||!/^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(e.path)||e.path.length>240||e.path.split("/").slice(1).some(p=>p.startsWith(".")||p.includes(".."))||paths.has(e.path)||!/^[a-f0-9]{32}$/.test(e.hash)||!/^[a-f0-9]{64}$/.test(e.sha256)||!integer(e.bytes,1,limits.maxFileBytes)||typeof e.mime!=="string"||! /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/i.test(e.mime))fail("static_entry_invalid");
    paths.add(e.path);total+=e.bytes;
    if(total>limits.maxTotalBytes)fail("static_total_limit");
    const prior=objects.get(e.hash);
    if(prior&&(prior.bytes!==e.bytes||prior.sha256!==e.sha256||prior.mime!==e.mime))fail("static_content_id_collision");
    if(!prior)objects.set(e.hash,{...e});
  }
  if(!paths.has("/index.html"))fail("static_index_required");
  const seen=new Set(),plan=[];let missingBytes=0;
  for(const bucket of buckets){
    if(!Array.isArray(bucket)||!integer(bucket.length,1,limits.maxBucketObjects))fail("static_bucket_count_limit");
    let encodedBytes=0,rawBytes=0;const files=[];
    for(const hash of bucket){
      if(!objects.has(hash)||seen.has(hash))fail("static_bucket_unknown_or_duplicate");
      seen.add(hash);const e=objects.get(hash);rawBytes+=e.bytes;encodedBytes+=4*Math.ceil(e.bytes/3);files.push(e);
    }
    if(encodedBytes>limits.maxBucketEncodedBytes)fail("static_bucket_encoded_limit");
    missingBytes+=rawBytes;plan.push({files,rawBytes,encodedBytes});
  }
  return {pathCount:paths.size,objectCount:objects.size,missingObjects:seen.size,totalBytes:total,missingBytes,buckets:plan};
}
