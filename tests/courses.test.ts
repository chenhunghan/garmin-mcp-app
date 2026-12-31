import { afterEach, describe, expect, it, vi } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import {
  GarminApiError,
  GarminAuthError,
  GarminNetworkError,
  GarminClient,
  GarminRateLimitError,
  GarminTokenExpiredError,
  GarminUnconfirmedError,
  type GarminCourse,
} from "garmin-connect";
import {
  buildCoursePayload,
  createCourseFromGpx,
  createCourseInputSchema,
  deleteCourse,
  deleteCourseInputSchema,
  gpxName,
  listCourses,
  MAX_GPX_LENGTH,
  mergeTrackSegments,
  normalizeGpxEncoding,
  registerCourseTools,
  resolveActivityTypeId,
  shapeCourse,
  validateCreateCourse,
  type CourseClient,
} from "../src/tools/courses.ts";
import { SignInRequiredError, type ServerDeps } from "../src/deps.ts";

const GPX = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Home - Mustikkamaa</name><trkseg><trkpt lat="60.189" lon="24.976"/><trkpt lat="60.180" lon="24.990"/></trkseg></trk></gpx>`;

const IMPORTED: GarminCourse = {
  courseId: null,
  courseName: "Home - Mustikkamaa",
  distanceMeter: 5840,
  elevationGainMeter: 42,
  geoPoints: [
    { latitude: 60.189, longitude: 24.976, elevation: null, distance: 0, timestamp: null },
    { latitude: 60.18, longitude: 24.99, elevation: null, distance: 5840, timestamp: null },
  ],
  coursePoints: [],
  coordinateSystem: "WGS84",
  // The live import record leaves these null; the save rejects them as null
  // (400 on 2026-12-31), so buildCoursePayload must fill them.
  sourceTypeId: null,
  startPoint: null,
};

function fakeClient(overrides: Partial<CourseClient> = {}): CourseClient {
  return {
    getActivityTypes: vi.fn(async () => [
      { typeId: 1, typeKey: "running", parentTypeId: null },
      { typeId: 99, typeKey: "trail_running", parentTypeId: 1 },
    ]),
    // Deep copy: payload building must never mutate the shared fixture.
    importCourseGpx: vi.fn(async () => structuredClone(IMPORTED)),
    createCourse: vi.fn(async (payload: Record<string, unknown>) => ({
      ...payload,
      courseId: 12345,
    })),
    getCourses: vi.fn(async () => ({ coursesForUser: [] })),
    deleteCourse: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("validateCreateCourse", () => {
  it("accepts a named GPX with two track points", () => {
    expect(validateCreateCourse({ gpx: GPX })).toEqual({ name: "Home - Mustikkamaa" });
    expect(validateCreateCourse({ gpx: GPX, name: "Override" })).toEqual({ name: "Override" });
  });

  it("rejects fewer than 2 track points", () => {
    expect(() => validateCreateCourse({ gpx: "<gpx><trkpt lat='1' lon='2'/></gpx>" })).toThrow(
      /at least 2/,
    );
    expect(() => validateCreateCourse({ gpx: "not gpx at all" })).toThrow(/at least 2/);
  });

  it("does not count track points inside XML comments", () => {
    const gpx =
      `<gpx><trk><name>Loop</name><!-- <trkpt lat="1" lon="2"/><trkpt lat="3" lon="4"/> -->` +
      `<trkseg><trkpt lat="1" lon="2"/></trkseg></trk></gpx>`;
    expect(() => validateCreateCourse({ gpx })).toThrow(/1 track point/);
  });

  it("accepts namespace-prefixed track points", () => {
    const gpx =
      `<g:gpx><g:trk><g:name>Loop</g:name><g:trkseg>` +
      `<g:trkpt lat="1" lon="2"/><g:trkpt lat="3" lon="4"/>` +
      `</g:trkseg></g:trk></g:gpx>`;
    expect(validateCreateCourse({ gpx })).toEqual({ name: "Loop" });
  });

  it("rejects a track point missing lat or lon, naming the point", () => {
    const gpx =
      `<gpx><trk><name>Loop</name><trkseg>` +
      `<trkpt lat="1"/><trkpt lon="2"/><trkpt lat="" lon="2"/><trkpt lat="1" lon="2"/>` +
      `</trkseg></trk></gpx>`;
    expect(() => validateCreateCourse({ gpx })).toThrow(
      /Track point 1 has invalid coordinates \(lat=1, lon=\(missing\)\).*Nothing was sent to Garmin/s,
    );
  });

  it("hints at converting a route when only route points are present", () => {
    const gpx = `<gpx><rte><name>Loop</name><rtept lat="1" lon="2"/><rtept lat="3" lon="4"/></rte></gpx>`;
    expect(() => validateCreateCourse({ gpx, name: "Loop" })).toThrow(
      /route point.*convert the route to a track/s,
    );
  });

  it("rejects a GPX over the size limit, naming it", () => {
    const gpx = GPX + " ".repeat(MAX_GPX_LENGTH);
    expect(() => validateCreateCourse({ gpx })).toThrow(
      new RegExp(`limit is ${MAX_GPX_LENGTH} characters`),
    );
    expect(createCourseInputSchema.safeParse({ gpx }).success).toBe(false);
  });

  it("rejects a name over 128 characters, explicit or from the GPX", () => {
    expect(() => validateCreateCourse({ gpx: GPX, name: "x".repeat(129) })).toThrow(/128/);
    const longName = GPX.replace("Home - Mustikkamaa", "x".repeat(129));
    expect(() => validateCreateCourse({ gpx: longName })).toThrow(/128/);
    expect(validateCreateCourse({ gpx: GPX, name: "x".repeat(128) }).name).toHaveLength(128);
  });

  it("measures name and description in code points, after trimming", () => {
    // 128 astral characters: 256 UTF-16 units, but 128 code points.
    expect(validateCreateCourse({ gpx: GPX, name: "🏃".repeat(128) }).name).toBe("🏃".repeat(128));
    expect(() => validateCreateCourse({ gpx: GPX, name: "🏃".repeat(129) })).toThrow(/129/);
    // Padding does not count, and the schema must not reject it either.
    const padded = `  ${"x".repeat(128)}  `;
    expect(validateCreateCourse({ gpx: GPX, name: padded }).name).toHaveLength(128);
    expect(createCourseInputSchema.safeParse({ gpx: GPX, name: padded }).success).toBe(true);
  });

  it("rejects a description over 512 characters and trims a valid one", () => {
    expect(() => validateCreateCourse({ gpx: GPX, description: "x".repeat(513) })).toThrow(/512/);
    expect(() => validateCreateCourse({ gpx: GPX, description: "x".repeat(512) })).not.toThrow();
    expect(validateCreateCourse({ gpx: GPX, description: "  notes  " })).toEqual({
      name: "Home - Mustikkamaa",
      description: "notes",
    });
    expect(validateCreateCourse({ gpx: GPX, description: "   " })).toEqual({
      name: "Home - Mustikkamaa",
    });
  });

  it("rejects a GPX with no name and no name argument", () => {
    const nameless = GPX.replace("<name>Home - Mustikkamaa</name>", "");
    expect(() => validateCreateCourse({ gpx: nameless })).toThrow(/No course name/);
  });
});

describe("coordinate validation", () => {
  const withPoints = (pts: string) =>
    `<gpx><trk><name>Loop</name><trkseg>${pts}</trkseg></trk></gpx>`;
  const good = `<trkpt lat="60.1" lon="24.9"/>`;

  it.each([
    ["non-numeric lat", `<trkpt lat="abc" lon="24.9"/>`],
    ["whitespace-padded lat", `<trkpt lat=" 60.1" lon="24.9"/>`],
    ["trailing-space lon", `<trkpt lat="60.1" lon="24.9 "/>`],
    ["out-of-range lat", `<trkpt lat="999" lon="24.9"/>`],
    ["lat just past the pole", `<trkpt lat="90.0001" lon="24.9"/>`],
    ["out-of-range lon", `<trkpt lat="60.1" lon="-180.5"/>`],
    ["hex lat", `<trkpt lat="0x3c" lon="24.9"/>`],
    ["data-lat is not lat", `<trkpt data-lat="60.1" lon="24.9"/>`],
    ["prefixed lat is not lat", `<trkpt g:lat="60.1" lon="24.9"/>`],
    ["lat inside another attribute value", `<trkpt note="lat='60.1'" lon="24.9"/>`],
    ["unquoted lat", `<trkpt lat=60.1 lon="24.9"/>`],
  ])("rejects a point with %s before sending", (_label, bad) => {
    expect(() => validateCreateCourse({ gpx: withPoints(good + bad) })).toThrow(
      /Track point 2 has invalid coordinates.*Nothing was sent to Garmin/s,
    );
  });

  it("counts boundary coordinates, but not exponent notation", () => {
    const gpx = withPoints(`<trkpt lat="90" lon="-180"/><trkpt lat="-90.0" lon="180"/>`);
    expect(validateCreateCourse({ gpx })).toEqual({ name: "Loop" });
    // GPX coordinates are XML Schema decimals; 1.8e2 is not one.
    expect(() =>
      validateCreateCourse({ gpx: withPoints(`${good}<trkpt lat="60.2" lon="1.8e2"/>`) }),
    ).toThrow(/invalid coordinates \(lat=60\.2, lon=1\.8e2\)/);
    // Just past each boundary is out of range.
    expect(() =>
      validateCreateCourse({ gpx: withPoints(`${good}<trkpt lat="-90.0001" lon="24.9"/>`) }),
    ).toThrow(/invalid coordinates \(lat=-90\.0001, lon=24\.9\)/);
    expect(() =>
      validateCreateCourse({ gpx: withPoints(`${good}<trkpt lat="60.2" lon="180.0001"/>`) }),
    ).toThrow(/invalid coordinates \(lat=60\.2, lon=180\.0001\)/);
  });

  it("names the first invalid point among otherwise valid points", () => {
    // Live 2026-12-31: lat=91 among valid points reached Garmin, which
    // rejected the save with a raw DTO dump in the error.
    const gpx = withPoints(`${good}<trkpt lat="91" lon="24.9"/><trkpt lat="60.2" lon="25"/>`);
    expect(() => validateCreateCourse({ gpx })).toThrow(
      /Track point 2 has invalid coordinates \(lat=91, lon=24\.9\); lat must be a number -90\.\.90 and lon a number -180\.\.180\. Nothing was sent to Garmin\./,
    );
  });

  it("counts the invalid point's position across segments", () => {
    const gpx =
      `<gpx><trk><name>Loop</name><trkseg>${good}<trkpt lat="60.2" lon="25"/></trkseg>` +
      `<trkseg><trkpt lat="60.3" lon="181"/></trkseg></trk></gpx>`;
    expect(() => validateCreateCourse({ gpx })).toThrow(
      /Track point 3 has invalid coordinates \(lat=60\.3, lon=181\)/,
    );
  });

  it("validates a track point in an over-long tag the scanner discards", () => {
    // The tag is over MAX_TAG_LENGTH, so the scanner discards it — but
    // Garmin's parser would still see the point and reject the course.
    const long = `<trkpt lat="91" lon="24.9" note="${"x".repeat(5000)}"/>`;
    expect(() =>
      validateCreateCourse({ gpx: withPoints(`${good}${long}<trkpt lat="60.2" lon="25"/>`) }),
    ).toThrow(/Track point 2 has invalid coordinates \(lat=91, lon=24\.9\)/);
    // A valid over-long point counts, and keeps later indexes honest.
    const longValid = `<trkpt lat="60.15" lon="24.95" note="${"x".repeat(5000)}"/>`;
    expect(() =>
      validateCreateCourse({ gpx: withPoints(`${good}${longValid}<trkpt lat="91" lon="24.9"/>`) }),
    ).toThrow(/Track point 3 has invalid coordinates \(lat=91, lon=24\.9\)/);
  });

  it("rejects a namespace-prefixed point with invalid coordinates", () => {
    const gpx =
      `<g:gpx><g:trk><g:name>Loop</g:name><g:trkseg>` +
      `<g:trkpt lat="60.1" lon="24.9"/><g:trkpt lat="91" lon="24.9"/>` +
      `</g:trkseg></g:trk></g:gpx>`;
    expect(() => validateCreateCourse({ gpx })).toThrow(
      /Track point 2 has invalid coordinates \(lat=91, lon=24\.9\)/,
    );
  });

  it("names an over-long coordinate value as too long, not empty", () => {
    const gpx = withPoints(`${good}<trkpt lat="${"9".repeat(100)}" lon="24.9"/>`);
    expect(() => validateCreateCourse({ gpx })).toThrow(
      /invalid coordinates \(lat=\(too long\), lon=24\.9\)/,
    );
  });

  it("ignores invalid coordinates outside the track", () => {
    // Waypoints and route points are not imported as the course track, so
    // their coordinates do not reject an otherwise valid GPX.
    const gpx =
      `<gpx><wpt lat="91" lon="999"/><rte><rtept lat="91" lon="999"/></rte>` +
      `<trk><name>Loop</name><trkseg>${good}<trkpt lat="60.2" lon="25"/></trkseg></trk></gpx>`;
    expect(validateCreateCourse({ gpx })).toEqual({ name: "Loop" });
  });

  it("counts track points only under trk/trkseg, route points only under rte", () => {
    const stray =
      `<gpx><trk><name>Loop</name><trkpt lat="1" lon="2"/><trkpt lat="3" lon="4"/></trk>` +
      `<extensions><trkpt lat="1" lon="2"/><trkpt lat="3" lon="4"/></extensions></gpx>`;
    expect(() => validateCreateCourse({ gpx: stray })).toThrow(/0 track point/);
    const strayRoute = `<gpx><trk><name>Loop</name><trkseg>${good}</trkseg></trk><rtept lat="1" lon="2"/></gpx>`;
    expect(() => validateCreateCourse({ gpx: strayRoute })).toThrow(/1 track point(?!.*route)/s);
  });

  it("skips a DOCTYPE quote-aware, so quoted markup is not counted", () => {
    const gpx =
      `<?xml version="1.0"?><!DOCTYPE gpx [ <!ENTITY x "a>b <trkpt lat='1' lon='2'/>"> ]>` +
      `<gpx><trk><name>Loop</name><trkseg>${good}<trkpt lat="60.2" lon="25"/></trkseg></trk></gpx>`;
    expect(validateCreateCourse({ gpx })).toEqual({ name: "Loop" });
    const onlyQuoted =
      `<!DOCTYPE gpx "<trkpt lat='1' lon='2'/><trkpt lat='3' lon='4'/>">` +
      `<gpx><trk><name>Loop</name><trkseg>${good}</trkseg></trk></gpx>`;
    expect(() => validateCreateCourse({ gpx: onlyQuoted })).toThrow(/1 track point/);
  });

  it("does not count track points inside CDATA", () => {
    const gpx = withPoints(`${good}<![CDATA[<trkpt lat="1" lon="2"/>]]>`);
    expect(() => validateCreateCourse({ gpx })).toThrow(/1 track point/);
  });

  it("ignores route points alongside a valid track", () => {
    const gpx =
      `<gpx><rte><rtept lat="1" lon="2"/></rte><trk><name>Loop</name><trkseg>` +
      `${good}<trkpt lat="60.2" lon="25"/></trkseg></trk></gpx>`;
    expect(validateCreateCourse({ gpx })).toEqual({ name: "Loop" });
  });
});

describe("adversarial GPX (linear scanning)", () => {
  // ~1M characters each; a backtracking scanner takes many seconds on
  // these, a linear one well under the generous bound asserted here.
  const timed = (label: string, run: () => void) => {
    const start = Date.now();
    run();
    expect(Date.now() - start, label).toBeLessThan(5000);
  };

  it("handles unclosed tags, comments, CDATA and quotes in linear time", () => {
    timed("unclosed trkpt", () =>
      expect(() => validateCreateCourse({ gpx: "<trkpt ".repeat(150_000) })).toThrow(
        /0 track point/,
      ),
    );
    timed("unclosed comment", () => expect(gpxName("<!--".repeat(250_000))).toBeUndefined());
    timed("unclosed CDATA", () =>
      expect(() =>
        validateCreateCourse({
          gpx: "<![CDATA[".repeat(110_000) + `<trkpt lat="1" lon="2"/>`,
        }),
      ).toThrow(/0 track point/),
    );
    timed("unclosed quote", () =>
      expect(() => validateCreateCourse({ gpx: `<trkpt lat="` + "x".repeat(1_000_000) })).toThrow(
        /0 track point/,
      ),
    );
    timed("huge attribute list", () =>
      expect(() => validateCreateCourse({ gpx: `<trkpt ${"a='x' ".repeat(170_000)}` })).toThrow(
        /0 track point/,
      ),
    );
    timed("nested unclosed names", () =>
      expect(gpxName("<trk><name>" + "<name>".repeat(170_000))).toBeUndefined(),
    );
    timed("deep nesting with stray closes", () =>
      expect(gpxName("<a>".repeat(170_000) + "</b>".repeat(170_000))).toBeUndefined(),
    );
  }, 30_000);

  it("still finds a valid track after bogus unclosed tags", () => {
    const gpx = "<trkpt ".repeat(1_000) + GPX;
    expect(validateCreateCourse({ gpx })).toEqual({ name: "Home - Mustikkamaa" });
  });

  it("discards an over-long tag instead of counting points inside its quotes", () => {
    const gpx =
      `<gpx><trk><name>Loop</name><trkseg>` +
      `<foo note="${"x".repeat(5000)}<trkpt lat='1' lon='2'/>">` +
      `<trkpt lat="1" lon="2"/></trkseg></trk></gpx>`;
    expect(() => validateCreateCourse({ gpx })).toThrow(/1 track point/);
  });
});

describe("gpxName", () => {
  it("decodes XML entities", () => {
    expect(gpxName("<name>Fish &amp; Chips &lt;loop&gt;</name>")).toBe("Fish & Chips <loop>");
  });

  it("decodes numeric decimal and hex entities", () => {
    expect(gpxName("<trk><name>Caf&#233; &#x1F3C3;</name></trk>")).toBe("Café 🏃");
  });

  it("reads CDATA names literally, without entity decoding", () => {
    expect(gpxName("<trk><name><![CDATA[Fish &amp; Chips]]></name></trk>")).toBe(
      "Fish &amp; Chips",
    );
  });

  it("prefers the track name over metadata and waypoint names", () => {
    const gpx =
      `<gpx><metadata><name>Metadata</name></metadata>` +
      `<wpt lat="1" lon="2"><name>Waypoint</name></wpt>` +
      `<trk><name>Track</name><trkseg><trkpt lat="1" lon="2"/></trkseg></trk></gpx>`;
    expect(gpxName(gpx)).toBe("Track");
  });

  it("falls back to the metadata name, ignoring waypoint names", () => {
    const gpx =
      `<gpx><metadata><name>Metadata</name></metadata>` +
      `<wpt lat="1" lon="2"><name>Waypoint</name></wpt>` +
      `<trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk></gpx>`;
    expect(gpxName(gpx)).toBe("Metadata");
    const waypointOnly = `<gpx><wpt lat="1" lon="2"><name>Waypoint</name></wpt></gpx>`;
    expect(gpxName(waypointOnly)).toBeUndefined();
  });

  it("ignores names in comments and after the first track segment", () => {
    const gpx =
      `<gpx><!-- <trk><name>Fake</name></trk> -->` +
      `<trk><trkseg><trkpt lat="1" lon="2"/><name>Late</name></trkseg></trk></gpx>`;
    expect(gpxName(gpx)).toBeUndefined();
  });
});

describe("gpxName scoping", () => {
  it("checks later tracks when the first has no name before its segment", () => {
    const gpx =
      `<gpx><trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk>` +
      `<trk><name>Second</name><trkseg><trkpt lat="1" lon="2"/></trkseg></trk></gpx>`;
    expect(gpxName(gpx)).toBe("Second");
  });

  it("excludes author and extensions names inside a track", () => {
    const gpx =
      `<gpx><trk><author><name>Author</name></author>` +
      `<extensions><name>Extension</name></extensions>` +
      `<trkseg><trkpt lat="1" lon="2"/></trkseg></trk>` +
      `<trk><name>Real</name><trkseg/></trk></gpx>`;
    expect(gpxName(gpx)).toBe("Real");
  });

  it("excludes the metadata author name, keeping the direct metadata name", () => {
    const gpx = `<gpx><metadata><author><name>Author</name></author><name>Meta</name></metadata></gpx>`;
    expect(gpxName(gpx)).toBe("Meta");
    const authorOnly = `<gpx><metadata><author><name>Author</name></author></metadata></gpx>`;
    expect(gpxName(authorOnly)).toBeUndefined();
  });

  it("treats a comment inside CDATA as literal name text", () => {
    expect(gpxName("<trk><name><![CDATA[<!-- Loop -->]]></name></trk>")).toBe("<!-- Loop -->");
  });

  it("decodes entities in a single pass", () => {
    expect(gpxName("<trk><name>Fish &amp;lt; Chips</name></trk>")).toBe("Fish &lt; Chips");
  });

  it("collapses internal whitespace in GPX and explicit names", () => {
    expect(gpxName("<trk><name>Home\n   -\t Mustikkamaa</name></trk>")).toBe("Home - Mustikkamaa");
    expect(validateCreateCourse({ gpx: GPX, name: "  My\n  loop  " }).name).toBe("My loop");
  });
});

describe("buildCoursePayload", () => {
  it("overlays name, activity type and private rule on the import record", () => {
    const payload = buildCoursePayload(IMPORTED, "My loop", 99, "notes");
    expect(payload).toMatchObject({
      courseId: null,
      courseName: "My loop",
      activityTypePk: 99,
      rulePK: 2,
      description: "notes",
      distanceMeter: 5840,
      coordinateSystem: "WGS84",
      sourceTypeId: 3,
      startPoint: { latitude: 60.189, longitude: 24.976, elevation: null, distance: 0, timestamp: null },
    });
    expect(payload.geoPoints).toEqual(IMPORTED.geoPoints);
    // startPoint is a clone of the first geo point, not the same object.
    expect(payload.startPoint).not.toBe((payload.geoPoints as unknown[])[0]);
  });

  it("fills sourceTypeId, startPoint and coordinateSystem the save requires", () => {
    // Import record as Garmin returns it live: the three fields null/absent.
    const imported: GarminCourse = {
      courseId: null,
      geoPoints: [
        { latitude: 60.189, longitude: 24.976, elevation: 12, distance: 0, timestamp: null },
        { latitude: 60.18, longitude: 24.99, elevation: 9, distance: 5840, timestamp: null },
      ],
      sourceTypeId: null,
      startPoint: null,
      coordinateSystem: null,
    };
    const payload = buildCoursePayload(imported, "My loop", 99);
    expect(payload.sourceTypeId).toBe(3);
    expect(payload.startPoint).toEqual({
      latitude: 60.189,
      longitude: 24.976,
      elevation: 12,
      distance: 0,
      timestamp: null,
    });
    expect(payload.coordinateSystem).toBe("WGS84");
    // The import record itself is not mutated.
    expect(imported.sourceTypeId).toBeNull();
    expect(imported.startPoint).toBeNull();
  });

  it("overlays sourceTypeId, startPoint and coordinateSystem whatever the import carried", () => {
    // Even usable-looking imported values are replaced: only the template
    // values are evidenced, and an imported "3" must not go out as a string.
    for (const sourceTypeId of [7, "3", 0, -1, 1.5, "x"]) {
      const imported: GarminCourse = {
        ...structuredClone(IMPORTED),
        sourceTypeId,
        startPoint: { latitude: 1, longitude: 2 },
        coordinateSystem: " wgs84 ",
      };
      const payload = buildCoursePayload(imported, "My loop", 99);
      expect(payload.sourceTypeId).toBe(3);
      expect(payload.startPoint).toMatchObject({ latitude: 60.189, longitude: 24.976 });
      expect(payload.coordinateSystem).toBe("WGS84");
    }
  });

  it("throws when the first geo point cannot be the startPoint", () => {
    for (const geoPoints of [[], [{}, {}], [{ latitude: 91, longitude: 0 }, {}], "junk"]) {
      const imported = { ...structuredClone(IMPORTED), geoPoints } as GarminCourse;
      expect(() => buildCoursePayload(imported, "My loop", 99)).toThrow(/could not parse/);
    }
  });

  it("replaces an unusable startPoint with the first geo point", () => {
    for (const startPoint of [{}, { latitude: "60.189", longitude: 24.976 }, { latitude: 91, longitude: 0 }]) {
      const imported: GarminCourse = { ...structuredClone(IMPORTED), startPoint };
      const payload = buildCoursePayload(imported, "My loop", 99);
      expect(payload.startPoint).toMatchObject({ latitude: 60.189, longitude: 24.976 });
    }
  });

  it("omits description when not given", () => {
    expect(buildCoursePayload(IMPORTED, "My loop", 99)).not.toHaveProperty("description");
  });

  it("drops conflicting imported keys and an imported description", () => {
    const imported: GarminCourse = {
      ...structuredClone(IMPORTED),
      activityType: { typeKey: "running" },
      name: "Imported name",
      privacy: "public",
      allowedPrivacyList: ["public"],
      privacyType: "public",
      privacyRule: { typeId: 1, typeKey: "public" },
      description: "Imported surprise",
      userProfilePk: 555,
    };
    const payload = buildCoursePayload(imported, "My loop", 99);
    expect(payload).not.toHaveProperty("activityType");
    expect(payload).not.toHaveProperty("name");
    expect(payload).not.toHaveProperty("privacy");
    expect(payload).not.toHaveProperty("allowedPrivacyList");
    expect(payload).not.toHaveProperty("privacyType");
    expect(payload).not.toHaveProperty("privacyRule");
    expect(payload).not.toHaveProperty("description");
    // Owner IDs stay: the save may require them from the import record.
    expect(payload.userProfilePk).toBe(555);
    expect(payload.courseName).toBe("My loop");
    // The import record itself is not mutated.
    expect(imported.description).toBe("Imported surprise");
  });

  it("clones the point arrays so payload and import cannot mutate each other", () => {
    const imported = structuredClone(IMPORTED);
    const payload = buildCoursePayload(imported, "My loop", 99);
    expect(payload.geoPoints).toEqual(imported.geoPoints);
    expect(payload.geoPoints).not.toBe(imported.geoPoints);
    expect(payload.coursePoints).not.toBe(imported.coursePoints);
    (payload.geoPoints as unknown[]).push({ latitude: 0, longitude: 0 });
    expect(imported.geoPoints).toHaveLength(2);
  });

  it("trims the description and omits an empty one", () => {
    expect(buildCoursePayload(IMPORTED, "My loop", 99, "  notes  ").description).toBe("notes");
    expect(buildCoursePayload(IMPORTED, "My loop", 99, "   ")).not.toHaveProperty("description");
  });
});

describe("resolveActivityTypeId", () => {
  it("rejects a catalogue entry with a non-positive typeId", async () => {
    const client = fakeClient({
      getActivityTypes: vi.fn(async () => [{ typeId: 0, typeKey: "trail_running" }]),
    });
    await expect(resolveActivityTypeId(client, "trail_running")).rejects.toThrow(
      /no "trail_running"/,
    );
  });

  it("wraps catalogue failures as failed-before-import, but rethrows auth errors", async () => {
    const failing = fakeClient({
      getActivityTypes: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    await expect(resolveActivityTypeId(failing, "running")).rejects.toThrow(
      /failed before import, nothing saved \(boom\)/,
    );
    const unauthenticated = fakeClient({
      getActivityTypes: vi.fn(async () => {
        throw new GarminAuthError("nope");
      }),
    });
    const failure = await resolveActivityTypeId(unauthenticated, "running").catch(
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(GarminAuthError);
    expect((failure as Error).message).toBe("nope Nothing was saved; safe to retry after sign-in.");
  });
});

describe("resolveActivityTypeId catalogue hygiene", () => {
  it("skips hidden entries and non-safe-integer typeIds", async () => {
    const hiddenOnly = fakeClient({
      getActivityTypes: vi.fn(async () => [
        { typeId: 99, typeKey: "trail_running", isHidden: true },
      ]),
    });
    await expect(resolveActivityTypeId(hiddenOnly, "trail_running")).rejects.toThrow(
      /no "trail_running"/,
    );
    const hiddenThenVisible = fakeClient({
      getActivityTypes: vi.fn(async () => [
        { typeId: 98, typeKey: "trail_running", isHidden: true },
        { typeId: 99, typeKey: "trail_running", isHidden: false },
      ]),
    });
    await expect(resolveActivityTypeId(hiddenThenVisible, "trail_running")).resolves.toBe(99);
    for (const typeId of [1.5, 2 ** 53, -3]) {
      const bad = fakeClient({
        getActivityTypes: vi.fn(async () => [{ typeId, typeKey: "running" }]),
      });
      await expect(resolveActivityTypeId(bad, "running")).rejects.toThrow(/no "running"/);
    }
  });
});

describe("mergeTrackSegments", () => {
  const pt = (lat: string) => `<trkpt lat="${lat}" lon="24.9"><ele>10</ele></trkpt>`;

  it("returns a single-segment GPX unchanged", () => {
    expect(mergeTrackSegments(GPX)).toEqual({ gpx: GPX, segments: 1, tracks: 1 });
    expect(mergeTrackSegments("<gpx/>")).toEqual({ gpx: "<gpx/>", segments: 0, tracks: 0 });
  });

  it("concatenates segments in document order, points verbatim", () => {
    const gpx =
      `<gpx><metadata><name>M</name></metadata><wpt lat="60" lon="24"/>` +
      `<trk><name>Loop</name><trkseg>${pt("60.1")}</trkseg>` +
      `<trkseg>${pt("60.2")}<trkpt lat="60.3" lon="24.9"><time>2026-12-31T10:00:00Z</time></trkpt></trkseg></trk></gpx>`;
    const merged = mergeTrackSegments(gpx);
    expect(merged.segments).toBe(2);
    expect(merged.gpx).toBe(
      `<gpx><metadata><name>M</name></metadata><wpt lat="60" lon="24"/>` +
        `<trk><name>Loop</name><trkseg>${pt("60.1")}${pt("60.2")}` +
        `<trkpt lat="60.3" lon="24.9"><time>2026-12-31T10:00:00Z</time></trkpt></trkseg></trk></gpx>`,
    );
  });

  it("merges segments from later tracks and removes those tracks", () => {
    const gpx =
      `<gpx><trk><name>A</name><trkseg>${pt("60.1")}</trkseg></trk>` +
      `<trk><name>B</name><trkseg>${pt("60.2")}</trkseg><trkseg>${pt("60.3")}</trkseg></trk></gpx>`;
    const merged = mergeTrackSegments(gpx);
    expect(merged.segments).toBe(3);
    expect(merged.tracks).toBe(2);
    expect(merged.gpx).toBe(
      `<gpx><trk><name>A</name><trkseg>${pt("60.1")}${pt("60.2")}${pt("60.3")}</trkseg></trk></gpx>`,
    );
  });

  it("expands a self-closing first segment", () => {
    const gpx = `<gpx><trk><trkseg/><trkseg>${pt("60.1")}${pt("60.2")}</trkseg></trk></gpx>`;
    expect(mergeTrackSegments(gpx)).toEqual({
      gpx: `<gpx><trk><trkseg>${pt("60.1")}${pt("60.2")}</trkseg></trk></gpx>`,
      segments: 2,
      tracks: 1,
    });
  });

  it("keeps namespace prefixes on the merged document", () => {
    const gpx =
      `<g:gpx><g:trk><g:trkseg><g:trkpt lat="60.1" lon="24.9"/></g:trkseg>` +
      `<g:trkseg><g:trkpt lat="60.2" lon="24.9"/></g:trkseg></g:trk></g:gpx>`;
    expect(mergeTrackSegments(gpx).gpx).toBe(
      `<g:gpx><g:trk><g:trkseg><g:trkpt lat="60.1" lon="24.9"/>` +
        `<g:trkpt lat="60.2" lon="24.9"/></g:trkseg></g:trk></g:gpx>`,
    );
  });

  it("ignores segment-looking text in comments and CDATA", () => {
    const gpx =
      `<gpx><!-- <trkseg>${pt("60.9")}</trkseg> --><trk><name><![CDATA[<trkseg>]]></name>` +
      `<trkseg>${pt("60.1")}${pt("60.2")}</trkseg></trk></gpx>`;
    expect(mergeTrackSegments(gpx)).toEqual({ gpx, segments: 1, tracks: 1 });
  });

  it("does not let a <trk> inside extensions hijack the merge", () => {
    const gpx =
      `<gpx><extensions><trk><trkseg>${pt("60.9")}</trkseg></trk></extensions>` +
      `<trk><trkseg>${pt("60.1")}</trkseg><trkseg>${pt("60.2")}</trkseg></trk></gpx>`;
    const merged = mergeTrackSegments(gpx);
    expect(merged.segments).toBe(2);
    expect(merged.gpx).toBe(
      `<gpx><extensions><trk><trkseg>${pt("60.9")}</trkseg></trk></extensions>` +
        `<trk><trkseg>${pt("60.1")}${pt("60.2")}</trkseg></trk></gpx>`,
    );
  });

  it("leaves a nested <trk> untouched instead of duplicating its segment", () => {
    const gpx = `<gpx><trk><trk><trkseg>${pt("60.1")}</trkseg></trk><trkseg>${pt("60.2")}</trkseg></trk></gpx>`;
    expect(mergeTrackSegments(gpx)).toEqual({ gpx, segments: 1, tracks: 1 });
  });

  it("rejects when a segment tag is too long to scan", () => {
    // The scanner discards tags over MAX_TAG_LENGTH; Garmin's parser would
    // still see this segment and drop its points, so passing the GPX
    // through would silently truncate the course.
    const gpx =
      `<gpx><trk><name>L</name><trkseg>${pt("60.1")}${pt("60.2")}</trkseg>` +
      `<trkseg data="${"x".repeat(5000)}">${pt("60.3")}</trkseg></trk></gpx>`;
    expect(() => mergeTrackSegments(gpx)).toThrow(/cannot be merged safely.*too long to scan/s);
  });

  it("carries namespace declarations from removed tracks onto the target segment", () => {
    const gpx =
      `<gpx><trk><trkseg>${pt("60.1")}</trkseg></trk>` +
      `<trk xmlns:x="urn:x"><trkseg><x:trkpt lat="60.2" lon="24.9"/></trkseg></trk></gpx>`;
    expect(mergeTrackSegments(gpx).gpx).toBe(
      `<gpx><trk><trkseg xmlns:x="urn:x">${pt("60.1")}<x:trkpt lat="60.2" lon="24.9"/></trkseg></trk></gpx>`,
    );
  });

  it("keeps declarations on a self-closing first segment", () => {
    const gpx =
      `<gpx xmlns:g="urn:g"><trk><g:trkseg xmlns:g="urn:g"/>` +
      `<trkseg>${pt("60.1")}${pt("60.2")}</trkseg></trk></gpx>`;
    expect(mergeTrackSegments(gpx).gpx).toBe(
      `<gpx xmlns:g="urn:g"><trk><g:trkseg xmlns:g="urn:g">${pt("60.1")}${pt("60.2")}</g:trkseg></trk></gpx>`,
    );
  });

  it("rejects conflicting namespace declarations instead of emitting invalid XML", () => {
    const gpx =
      `<gpx><trk><trkseg xmlns:x="urn:a">${pt("60.1")}</trkseg></trk>` +
      `<trk xmlns:x="urn:b"><trkseg><x:trkpt lat="60.2" lon="24.9"/></trkseg></trk></gpx>`;
    expect(() => mergeTrackSegments(gpx)).toThrow(/cannot be merged safely.*namespace/s);
  });

  it("merges past many empty tracks", () => {
    const gpx =
      `<gpx><trk><trkseg>${pt("60.1")}</trkseg><trkseg>${pt("60.2")}</trkseg></trk>` +
      `<trk/>`.repeat(5000) +
      `</gpx>`;
    const merged = mergeTrackSegments(gpx);
    expect(merged.segments).toBe(2);
    expect(merged.gpx).toBe(`<gpx><trk><trkseg>${pt("60.1")}${pt("60.2")}</trkseg></trk></gpx>`);
  });

  it("rejects unclosed segment or track nesting instead of truncating", () => {
    const unclosedSegment = `<gpx><trk><trkseg>${pt("60.1")}</trkseg><trkseg>${pt("60.2")}</trk></gpx>`;
    expect(() => mergeTrackSegments(unclosedSegment)).toThrow(/cannot be merged safely/);
    const unclosedTrack = `<gpx><trk><trkseg>${pt("60.1")}</trkseg><trkseg>${pt("60.2")}</trkseg></gpx>`;
    expect(() => mergeTrackSegments(unclosedTrack)).toThrow(/cannot be merged safely/);
  });
});

describe("createCourseFromGpx", () => {
  it("imports, then saves with the resolved activity type, and shapes the result", async () => {
    const client = fakeClient();
    const result = await createCourseFromGpx(client, { gpx: GPX });
    expect(client.importCourseGpx).toHaveBeenCalledWith(GPX);
    expect(client.createCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        courseName: "Home - Mustikkamaa",
        activityTypePk: 99, // trail_running, resolved from the catalogue
        rulePK: 2,
        // Filled from the import record, whose live values are null.
        sourceTypeId: 3,
        startPoint: expect.objectContaining({ latitude: 60.189, longitude: 24.976 }),
        coordinateSystem: "WGS84",
      }),
    );
    expect(result).toMatchObject({
      courseId: 12345,
      name: "Home - Mustikkamaa",
      activityType: "trail_running",
      distanceMeter: 5840,
      elevationGainMeter: 42,
    });
    expect(result.note).toMatch(/Send to Device/);
  });

  it("validates before any Garmin request", async () => {
    const client = fakeClient();
    await expect(createCourseFromGpx(client, { gpx: "<gpx/>" })).rejects.toThrow(/at least 2/);
    expect(client.getActivityTypes).not.toHaveBeenCalled();
    expect(client.importCourseGpx).not.toHaveBeenCalled();
    expect(client.createCourse).not.toHaveBeenCalled();
  });

  it("says nothing was saved when the import has no usable first geo point", async () => {
    const client = fakeClient({
      importCourseGpx: vi.fn(async () => ({
        courseId: null,
        geoPoints: [{}, { latitude: 60.18, longitude: 24.99 }],
        sourceTypeId: null,
        startPoint: { latitude: 60.189, longitude: 24.976 },
      })),
    });
    await expect(createCourseFromGpx(client, { gpx: GPX })).rejects.toThrow(
      /could not parse.*Nothing was saved/s,
    );
    expect(client.createCourse).not.toHaveBeenCalled();
  });

  it("says nothing was saved when Garmin definitively rejects the save (4xx)", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async () => {
        throw new GarminApiError(400, "Bad Request", "course name taken");
      }),
    });
    await expect(createCourseFromGpx(client, { gpx: GPX })).rejects.toThrow(
      /Nothing was saved.*retrying is safe/s,
    );
    expect(client.importCourseGpx).toHaveBeenCalledOnce();
  });

  it.each([
    ["rate limit error", new GarminRateLimitError()],
    ["429 API error", new GarminApiError(429, "Too Many Requests")],
    ["408 API error", new GarminApiError(408, "Request Timeout")],
    ["425 API error", new GarminApiError(425, "Too Early")],
    ["network error", new GarminNetworkError("socket reset")],
    ["5xx API error", new GarminApiError(503, "Service Unavailable")],
    ["unknown error", new Error("boom")],
  ])("reports an unknown outcome on %s, never claiming nothing was saved", async (_label, err) => {
    const client = fakeClient({
      createCourse: vi.fn(async () => {
        throw err;
      }),
    });
    const failure = await createCourseFromGpx(client, { gpx: GPX }).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toMatch(/outcome is unknown/);
    expect(failure.message).toMatch(/Check list-courses before retrying/);
    expect(failure.message).not.toMatch(/Nothing was saved/);
  });

  it.each([
    ["an empty object", {}],
    ["undefined", undefined],
    ["a null courseId", { courseId: null }],
    ["a zero courseId", { courseId: 0 }],
    ["a float courseId", { courseId: 1.5 }],
    ["an unsafe courseId", { courseId: 2 ** 53 }],
    ["an unsafe string courseId", { courseId: "9007199254740993" }],
    ["a hex string courseId", { courseId: "0x2A" }],
  ])("reports an unknown outcome when the save returns %s", async (_label, created) => {
    const client = fakeClient({
      createCourse: vi.fn(async () => created as GarminCourse),
    });
    await expect(createCourseFromGpx(client, { gpx: GPX })).rejects.toThrow(
      /outcome is unknown.*Check list-courses before retrying/s,
    );
  });

  it("falls back to imported distance/elevation and the requested name", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async () => ({ courseId: 7, courseName: 42 }) as unknown as GarminCourse),
    });
    const result = await createCourseFromGpx(client, { gpx: GPX });
    expect(result).toMatchObject({
      courseId: 7,
      name: "Home - Mustikkamaa",
      distanceMeter: 5840,
      elevationGainMeter: 42,
    });
  });

  it("accepts a numeric-string courseId from the save", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async () => ({ courseId: "12345" }) as unknown as GarminCourse),
    });
    await expect(createCourseFromGpx(client, { gpx: GPX })).resolves.toMatchObject({
      courseId: 12345,
    });
  });

  it("treats a negative created distance as missing, falling back then to null", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async () => ({ courseId: 7, distanceMeter: -5 })),
    });
    await expect(createCourseFromGpx(client, { gpx: GPX })).resolves.toMatchObject({
      distanceMeter: 5840,
    });
    const noFallback = fakeClient({
      importCourseGpx: vi.fn(async () => ({
        ...structuredClone(IMPORTED),
        distanceMeter: -1,
      })),
      createCourse: vi.fn(async () => ({ courseId: 7, distanceMeter: -5 })),
    });
    await expect(createCourseFromGpx(noFallback, { gpx: GPX })).resolves.toMatchObject({
      distanceMeter: null,
    });
  });

  it("says nothing was saved when the import itself fails", async () => {
    const client = fakeClient({
      importCourseGpx: vi.fn(async () => {
        throw new GarminNetworkError("socket reset");
      }),
    });
    await expect(createCourseFromGpx(client, { gpx: GPX })).rejects.toThrow(
      /Importing the GPX into Garmin failed \(socket reset\).*Nothing was saved.*retrying is safe/s,
    );
    expect(client.createCourse).not.toHaveBeenCalled();
  });

  it.each([
    ["import", "importCourseGpx"],
    ["save", "createCourse"],
  ] as const)(
    "preserves the auth class with nothing-saved context on %s auth failure",
    async (_label, method) => {
      const client = fakeClient({
        [method]: vi.fn(async () => {
          throw new GarminTokenExpiredError("Token rejected after refresh");
        }),
      } as Partial<CourseClient>);
      const failure = await createCourseFromGpx(client, { gpx: GPX }).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(GarminTokenExpiredError);
      expect((failure as Error).message).toBe(
        "Token rejected after refresh Nothing was saved; safe to retry after sign-in.",
      );
    },
  );

  it("fails before importing when the activity type is unknown to Garmin", async () => {
    const client = fakeClient({ getActivityTypes: vi.fn(async () => []) });
    await expect(createCourseFromGpx(client, { gpx: GPX, activityType: "hiking" })).rejects.toThrow(
      /no "hiking"/,
    );
    expect(client.importCourseGpx).not.toHaveBeenCalled();
  });
});

describe("listCourses", () => {
  it("unwraps the envelope and trims each course", async () => {
    const client = fakeClient({
      getCourses: vi.fn(async () => ({
        coursesForUser: [
          {
            courseId: 7,
            courseName: "Loop",
            distanceInMeters: 5840,
            activityTypePk: 99,
            createdDateFormatted: "2026-12-30",
            geoPoints: [{ latitude: 1, longitude: 2 }],
            userProfilePk: 555,
          },
        ],
      })),
    });
    await expect(listCourses(client)).resolves.toEqual([
      {
        courseId: 7,
        name: "Loop",
        distanceMeter: 5840,
        activityType: "trail_running",
        createdDate: "2026-12-30",
      },
    ]);
  });

  it("keeps the numeric activity type when the catalogue lookup fails", async () => {
    const client = fakeClient({
      getCourses: vi.fn(async () => ({
        coursesForUser: [{ courseId: 7, courseName: "Loop", activityTypePk: 99 }],
      })),
      getActivityTypes: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    const [course] = await listCourses(client);
    expect(course?.activityType).toBe(99);
  });

  it("accepts a bare array", async () => {
    const client = fakeClient({
      getCourses: vi.fn(async () => [{ courseId: 7, courseName: "Loop" }]),
    });
    await expect(listCourses(client)).resolves.toEqual([
      { courseId: 7, name: "Loop", distanceMeter: null, activityType: null, createdDate: null },
    ]);
  });

  it.each([[null], ["junk"], [42], [[{ courseId: 7 }]]])(
    "throws instead of silently dropping a non-object entry: %j",
    async (entry) => {
      const client = fakeClient({
        getCourses: vi.fn(async () => [{ courseId: 7, courseName: "Loop" }, entry]),
      });
      await expect(listCourses(client)).rejects.toThrow(/unexpected courses response shape/);
    },
  );

  it.each([
    ["an empty object", {}],
    ["null", null],
    ["a string", "nope"],
    ["a non-array coursesForUser", { coursesForUser: { courseId: 7 } }],
    ["a null coursesForUser", { coursesForUser: null }],
  ])("throws on an unknown envelope: %s", async (_label, raw) => {
    const client = fakeClient({ getCourses: vi.fn(async () => raw) });
    await expect(listCourses(client)).rejects.toThrow(/unexpected courses response shape/);
  });
});

describe("shapeCourse", () => {
  it("prefers distanceMeter and an embedded typeKey when present", () => {
    expect(
      shapeCourse({
        courseId: 1,
        courseName: "A",
        distanceMeter: 100,
        distanceInMeters: 90,
        activityType: { typeKey: "running" },
        createDate: "2026-01-01",
      }),
    ).toEqual({
      courseId: 1,
      name: "A",
      distanceMeter: 100,
      activityType: "running",
      createdDate: "2026-01-01",
    });
  });

  it("only passes through correctly typed fields", () => {
    expect(
      shapeCourse({
        courseId: "7",
        courseName: 42,
        distanceMeter: "5840",
        activityType: { typeKey: 99 },
        activityTypePk: "99",
        createDate: { formatted: "2026-01-01" },
        createdDate: "2026-01-02",
      }),
    ).toEqual({
      courseId: 7,
      name: null,
      distanceMeter: null,
      activityType: 99,
      createdDate: "2026-01-02",
    });
  });

  it("accepts string and numeric activityType forms", () => {
    expect(shapeCourse({ activityType: "hiking" }).activityType).toBe("hiking");
    expect(shapeCourse({ activityType: 3 }).activityType).toBe(3);
    const byId = new Map([[99, "trail_running"]]);
    expect(shapeCourse({ activityTypePk: "99" }, byId).activityType).toBe("trail_running");
  });

  it("tries each created-date field, string or number only", () => {
    expect(shapeCourse({ creationDate: 1767225600000 }).createdDate).toBe(1767225600000);
    expect(shapeCourse({ createdDateFormatted: "2026-01-01" }).createdDate).toBe("2026-01-01");
    expect(shapeCourse({ createDate: null, createdDate: true }).createdDate).toBeNull();
  });
});

describe("shapeCourse hygiene", () => {
  it("nulls an invalid courseId, a negative distance and an empty name", () => {
    for (const courseId of [0, -1, 1.5, 2 ** 53, "0x2A", "1e3", true]) {
      expect(shapeCourse({ courseId }).courseId).toBeNull();
    }
    expect(shapeCourse({ courseId: "42" }).courseId).toBe(42);
    expect(shapeCourse({ distanceMeter: -5, distanceInMeters: 100 }).distanceMeter).toBe(100);
    expect(shapeCourse({ distanceMeter: -5 }).distanceMeter).toBeNull();
    expect(shapeCourse({ courseName: "" }).name).toBeNull();
    expect(shapeCourse({ courseName: "   " }).name).toBeNull();
  });
});

describe("deleteCourseInputSchema", () => {
  it("accepts a positive integer ID, number or numeric string", () => {
    expect(deleteCourseInputSchema.parse({ courseId: 42 })).toEqual({ courseId: 42 });
    expect(deleteCourseInputSchema.parse({ courseId: "42" })).toEqual({ courseId: 42 });
  });

  it.each([
    0,
    -1,
    1.5,
    2 ** 53,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "",
    "0",
    "-42",
    "abc",
    "1.5",
    "42.0",
    "0x2A",
    "1e3",
    " 42",
    "42 ",
    "9007199254740993",
    true,
    false,
    [42],
    { courseId: 42 },
    null,
    undefined,
  ])("rejects %j", (courseId) => {
    expect(deleteCourseInputSchema.safeParse({ courseId }).success).toBe(false);
  });
});

describe("createCourseFromGpx privacy/activity verification", () => {
  it("reports private and the type only when Garmin's response confirms them", async () => {
    const result = await createCourseFromGpx(fakeClient(), { gpx: GPX });
    expect(result).toMatchObject({
      privacy: "private",
      activityType: "trail_running",
      requestedActivityType: "trail_running",
    });
    expect(result.note).toMatch(/Garmin confirmed it as a private trail_running course/);
  });

  it("warns loudly when Garmin reports the course as not private (rulePK)", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async (payload: Record<string, unknown>) => ({
        ...payload,
        courseId: 7,
        rulePK: 1,
      })),
    });
    const result = await createCourseFromGpx(client, { gpx: GPX });
    expect(result.privacy).toBe("not private (rulePK 1)");
    expect(result.note).toMatch(/WARNING: Garmin reports this course as not private/);
    expect(result.note).toMatch(/may be visible to others/);
    expect(result.note).not.toMatch(/confirmed it as a private/);
  });

  it("warns when Garmin reports a public privacy string", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async () => ({ courseId: 7, privacy: "public", activityTypePk: 99 })),
    });
    const result = await createCourseFromGpx(client, { gpx: GPX });
    expect(result.privacy).toBe("public");
    expect(result.note).toMatch(/WARNING.*as public, not private/);
  });

  it("reads privacyRule object from Garmin's save response", async () => {
    const priv = fakeClient({
      createCourse: vi.fn(async () => ({
        courseId: 7,
        privacyRule: { typeId: 2, typeKey: "private" },
        activityTypePk: 99,
      })),
    });
    const privResult = await createCourseFromGpx(priv, { gpx: GPX });
    expect(privResult.privacy).toBe("private");
    expect(privResult.note).toMatch(/Garmin confirmed it as a private trail_running course/);

    const pub = fakeClient({
      createCourse: vi.fn(async () => ({
        courseId: 7,
        privacyRule: { typeId: 1, typeKey: "public" },
        activityTypePk: 99,
      })),
    });
    const pubResult = await createCourseFromGpx(pub, { gpx: GPX });
    expect(pubResult.privacy).toBe("public");
    expect(pubResult.note).toMatch(/WARNING.*as public, not private/);

    const pubIdOnly = fakeClient({
      createCourse: vi.fn(async () => ({
        courseId: 7,
        privacyRule: { typeId: 1 },
        activityTypePk: 99,
      })),
    });
    const pubIdResult = await createCourseFromGpx(pubIdOnly, { gpx: GPX });
    expect(pubIdResult.privacy).toBe("not private (rulePK 1)");
    expect(pubIdResult.note).toMatch(/WARNING.*not private \(rulePK 1\)/);
  });

  it("still reports unconfirmed privacy when activity type also mismatches", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async () => ({ courseId: 7, activityTypePk: 1 })),
    });
    const result = await createCourseFromGpx(client, { gpx: GPX });
    expect(result.privacy).toBe("not-confirmed");
    expect(result.activityType).toBe("running");
    expect(result.note).toMatch(/did not confirm private/);
    expect(result.note).toMatch(/set it to private if it is not/);
    expect(result.note).toMatch(/WARNING.*activity type as running, not trail_running/);
  });

  it("still reports unconfirmed activity type when privacy also mismatches", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async () => ({ courseId: 7, rulePK: 1 })),
    });
    const result = await createCourseFromGpx(client, { gpx: GPX });
    expect(result.privacy).toBe("not private (rulePK 1)");
    expect(result.activityType).toBeNull();
    expect(result.note).toMatch(/did not confirm trail_running/);
    expect(result.note).toMatch(/WARNING.*not private \(rulePK 1\)/);
  });

  it("softens to not-confirmed when the response carries neither field", async () => {
    const client = fakeClient({
      createCourse: vi.fn(async () => ({ courseId: 7, courseName: "Loop" })),
    });
    const result = await createCourseFromGpx(client, { gpx: GPX });
    expect(result.privacy).toBe("not-confirmed");
    expect(result.activityType).toBeNull();
    expect(result.requestedActivityType).toBe("trail_running");
    expect(result.note).toMatch(/did not confirm private or trail_running/);
    expect(result.note).toMatch(/check the course in the Garmin Connect app/);
    expect(result.note).not.toMatch(/as a private/);
  });

  it("reports the response activity type and warns on a mismatch", async () => {
    const byPk = fakeClient({
      createCourse: vi.fn(async () => ({ courseId: 7, rulePK: 2, activityTypePk: 1 })),
    });
    const result = await createCourseFromGpx(byPk, { gpx: GPX });
    expect(result.activityType).toBe("running");
    expect(result.privacy).toBe("private");
    expect(result.note).toMatch(/WARNING.*activity type as running, not trail_running/);

    const embedded = fakeClient({
      createCourse: vi.fn(async () => ({
        courseId: 7,
        rulePK: 2,
        activityType: { typeKey: "hiking" },
      })),
    });
    await expect(createCourseFromGpx(embedded, { gpx: GPX })).resolves.toMatchObject({
      activityType: "hiking",
    });
  });

  it("sends the GPX with a UTF-8 encoding declaration", async () => {
    expect(normalizeGpxEncoding(`<?xml version="1.0" encoding="ISO-8859-1"?><gpx/>`)).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><gpx/>`,
    );
    expect(normalizeGpxEncoding(`<?xml version='1.0' encoding='windows-1252'?>`)).toContain(
      "encoding='UTF-8'",
    );
    expect(normalizeGpxEncoding(GPX)).toBe(GPX);
    const client = fakeClient();
    await createCourseFromGpx(client, {
      gpx: GPX.replace(`<?xml version="1.0"?>`, `<?xml version="1.0" encoding="ISO-8859-1"?>`),
    });
    expect(client.importCourseGpx).toHaveBeenCalledWith(
      expect.stringContaining(`encoding="UTF-8"`),
    );
    expect(client.importCourseGpx).not.toHaveBeenCalledWith(expect.stringContaining("ISO-8859-1"));
  });

  it("merges track segments before import and says so in the note", async () => {
    // Garmin import keeps only the first segment (live 2026-12-31: a
    // 3-segment track saved as its first segment alone), so the merged
    // single-segment GPX is what must reach import.
    const multi =
      `<gpx version="1.1"><trk><name>Loop</name>` +
      `<trkseg><trkpt lat="60.1" lon="24.9"/></trkseg>` +
      `<trkseg><trkpt lat="60.2" lon="25.0"/></trkseg>` +
      `<trkseg><trkpt lat="60.3" lon="25.1"/></trkseg></trk></gpx>`;
    const client = fakeClient();
    const result = await createCourseFromGpx(client, { gpx: multi });
    expect(client.importCourseGpx).toHaveBeenCalledWith(
      `<gpx version="1.1"><trk><name>Loop</name><trkseg>` +
        `<trkpt lat="60.1" lon="24.9"/><trkpt lat="60.2" lon="25.0"/><trkpt lat="60.3" lon="25.1"/>` +
        `</trkseg></trk></gpx>`,
    );
    expect(result.note).toMatch(/3 track segments, merged into one track/);
  });

  it("merges segments across tracks before import and says so in the note", async () => {
    const multiTrack =
      `<gpx><trk><name>Loop</name><trkseg><trkpt lat="60.1" lon="24.9"/></trkseg></trk>` +
      `<trk><trkseg><trkpt lat="60.2" lon="25.0"/></trkseg></trk></gpx>`;
    const client = fakeClient();
    const result = await createCourseFromGpx(client, { gpx: multiTrack });
    expect(client.importCourseGpx).toHaveBeenCalledWith(
      `<gpx><trk><name>Loop</name><trkseg><trkpt lat="60.1" lon="24.9"/>` +
        `<trkpt lat="60.2" lon="25.0"/></trkseg></trk></gpx>`,
    );
    // Two tracks, not two segments: the note must say so.
    expect(result.note).toMatch(/The GPX had 2 tracks, merged into one track/);
    expect(result.note).not.toMatch(/track segments/);
  });

  it("names both counts in the note when tracks hold several segments", async () => {
    const multi =
      `<gpx><trk><name>Loop</name><trkseg><trkpt lat="60.1" lon="24.9"/></trkseg>` +
      `<trkseg><trkpt lat="60.2" lon="25.0"/></trkseg></trk>` +
      `<trk><trkseg><trkpt lat="60.3" lon="25.1"/></trkseg></trk></gpx>`;
    const client = fakeClient();
    const result = await createCourseFromGpx(client, { gpx: multi });
    expect(result.note).toMatch(/The GPX had 2 tracks \(3 segments\), merged into one track/);
  });

  it("rejects an out-of-range coordinate before any Garmin request", async () => {
    const bad =
      `<gpx><trk><name>Loop</name><trkseg><trkpt lat="60.1" lon="24.9"/>` +
      `<trkpt lat="91" lon="24.9"/><trkpt lat="60.2" lon="25"/></trkseg></trk></gpx>`;
    const client = fakeClient();
    await expect(createCourseFromGpx(client, { gpx: bad })).rejects.toThrow(
      /Track point 2 has invalid coordinates \(lat=91, lon=24\.9\).*Nothing was sent to Garmin/s,
    );
    expect(client.getActivityTypes).not.toHaveBeenCalled();
    expect(client.importCourseGpx).not.toHaveBeenCalled();
  });

  it("rejects a malformed multi-segment GPX before any Garmin request", async () => {
    const malformed =
      `<gpx><trk><name>Loop</name><trkseg><trkpt lat="60.1" lon="24.9"/></trkseg>` +
      `<trkseg><trkpt lat="60.2" lon="25.0"/></trk></gpx>`;
    const client = fakeClient();
    await expect(createCourseFromGpx(client, { gpx: malformed })).rejects.toThrow(
      /cannot be merged safely.*Nothing was sent to Garmin/s,
    );
    expect(client.getActivityTypes).not.toHaveBeenCalled();
    expect(client.importCourseGpx).not.toHaveBeenCalled();
  });

  it("does not contradict itself when the import answer is unconfirmed (5xx)", async () => {
    const client = fakeClient({
      importCourseGpx: vi.fn(async () => {
        throw new GarminUnconfirmedError("API error: 500 Internal Server Error: boom");
      }),
    });
    const failure = await createCourseFromGpx(client, { gpx: GPX }).catch((e: Error) => e);
    expect(failure.message).toMatch(
      /Importing the GPX into Garmin failed \(API error: 500 Internal Server Error: boom\)/,
    );
    expect(failure.message).toMatch(/Nothing was saved.*retrying is safe/s);
    expect(failure.message).not.toMatch(/didn't confirm this change/);
  });
});

describe("deleteCourse", () => {
  it("deletes and reports the ID", async () => {
    const client = fakeClient();
    await expect(deleteCourse(client, 42)).resolves.toEqual({ deleted: true, courseId: 42 });
    expect(client.deleteCourse).toHaveBeenCalledWith(42);
  });

  it.each([
    ["auth", new GarminAuthError("nope"), GarminAuthError],
    ["token expired", new GarminTokenExpiredError("gone"), GarminTokenExpiredError],
  ] as const)("preserves the %s class, context exactly once", async (_label, err, klass) => {
    const client = fakeClient({
      deleteCourse: vi.fn(async () => {
        throw err;
      }),
    });
    const failure = await deleteCourse(client, 42).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(klass);
    const message = (failure as Error).message;
    expect(message.match(/Nothing was deleted; safe to retry after sign-in\./g)).toHaveLength(1);
  });

  it("reports a 404 as already deleted or wrong ID, never as nothing deleted", async () => {
    const client = fakeClient({
      deleteCourse: vi.fn(async () => {
        throw new GarminApiError(404, "Not Found");
      }),
    });
    const failure = await deleteCourse(client, 42).catch((e: Error) => e);
    expect(failure.message).toContain(
      "Garmin has no course with this ID: already deleted, or ID wrong — check list-courses.",
    );
    expect(failure.message).not.toMatch(/Nothing was deleted/);
  });

  it("reports a definitive 4xx as nothing deleted", async () => {
    const client = fakeClient({
      deleteCourse: vi.fn(async () => {
        throw new GarminApiError(400, "Bad Request", "nope");
      }),
    });
    await expect(deleteCourse(client, 42)).rejects.toThrow(/Nothing was deleted\./);
  });

  it.each([
    ["5xx", new GarminApiError(503, "Service Unavailable")],
    ["408", new GarminApiError(408, "Request Timeout")],
    ["429 API error", new GarminApiError(429, "Too Many Requests")],
    ["rate limit", new GarminRateLimitError()],
    ["network", new GarminNetworkError("socket reset")],
    ["unconfirmed", new GarminUnconfirmedError("API error: 500 Internal Server Error")],
    ["unknown", new Error("boom")],
  ])("reports an unknown outcome on %s", async (_label, err) => {
    const client = fakeClient({
      deleteCourse: vi.fn(async () => {
        throw err;
      }),
    });
    const failure = await deleteCourse(client, 42).catch((e: Error) => e);
    expect(failure.message).toMatch(/outcome is unknown.*may already have been deleted/s);
    expect(failure.message).toMatch(/Check list-courses before retrying/);
    expect(failure.message).not.toMatch(/Nothing was deleted/);
  });
});

describe("delete-course handler sign-in context", () => {
  async function callDelete(courseClient: CourseClient, resumeFails = false) {
    const server = new McpServer({ name: "test", version: "0" });
    const deps = {
      getClient: () => ({
        resume: async () => {
          if (resumeFails) throw new GarminAuthError("no saved tokens");
        },
        pinned: () => courseClient,
      }),
      auth: { signInRequired: async () => new SignInRequiredError(undefined, 10) },
    } as unknown as ServerDeps;
    registerCourseTools(server, deps);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientTransport);
    const result = await client.callTool({ name: "delete-course", arguments: { courseId: 42 } });
    return (result.content as Array<{ text: string }>)[0]!.text;
  }

  it("appends the context exactly once when the delete itself hits an auth failure", async () => {
    const text = await callDelete(
      fakeClient({
        deleteCourse: vi.fn(async () => {
          throw new GarminTokenExpiredError("Token rejected after refresh");
        }),
      }),
    );
    expect(text).toMatch(/Not signed in/);
    expect(text.match(/Nothing was deleted; safe to retry after sign-in\./g)).toHaveLength(1);
  });

  it("appends the context exactly once when resuming fails first", async () => {
    const text = await callDelete(fakeClient(), true);
    expect(text.match(/Nothing was deleted; safe to retry after sign-in\./g)).toHaveLength(1);
  });
});

describe("course tools through connectapi (5xx/404 wiring)", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function realClient(routes: Record<string, () => Response>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const { pathname } = new URL(url);
        const route = routes[pathname];
        if (!route) throw new Error(`unexpected fetch ${url}`);
        return route();
      }),
    );
    const far = Math.floor(Date.now() / 1000) + 365 * 86_400;
    const client = new GarminClient({
      storage: {
        load: async () => ({
          oauth1: { oauth_token: "t", oauth_token_secret: "s", domain: "garmin.com" },
          oauth2: {
            access_token: "tok",
            token_type: "Bearer",
            refresh_token: "r",
            expires_in: 3600,
            expires_at: far,
            refresh_token_expires_in: 3600,
            refresh_token_expires_at: far,
          },
        }),
        save: async () => {},
        clear: async () => {},
      },
    });
    await client.resume();
    return client;
  }

  const catalogue = () => Response.json([{ typeId: 99, typeKey: "trail_running" }]);
  const boom = () =>
    Response.json({ message: "boom" }, { status: 500, statusText: "Internal Server Error" });

  it("import 5xx: nothing saved, no unconfirmed-change phrasing", async () => {
    const client = await realClient({
      "/activity-service/activity/activityTypes": catalogue,
      "/course-service/course/import": boom,
    });
    const failure = await createCourseFromGpx(client, { gpx: GPX }).catch((e: Error) => e);
    expect(failure.message).toMatch(/Nothing was saved.*retrying is safe/s);
    expect(failure.message).not.toMatch(/didn't confirm this change/);
    expect(failure.message).toContain("API error: 500");
  });

  it("create 5xx: outcome unknown, check list-courses", async () => {
    const client = await realClient({
      "/activity-service/activity/activityTypes": catalogue,
      "/course-service/course/import": () =>
        Response.json({
          courseId: null,
          geoPoints: [
            { latitude: 60.189, longitude: 24.976 },
            { latitude: 60.18, longitude: 24.99 },
          ],
          distanceMeter: 5840,
          sourceTypeId: null,
          startPoint: null,
        }),
      "/course-service/course": boom,
    });
    const failure = await createCourseFromGpx(client, { gpx: GPX }).catch((e: Error) => e);
    expect(failure.message).toMatch(/outcome is unknown.*Check list-courses/s);
    expect(failure.message).not.toMatch(/Nothing was saved/);
  });

  it("delete 5xx: outcome unknown; delete 404: already deleted or wrong ID", async () => {
    const failing = await realClient({ "/course-service/course/42": boom });
    await expect(deleteCourse(failing, 42)).rejects.toThrow(/outcome is unknown/);

    const missing = await realClient({
      "/course-service/course/42": () => new Response("", { status: 404, statusText: "Not Found" }),
    });
    const failure = await deleteCourse(missing, 42).catch((e: Error) => e);
    expect(failure.message).toContain("already deleted, or ID wrong — check list-courses.");
    expect(failure.message).not.toMatch(/Nothing was deleted/);
  });
});
