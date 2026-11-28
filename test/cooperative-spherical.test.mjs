import { buildSphericalQuadstreamSync } from "../dist/spherical-dataset.js";
import test from "node:test";
import assert from "node:assert/strict";
import { buildSphericalQuadstream } from "../dist/index.js";

const fixture = {type:"FeatureCollection",features:[{type:"Feature",id:"a",properties:{},geometry:{type:"LineString",coordinates:[[0,0],[1,1],[2,0],[3,1],[4,0]]}}]};
test("cooperative spherical preparation matches synchronous reference and reports progress", async () => {
  const progress=[];
  let yields=0;
  const asyncEngine=await buildSphericalQuadstream(fixture,{sliceMs:0,yieldTurn:async()=>{yields++;},onProgress:(p)=>progress.push(p)});
  const syncEngine=buildSphericalQuadstreamSync(fixture);
  assert.ok(yields>0);
  assert.ok(progress.some((p)=>p.stage==="Spherical priorities"));
  assert.deepEqual(await asyncEngine.querySync({level:5}),syncEngine.querySync({level:5}));
  assert.deepEqual(await asyncEngine.querySync({level:19}),syncEngine.querySync({level:19}));
});
test("cooperative spherical preparation stops after a task-level abort", async () => {
  const controller=new AbortController();
  let yields=0;
  await assert.rejects(buildSphericalQuadstream(fixture,{signal:controller.signal,sliceMs:0,yieldTurn:()=>new Promise((resolve)=>setTimeout(()=>{yields++; controller.abort(); resolve();},0))}),{name:"AbortError"});
  assert.equal(yields,1);
});
