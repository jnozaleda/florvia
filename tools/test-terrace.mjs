// node tools/test-terrace.mjs
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const script = readFileSync(new URL('../app/luz/integration.js',import.meta.url),'utf8');
const sandbox = { $: () => ({}), sessionStorage: { getItem: () => null } };
runInNewContext(script, sandbox);
const scan = {low: Array(24).fill(null), high: Array(24).fill(90), fine: Array(120).fill(null)};
const point = {x: 90,y: 60,scan};
const terrace = {points:[point], active:0, w:900,h:600,eye:1.2,heading:0,north:0,lat:40,lon:-3,
  metres:10, manual:[{d:2,h:1.5}], archive:[{point}],walls:[],trees:[]};
sandbox.validatePlan(terrace);
for (const patch of [
  {points:[{...point,scan:{...scan,low:[1]}}]}, {active:2}, {lat:999}, {walls:[{}]},
  {image:'https://example.com/image.jpg'}, {archive:[{name:'<img>'}]}, {manual:[{d:'invalid'}]}
]) assert.throws(() => sandbox.validatePlan({...terrace,...patch}));
console.log('Validación de copias de terraza correcta');
