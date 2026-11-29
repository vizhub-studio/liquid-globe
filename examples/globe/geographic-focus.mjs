// ISO 3166-1 numeric identifiers used by the world atlas.
const iso = new Map(
  "004AFG 008ALB 010ATA 012DZA 016ASM 020AND 024AGO 028ATG 031AZE 032ARG 036AUS 040AUT 044BHS 048BHR 050BGD 051ARM 052BRB 056BEL 060BMU 064BTN 068BOL 070BIH 072BWA 074BVT 076BRA 084BLZ 086IOT 090SLB 092VGB 096BRN 100BGR 104MMR 108BDI 112BLR 116KHM 120CMR 124CAN 132CPV 136CYM 140CAF 144LKA 148TCD 152CHL 156CHN 158TWN 162CXR 166CCK 170COL 174COM 175MYT 178COG 180COD 184COK 188CRI 191HRV 192CUB 196CYP 203CZE 204BEN 208DNK 212DMA 214DOM 218ECU 222SLV 226GNQ 231ETH 232ERI 233EST 234FRO 238FLK 239SGS 242FJI 246FIN 248ALA 250FRA 254GUF 258PYF 260ATF 262DJI 266GAB 268GEO 270GMB 275PSE 276DEU 288GHA 292GIB 296KIR 300GRC 304GRL 308GRD 312GLP 316GUM 320GTM 324GIN 328GUY 332HTI 334HMD 336VAT 340HND 344HKG 348HUN 352ISL 356IND 360IDN 364IRN 368IRQ 372IRL 376ISR 380ITA 384CIV 388JAM 392JPN 398KAZ 400JOR 404KEN 408PRK 410KOR 414KWT 417KGZ 418LAO 422LBN 426LSO 428LVA 430LBR 434LBY 438LIE 440LTU 442LUX 446MAC 450MDG 454MWI 458MYS 462MDV 466MLI 470MLT 474MTQ 478MRT 480MUS 484MEX 492MCO 496MNG 498MDA 499MNE 500MSR 504MAR 508MOZ 512OMN 516NAM 520NRU 524NPL 528NLD 531CUW 533ABW 534SXM 535BES 540NCL 548VUT 554NZL 558NIC 562NER 566NGA 570NIU 574NFK 578NOR 580MNP 581UMI 583FSM 584MHL 585PLW 586PAK 591PAN 598PNG 600PRY 604PER 608PHL 612PCN 616POL 620PRT 624GNB 626TLS 630PRI 634QAT 638REU 642ROU 643RUS 646RWA 652BLM 654SHN 659KNA 660AIA 662LCA 663MAF 666SPM 670VCT 674SMR 678STP 682SAU 686SEN 688SRB 690SYC 694SLE 702SGP 703SVK 704VNM 705SVN 706SOM 710ZAF 716ZWE 724ESP 728SSD 729SDN 732ESH 740SUR 744SJM 748SWZ 752SWE 756CHE 760SYR 762TJK 764THA 768TGO 772TKL 776TON 780TTO 784ARE 788TUN 792TUR 795TKM 796TCA 798TUV 800UGA 804UKR 807MKD 818EGY 826GBR 831GGY 832JEY 833IMN 834TZA 840USA 850VIR 854BFA 858URY 860UZB 862VEN 876WLF 882WSM 887YEM 894ZMB"
    .split(" ")
    .map((entry) => [entry.slice(0, 3), entry.slice(3)]),
);

export function countryCode(feature) {
  const p = feature?.properties;
  for (const value of [p?.iso3, p?.ISO_A3, p?.iso_a3, feature?.id]) {
    if (/^[A-Z]{3}$/.test(String(value))) return value;
    const code = iso.get(String(value).padStart(3, "0"));
    if (code) return code;
  }
  return undefined;
}

// Keep the previous polygon while the camera is within a small screen-space
// margin of its boundary. Containment uses unsimplified spherical polygons.
function containing(features, previous, point, state, geoContains) {
  if (previous && features.includes(previous)) {
    if (geoContains(previous, point)) return previous;
    const margin = Math.min(
      0.2,
      ((2 / Math.max(1, state.scale)) * 180) / Math.PI,
    );
    const lonMargin =
      margin / Math.max(0.1, Math.cos((point[1] * Math.PI) / 180));
    for (const [dx, dy] of [
      [lonMargin, 0],
      [-lonMargin, 0],
      [0, margin],
      [0, -margin],
    ]) {
      if (
        geoContains(previous, [
          point[0] + dx,
          Math.max(-90, Math.min(90, point[1] + dy)),
        ])
      )
        return previous;
    }
  }
  return features.find((feature) => geoContains(feature, point));
}

export const DEFAULT_SUBDIVISION_THRESHOLDS = Object.freeze({
  adm1: 3,
  adm2: 6,
});

// Shared by the focus resolver and layer scheduler. Round to avoid floating
// point drift at the inclusive hysteresis boundary.
export function subdivisionExitThreshold(enter) {
  return Math.round(enter * 90) / 100;
}

export function normalizeSubdivisionThresholds(value = {}) {
  const clamp = (n, fallback, max) =>
    typeof n === "number" && Number.isFinite(n)
      ? Math.round(Math.min(max, Math.max(1, n)) * 10) / 10
      : fallback;
  const adm1 = clamp(value?.adm1, 3, 20);
  const adm2 = Math.max(adm1, clamp(value?.adm2, 6, 40));
  return { adm1, adm2 };
}

export const DEFAULT_NEIGHBOR_COUNT = 5;

export function normalizeNeighborCount(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(20, Math.round(value)))
    : DEFAULT_NEIGHBOR_COUNT;
}

const stateCode = (feature) =>
  feature?.id == null ? undefined : String(feature.id).padStart(2, "0");

// TopoJSON adjacency is exact for the loaded atlas. Rank each anchor once,
// independently of camera movement; use spherical centroid distance for ties
// and islands. Filter coverage after ranking so catalog updates remain live.
export function createRegionNeighborhood(
  features,
  identify,
  centroid,
  adjacency = [],
) {
  const records = new Map();
  features.forEach((feature, index) => {
    const id = identify(feature);
    if (!id) return;
    const [lon, lat] = centroid(feature).map((d) => (d * Math.PI) / 180);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    records.set(id, {
      vector: [
        Math.cos(lat) * Math.cos(lon),
        Math.cos(lat) * Math.sin(lon),
        Math.sin(lat),
      ],
      adjacent: new Set(
        (adjacency[index] ?? []).map((i) => identify(features[i])),
      ),
    });
  });
  const rankings = new Map();
  return (id, count, eligible) => {
    if (!id) return [];
    const limit = normalizeNeighborCount(count);
    if (limit === 1 || !records.has(id)) return [id];
    if (!rankings.has(id)) {
      const anchor = records.get(id);
      const score = (r) =>
        anchor.vector.reduce((sum, x, i) => sum + x * r.vector[i], 0);
      rankings.set(
        id,
        [...records.entries()]
          .filter(([other]) => other !== id)
          .sort(
            ([a, ar], [b, br]) =>
              Number(anchor.adjacent.has(b)) - Number(anchor.adjacent.has(a)) ||
              score(br) - score(ar) ||
              a.localeCompare(b),
          )
          .map(([other]) => other),
      );
    }
    return [
      id,
      ...rankings
        .get(id)
        .filter((other) => !eligible || eligible.has(other))
        .slice(0, limit - 1),
    ];
  };
}

export function createGeographicFocus(geoContains, geoCentroid) {
  let countries = [],
    states = [],
    country,
    stateFeature;
  let countryNeighbors, stateNeighbors, countryRanking, stateRanking;
  let countryActive = false,
    stateActive = false;
  return {
    setCountries(features, adjacency) {
      countries = features ?? [];
      countryNeighbors = countryRanking = undefined;
      if (geoCentroid && adjacency)
        countryNeighbors = () =>
          createRegionNeighborhood(
            countries,
            countryCode,
            geoCentroid,
            adjacency,
          );
      country = stateFeature = undefined;
      countryActive = stateActive = false;
    },
    setStates(features, adjacency) {
      states = features ?? [];
      stateNeighbors = stateRanking = undefined;
      if (geoCentroid && adjacency)
        stateNeighbors = () =>
          createRegionNeighborhood(states, stateCode, geoCentroid, adjacency);
      stateFeature = undefined;
      stateActive = false;
    },
    neighborhood(focus, count, eligibleCountries) {
      if (!focus.country || normalizeNeighborCount(count) === 1) return focus;
      if (focus.state) {
        stateRanking ??= stateNeighbors?.();
        return {
          ...focus,
          states: stateRanking?.(focus.state, count) ?? [focus.state],
        };
      }
      countryRanking ??= countryNeighbors?.();
      return {
        ...focus,
        countries: countryRanking?.(
          focus.country,
          count,
          eligibleCountries,
        ) ?? [focus.country],
      };
    },
    resolve(view, thresholds = DEFAULT_SUBDIVISION_THRESHOLDS) {
      const zoom = view.scale / view.initialScale;
      countryActive =
        zoom >=
        (countryActive
          ? subdivisionExitThreshold(thresholds.adm1)
          : thresholds.adm1);
      if (!countryActive) {
        country = stateFeature = undefined;
        stateActive = false;
        return {};
      }
      const point = [-view.rotation[0], -view.rotation[1]];
      const nextCountry = containing(
        countries,
        country,
        point,
        view,
        geoContains,
      );
      if (nextCountry !== country) {
        stateFeature = undefined;
        stateActive = false;
      }
      country = nextCountry;
      const code = countryCode(country);
      stateActive =
        code === "USA" &&
        zoom >=
          (stateActive
            ? subdivisionExitThreshold(thresholds.adm2)
            : thresholds.adm2);
      stateFeature = stateActive
        ? containing(states, stateFeature, point, view, geoContains)
        : undefined;
      const stateId = stateFeature?.id;
      return {
        country: code,
        state: stateId == null ? undefined : String(stateId).padStart(2, "0"),
      };
    },
  };
}

export function focusedLayerEligible(config, focus) {
  // The ADM1 mesh remains as parent context while its scoped ADM2 is visible.
  if (focus == null) return !config.stateId;
  if (!focus.country) return false;
  if (config.adminLevel === 1)
    return (focus.countries ?? [focus.country]).includes(config.country);
  return (
    config.adminLevel === 2 &&
    config.country === focus.country &&
    Boolean(config.stateId) &&
    (focus.states ?? [focus.state]).includes(config.stateId)
  );
}

// Coverage is about the configured source, not whether a country has real-world
// subdivisions. Only a successfully loaded inventory can establish absence.
export function createSubdivisionAvailability({
  internationalEnabled = true,
} = {}) {
  let countries = new Set(["USA"]);
  let complete = false;
  return {
    setCountries(codes) {
      countries = new Set(["USA", ...codes]);
      complete = true;
    },
    countries: () => countries,
    status(country) {
      if (!country) return "unknown";
      if (countries.has(country)) return "available";
      return internationalEnabled && complete ? "unavailable" : "unknown";
    },
  };
}

// Timing belongs to the current focus, not to a global animation clock.
export function createUnavailableSubdivisionCue() {
  let country,
    started = 0;
  return {
    update(focus, availability, time, reducedMotion = false) {
      const next =
        focus?.country &&
        !focus.state &&
        availability.status(focus.country) === "unavailable"
          ? focus.country
          : undefined;
      if (next !== country) {
        country = next;
        started = time;
      }
      if (!country) return null;
      const elapsed = Math.max(0, time - started);
      const pending = elapsed < 1000;
      const alpha = pending
        ? reducedMotion
          ? 0.045
          : elapsed < 500
            ? 0.03
            : -0.03
        : -0.08;
      return { country, alpha, pending };
    },
  };
}
