import "../../node_modules/topojson-client/dist/topojson-client.min.js";
import { installSharedRegionalWorker } from "./shared-regional-worker.mjs";
installSharedRegionalWorker(self.topojson);
