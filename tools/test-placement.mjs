import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const fit = {};
const read=f=>readFileSync(new URL('../app/luz/'+f, import.meta.url),'utf8');
Object.assign(fit,{localStorage:{getItem:()=>null},navigator:{language:'es'}});
runInNewContext(read('i18n.js')+read('placement.js'),fit);
const yearly=(lo,hi=lo)=>Array.from({length:12},()=>[lo,hi]);
assert.equal(fit.plantNeed({sunNeed:'sun',sunSensitive:true}),'sensitive');
assert.equal(fit.plantNeed({sun:'sun'}),'');
for (const [hours,need] of [[1,'shade'],[3,'partial'],[6,'sun']]) {
  for (const type of ['shade','partial','sun']) {
    assert.equal(fit.scoreLight(yearly(hours),type).matches,type===need?12:0);
  }
}
assert.equal(fit.scoreLight(yearly(0,8),'shade').matches,0);
assert.equal(fit.scoreLight(yearly(2),'sensitive').matches,0);
// Identical annual mean, different seasonal suitability.
const variable=yearly(0).slice(0,6).concat(yearly(8).slice(0,6));
assert.equal(fit.scoreLight(variable,'partial').matches,0);
assert.equal(fit.scoreLight(yearly(4),'partial').matches,12);
console.log('Plant placement checks passed');
