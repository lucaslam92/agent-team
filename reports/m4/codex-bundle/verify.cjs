
const fs=require('node:fs'), assert=require('node:assert/strict'), crypto=require('node:crypto')
assert(process.permission && !process.permission.has('fs.read','/') && !process.permission.has('fs.write','/') && !process.permission.has('child'))
const {subject,files}=JSON.parse(fs.readFileSync(0,'utf8'))
const hash=x=>crypto.createHash('sha256').update(x).digest('hex')
assert.equal(files.length,subject.patches.length)
for (const p of subject.patches){
 const f=files.find(f=>f.repo===p.repo)
 assert.equal(hash(f.text),p.fileDigest)
 assert.equal(hash(f.patch),p.patchDigest)
 assert(f.patch.startsWith('diff --git '))
}
const results=[{id:'structure',requirement:'structure',repo:'*',passed:true}]
for(const r of subject.criteria.rules){
 const value=repo=>{
   const s=files.find(f=>f.repo===repo).text
   if(!r.path.length)return s
   let data=JSON.parse(s)
   for(const key of r.path){
     assert(data!==null && typeof data==='object' && Object.hasOwn(data,key))
     data=data[key]
   }
   return data
 }
 let passed=true
 try {assert.deepStrictEqual(value(r.repo), r.matchesRepo?value(r.matchesRepo):r.equals)}
 catch {passed=false}
 results.push({id:r.id,requirement:r.requirement,repo:r.repo,passed})
}
console.log(JSON.stringify(results))
process.exitCode=results.every(r=>r.passed)?0:1
