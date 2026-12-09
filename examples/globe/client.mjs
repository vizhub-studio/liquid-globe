import { unpackGeometry } from "./wire.mjs";

export class GlobeWorkerClient {
  constructor(worker) {
    this.worker = worker;
    this.id = 0;
    this.pending = new Map();
    this.closed = false;
    this.original = null;
    this.message = ({ data }) => {
      const p = this.pending.get(data.id);
      if (!p) return;
      if (data.type === "progress") {
        p.onProgress?.(data.progress);
        return;
      }
      this.pending.delete(data.id);
      if (data.superseded)
        p.reject(new DOMException("Superseded", "AbortError"));
      else if (data.error) p.reject(new Error(data.error));
      else p.resolve(data);
    };
    this.error = (e) => {
      this.dispose(new Error(e.message || "Globe worker failed"));
    };
    worker.addEventListener("message", this.message);
    worker.addEventListener("error", this.error);
    worker.addEventListener("messageerror", this.error);
  }
  send(type, data, onProgress, transfer = []) {
    if (this.closed) return Promise.reject(new Error("Worker closed"));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      try {
        this.worker.postMessage({ id, type, ...data }, transfer);
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  async init(source, onProgress, kind) {
    const res = await this.send("init", { source, kind }, onProgress);
    this.original = res.original;
    return res;
  }
  async initAtlas(port, resolution, onProgress) {
    const res = await this.send("init", { port, resolution }, onProgress, [port]);
    this.original = res.original;
    return res;
  }
  async query(level) {
    const res = await this.send("query", { level });
    const seq = res.frame?.seq ?? res.id;
    if (res.coords && res.meta) {
      return {
        ...res.frame,
        seq,
        geojson: unpackGeometry(this.original, res.coords, res.meta),
      };
    }
    return { ...res.frame, seq };
  }
  dispose(error = new DOMException("Cancelled", "AbortError")) {
    if (this.closed) return;
    this.closed = true;
    this.worker.removeEventListener("message", this.message);
    this.worker.removeEventListener("error", this.error);
    this.worker.removeEventListener("messageerror", this.error);
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
    this.worker.terminate();
  }
}
