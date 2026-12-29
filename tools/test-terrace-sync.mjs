import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { terrace } from '../worker/src/terrace.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../worker/terrace.sql',import.meta.url),'utf8'));
const env = { CACHE:{get:async ()=>'{}'}, DB:{
  prepare(sql) {
    const statement = db.prepare(sql);
    return {bind:(...args)=>({
      first:()=>statement.get(...args),
      all:()=>({results:statement.all(...args)}),
      run:()=>({meta:statement.run(...args)})
    })};
  },
  batch(queries) {
    db.exec('BEGIN');
    const result = queries.map(q => q.run());
    db.exec('COMMIT');
    return result;
  }
}};
const send = (body, revision='', garden='a') => terrace(new Request('https://localhost/terrace?revision='+revision,
  body ? {method:'PUT',body:JSON.stringify(body)} : {}),env,garden,{});
const plan = {w:1200,h:700,lat:40,lon:-3,points:[],walls:[]};
const big = {...plan,image:'a'.repeat(2200000)};
assert.equal((await send({})).status,400);
const [a,b] = await Promise.all([send(big),send(plan)]);
assert.equal(a.status,200);
assert.equal(b.status,409);
const {revision} = await a.json();
assert.deepEqual((await (await send()).json()).plan,big);
assert.deepEqual(await (await send(null,revision)).json(),{revision});
assert.deepEqual(await (await send(null,'','b')).json(),{revision:''});
assert.equal((await send(plan,revision)).status,200);
assert.equal((await send(big,revision)).status,409);
assert.deepEqual((await (await send()).json()).plan,plan);
console.log('Terraces: concurrent updates, large plans and garden isolation OK');
