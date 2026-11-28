import * as topojson from "topojson-client";
import { buildSphericalQuadstreamAsync, canonicalLonLat } from "../../../dist/index.js";
import { internalBoundaryMesh } from "../../../examples/globe/regional-geometry.mjs";
import { geoPacksObject } from "../../../examples/globe/geopacks.mjs";
import { createRegionalFrameCache, MiB } from "../../../examples/globe/geometry-cache.mjs";
import { packLines, lineTransfers, packCells } from "../../../examples/globe/regional-wire.mjs";
import { receiveSource } from "../../../examples/globe/source-client.mjs";

const registry = new Map();
const budget = 256 * MiB;
let bytes = 0, evictions = 0, active;
const stats = () => ({ entries: registry.size, bytes, evictions });
const yieldTurn = () => new Promise((resolve) => setTimeout(resolve, 0));
function retain(key, entry) {
  if (entry.weight > budget) return false;
  while (bytes + entry.weight > budget && registry.size) {
    const oldest = registry.keys().next().value;
    bytes -= registry.get(oldest).weight;
    registry.delete(oldest);
    evictions++;
    self.postMessage({type:"evicted", key:oldest, registry:stats()});
  }
  registry.set(key, entry);
  bytes += entry.weight;
  return true;
}
async function run(m) {
  const controller = new AbortController();
  const {signal} = controller;
  active = { id:m.id, controller };
  try {
    let entry = registry.get(m.key);
    let built = false, retained = Boolean(entry);
    if (entry) {
      registry.delete(m.key);
      registry.set(m.key,entry);
      m.sourcePort?.close();
    } else {
      if (!m.sourcePort) throw new Error("REGIONAL_SOURCE_CACHE_MISS");
      const topology = await receiveSource(m.sourcePort);
      await yieldTurn();
      signal.throwIfAborted();
      const config = m.config.autoObject ? {...m.config,object:geoPacksObject(topology)} : m.config;
      const original = internalBoundaryMesh(topology,config,topojson);
      const features = [];
      let slice = performance.now();
      for (const line of original.coordinates) {
        const coordinates = [];
        for (const position of line) {
          const p = canonicalLonLat(position), last = coordinates.at(-1);
          if (!last || p[0] !== last[0] || p[1] !== last[1]) coordinates.push(p);
          if (performance.now()-slice >= 4) {
            await yieldTurn(); signal.throwIfAborted(); slice = performance.now();
          }
        }
        if (coordinates.length >= 2) features.push({type:"Feature",id:String(features.length),properties:{},geometry:{type:"LineString",coordinates}});
      }
      const engine = await buildSphericalQuadstreamAsync({type:"FeatureCollection",features},{
        maxLevel:20,signal,yieldTurn,
      });
      signal.throwIfAborted();
      // Approximate hierarchy weight plus a conservative reservation for its
      // bounded reconstructed frame cache; not a measured heap cap.
      const weight = engine.topology.vertices.length*256 + engine.topology.arcs.length*128 + engine.topology.features.length*128 + 16*MiB;
      entry = {engine,frames:createRegionalFrameCache(),weight};
      retained = retain(m.key,entry);
      built = true;
    }
    signal.throwIfAborted();
    const cells = packCells(entry.engine.priorities.cells);
    self.postMessage({type:"prepared",id:m.id,built,retained,cells,registry:stats()},[cells.buffer]);
    let frame = entry.frames.get(m.level);
    if (!frame) {
      const selected = await entry.engine.queryInterruptible({level:m.level,shouldAbort:()=>signal.aborted,yieldTurn,sliceMs:4});
      signal.throwIfAborted();
      if (!selected?.valid) throw new Error("Invalid simplified regional boundaries");
      frame = {level:m.level,geometry:{type:"MultiLineString",coordinates:selected.geojson.features.map((f)=>f.geometry.coordinates)}};
      entry.frames.set(m.level,frame);
    }
    signal.throwIfAborted();
    const geometryPacked = packLines(frame.geometry);
    self.postMessage({type:"frame",id:m.id,level:m.level,geometryPacked,registry:stats()},lineTransfers(geometryPacked));
  } catch(error) {
    self.postMessage(signal.aborted ? {type:"cancelled",id:m.id} : String(error.message)==="REGIONAL_SOURCE_CACHE_MISS" ? {type:"missing",id:m.id} : {id:m.id,error:String(error.message??error)});
  } finally {
    m.sourcePort?.close();
    active = undefined;
  }
}
self.onmessage = ({data}) => {
  if (data.type === "cancel") {
    if (active?.id === data.id) active.controller.abort();
  } else if (data.type === "run") {
    if (active) { data.sourcePort?.close(); self.postMessage({id:data.id,error:"Regional worker busy"}); }
    else void run(data);
  }
};
