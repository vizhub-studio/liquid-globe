// Keep topology decoding and rollups off the canvas thread.
import { dissolveLand, dissolveContinents } from "./continents.mjs";
import { receiveSourceResult } from "./source-client.mjs";

export function prepareAtlasMetadata(source, resolution, topojson, d3) {
  const prepared = {};
  try {
    prepared.land = dissolveLand(source, topojson, d3);
  } catch (error) {
    prepared.landError = String(error.message ?? error);
  }
  try {
    prepared.continent = dissolveContinents(source, resolution, topojson, d3, () => {
      if (prepared.landError) throw new Error(prepared.landError);
      return prepared.land;
    });
  } catch (error) {
    prepared.continentError = String(error.message ?? error);
  }
  return { prepared, adjacency: topojson.neighbors(source.objects.countries.geometries) };
}

export async function resolveAtlasInit(message, topojson, d3) {
  if (!message.port) return { source: message.source };
  const { data: source, bytes } = await receiveSourceResult(message.port);
  return { source, bytes,
    ...prepareAtlasMetadata(source, message.resolution, topojson, d3) };
}
