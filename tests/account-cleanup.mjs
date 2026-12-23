// Run with Node 24+. No external requests or project credentials.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source = stripTypeScriptTypes(readFileSync('supabase/functions/delete-account/index.ts','utf8')).replace(/^import .*$/gm,'');
for (const [mode, expected] of [['normal',200],['rollback',503],['incomplete',503],['retry',200],['resume',200],['authError',503]]) {
    let handler, removed=0, deleted=0, prepared=0;
    const client = {
        auth: {
            getUser: async () => ({data:{ user:{id:'fixture',email:'fixture@example.org'} }}),
            admin: {deleteUser: async () => { deleted++; return mode==='authError'?{error:{message:'unavailable'}}:{}; }}
        },
        rpc: async name => {
            if (name==='check_and_log_delete_attempt') return {data:true};
            assert.equal(name,'prepare_account_cleanup');
            prepared++;
            if(mode==='rollback') return {error:{code:'TEST'}};
            const ready = mode==='resume' || (mode!=='incomplete' && removed>=(mode==='retry'?2:1));
            return {data:{receipt_paths:ready?[]:['fixture/test.pdf'],shop_logo_paths:[],stage:ready?'auth':'storage'}};
        },
        storage:{from:()=>({remove:async()=>{removed++;return {error:null};}})}
    };
    vm.runInNewContext(source,{
        Response, createClient:()=>client, buildCorsHeaders:()=>({}), setTimeout:fn=>fn(),
        console:{error(){}}, Deno:{env:{get:()=>''},serve:fn=>{handler=fn;}}
    });
    const res=await handler({method:'POST',headers:{get:()=> 'Bearer fixture'},json:async()=>({confirm_email:'fixture@example.org'})});
    assert.equal(res.status,expected,mode);
    if(mode==='rollback'||mode==='resume') assert.equal(removed,0);
    if(mode==='retry') assert.equal(prepared,3);
    assert.equal(deleted,expected===200?1:mode==='authError'?3:0);
}
console.log('Account cleanup tests passed');
