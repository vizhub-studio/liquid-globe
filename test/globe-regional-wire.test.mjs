import test from "node:test";
import assert from "node:assert/strict";
import {
  packLines,
  unpackLines,
  lineTransfers,
  copyLines,
  packCells,
  unpackCells,
} from "../examples/globe/regional-wire.mjs";
import {
  createSourceClient,
  receiveSource,
} from "../examples/globe/source-client.mjs";
import { createRegionalLayers } from "../examples/globe/regional.mjs";

test("regional line wire preserves precision, empty and multiple lines", () => {
  const geometry = {
    type: "MultiLineString",
    coordinates: [
      [],
      [
        [-179.999999999, 45.123456789],
        [180, 90],
      ],
      [
        [0, 0],
        [1, 2],
      ],
    ],
  };
  const packed = packLines(geometry);
  const copy = copyLines(packed);
  const received = structuredClone(copy, { transfer: lineTransfers(copy) });
  assert.equal(copy.coords.byteLength, 0);
  assert.deepEqual(unpackLines(received), geometry);
  assert.deepEqual(unpackLines(packed), geometry);
  assert.throws(() =>
    unpackLines({
      coords: packed.coords,
      offsets: new Uint32Array([0, 4, 3, 4]),
    }),
  );
});

test("regional cell wire preserves cube faces and exact keys", () => {
  const cells = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"].map((face) => ({
    face,
    level: 19,
    i: 524287,
    j: 1,
    key: face + ":19:524287:1",
  }));
  const packed = packCells(cells);
  assert.deepEqual(
    unpackCells(structuredClone(packed, { transfer: [packed.buffer] })),
    cells,
  );
});

test("source client hands topology directly to a regional port", async () => {
  const topology = {
    type: "Topology",
    arcs: [
      [
        [0, 0],
        [1, 1],
      ],
    ],
  };
  const worker = {
    postMessage({ id, port, url, baseUrl }, transfers) {
      assert.equal(url, "./can.json");
      assert.equal(baseUrl, "https://example.com/");
      assert.deepEqual(transfers, [port]);
      port.postMessage({ id, result: { data: topology, bytes: 42 } });
      port.close();
      this.onmessage({ data: { done: id, stats: { downloads: 1 } } });
    },
    terminate() {},
  };
  const client = createSourceClient(worker, "https://example.com/");
  const port = client.connect("./can.json", (error) =>
    assert.fail(String(error)),
  );
  assert.deepEqual(await receiveSource(port), topology);
  assert.equal(client.stats().downloads, 1);
  client.dispose();
});

test("regional scheduler receives packed frames and transfers source ports", () => {
  const original = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
    ],
  };
  const config = {
    id: "can-adm1",
    url: "https://example.com/can.json",
    country: "CAN",
    adminLevel: 1,
    international: true,
    caps: [{ cx: 1, cy: 0, cz: 0, radiusRad: 1 }],
    enter: 3,
    exit: 2.7,
    offset: 3,
  };
  const messages = [];
  const channel = new MessageChannel();
  try {
    const worker = {
      postMessage(message, transfers) {
        messages.push({ message, transfers });
      },
      terminate() {},
    };
    const layers = createRegionalLayers({
      configs: [config],
      createWorker: () => worker,
      connectSource: () => channel.port1,
    });
    const view = {
      scale: 400,
      initialScale: 100,
      width: 200,
      height: 200,
      translation: [100, 100],
      rotation: [0, 0, 0],
    };
    const options = { enabled: true, level: 5 };
    layers.update(view, options);
    assert.equal(messages[0].message.sourcePort, channel.port1);
    assert.deepEqual(messages[0].transfers, [channel.port1]);
    worker.onmessage({
      data: {
        type: "ready",
        originalPacked: packLines(original),
        cells: packCells([]),
      },
    });
    assert.equal(messages.at(-1).message.type, "query");
    worker.onmessage({
      data: { type: "frame", level: 8, geometryPacked: packLines(original) },
    });
    assert.deepEqual(layers.update(view, options)[0].geometry, original);
    layers.reset();
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});
