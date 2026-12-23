import { describe, it, expect } from "vitest";
import {
  buildLiveRows,
  filterLiveRows,
  liveSubRows,
  lampFromTag,
  searchLiveRows,
  sortLiveRows,
  splitRetired,
} from "./live-rows";
import type { DeviceCurrent, EdgeCurrent, TagCurrent } from "@/lib/api-client";

const NOW = Date.parse("2026-08-28T15:00:00Z");
const fresh = "2026-08-28T14:59:50Z"; // 10 s: dentro del umbral de 45 s
const stale = "2026-08-28T14:00:00Z"; // una hora: fuera del umbral

function edge(code: string, status = "online", lastSeen = fresh): EdgeCurrent {
  return {
    site_code: "plant-a",
    line_code: null,
    area_code: null,
    cell_code: null,
    edge_code: code,
    status,
    last_seen_at: lastSeen,
    outbox_depth: 0,
    outbox_oldest_secs: null,
    action_metrics: {},
  };
}

function device(edgeCode: string, code: string, state = "connected"): DeviceCurrent {
  return {
    site_code: "plant-a",
    line_code: null,
    area_code: null,
    cell_code: null,
    edge_code: edgeCode,
    device_code: code,
    connection_id: null,
    state,
    severity: "info",
    reason: null,
    tags_connected: 3,
    tags_stale: 1,
    tags_disconnected: 0,
    last_change_at: fresh,
    // El backend lo deriva del MAX(ts) de los tags; en los fixtures coincide con `fresh`.
    last_seen_at: fresh,
  };
}

function tag(edgeCode: string, deviceCode: string, code: string, quality = "Good"): TagCurrent {
  return {
    tag_code: code,
    device_code: deviceCode,
    site_code: "plant-a",
    line_code: null,
    area_code: null,
    cell_code: null,
    edge_code: edgeCode,
    ts: fresh,
    value: 42,
    quality: { status: quality, reason: null },
    source: "modbus",
    metadata_json: {},
    expected_interval_ms: null,
    tag_status: "connected",
  };
}

describe("buildLiveRows", () => {
  it("cuelga cada tag del device que lo reporta", () => {
    const rows = buildLiveRows(
      [device("e1", "d1")],
      [edge("e1")],
      [tag("e1", "d1", "t2"), tag("e1", "d1", "t1")],
      NOW
    );
    expect(rows).toHaveLength(1);
    expect(liveSubRows(rows[0])?.map((r) => r.code)).toEqual(["t1", "t2"]);
  });

  it("una fila de tag no tiene hijos", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [tag("e1", "d1", "t1")], NOW);
    const child = liveSubRows(rows[0])?.[0];
    expect(child && liveSubRows(child)).toBeUndefined();
  });

  // El mismo device_code aparece bajo dos edges distintos en los datos reales
  // (dev_scale_manual_1 en edge-01 y en edge-com-01). Si el id no incluyera el edge, las dos
  // filas colisionarian y expandir una abriria la otra.
  it("da ids distintos al mismo device_code bajo edges distintos", () => {
    const rows = buildLiveRows(
      [device("e1", "shared"), device("e2", "shared")],
      [edge("e1"), edge("e2")],
      [],
      NOW
    );
    const ids = rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(2);
  });

  it("los ids son estables entre refetches: mismos datos, mismos ids", () => {
    const args = [[device("e1", "d1")], [edge("e1")], [tag("e1", "d1", "t1")]] as const;
    const first = buildLiveRows(args[0], args[1], args[2], NOW);
    const second = buildLiveRows(args[0], args[1], args[2], NOW + 2500);
    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
  });

  // Este es el caso que importa de verdad: entre un poll y el siguiente el backend puede
  // devolver los devices en otro orden. Con ids por indice, lo expandido saltaria de fila.
  it("los ids no dependen del orden en que llega el array", () => {
    const a = device("e1", "aaa");
    const b = device("e1", "bbb");
    const one = buildLiveRows([a, b], [edge("e1")], [], NOW).map((r) => r.id);
    const two = buildLiveRows([b, a], [edge("e1")], [], NOW).map((r) => r.id);
    expect(two).toEqual(one);
  });

  it("marca todo como caido cuando el edge esta fuera del umbral de heartbeat", () => {
    const rows = buildLiveRows(
      [device("e1", "d1")],
      [edge("e1", "online", stale)],
      [tag("e1", "d1", "t1", "Good")],
      NOW
    );
    expect(rows[0].lamp).toBe("bad");
    expect(liveSubRows(rows[0])?.[0].lamp).toBe("bad");
  });
});

describe("lampFromTag", () => {
  it.each([
    ["Good", "good"],
    ["Stale", "warn"],
    ["Bad", "bad"],
    ["", "warn"],
  ])("calidad %s -> %s", (quality, expected) => {
    expect(lampFromTag(tag("e1", "d1", "t1", quality), true)).toBe(expected);
  });

  it("el edge caido gana sobre cualquier calidad del tag", () => {
    expect(lampFromTag(tag("e1", "d1", "t1", "Good"), false)).toBe("bad");
  });
});

describe("campos de display", () => {
  // Sin tags, el resumen son los contadores del DTO. Van estructurados y no como texto: el
  // texto lo arma el renderer con i18n (antes era "3 ok · 1 stale · 0 caidos" fijo en el modulo).
  it("la fila de device sin tags expone los contadores del DTO", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [], NOW);
    expect(rows[0].detail).toBe("");
    expect(rows[0].counts).toEqual({ ok: 3, stale: 1, down: 0 });
  });

  it("la fila de tag muestra valor con unidad", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [tag("e1", "d1", "t1")], NOW);
    expect(liveSubRows(rows[0])?.[0].detail).toBe("42");
  });

  // El edge solo se muestra en la fila del device; los tags lo heredan visualmente del padre.
  it("la fila de tag deja la columna de edge vacia pero conserva edgeCode para las acciones", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [tag("e1", "d1", "t1")], NOW);
    const child = liveSubRows(rows[0])?.[0];
    expect(child?.edge).toBe("");
    expect(child?.edgeCode).toBe("e1");
  });
});

describe("filterLiveRows", () => {
  const rows = buildLiveRows(
    [device("e1", "bomba-01"), device("e2", "balanza-02")],
    [edge("e1"), edge("e2")],
    [
      tag("e1", "bomba-01", "presion"),
      tag("e1", "bomba-01", "caudal"),
      tag("e2", "balanza-02", "peso"),
    ],
    NOW
  );

  it("sin filtros activos devuelve todo", () => {
    expect(filterLiveRows(rows, [])).toHaveLength(2);
    expect(filterLiveRows(rows, [{ id: "code", value: "  " }])).toHaveLength(2);
  });

  it("si el device coincide, se muestra con TODOS sus tags", () => {
    const out = filterLiveRows(rows, [{ id: "code", value: "bomba" }]);
    expect(out).toHaveLength(1);
    expect(liveSubRows(out[0])).toHaveLength(2);
  });

  // Sin esta regla, filtrar por un tag esconderia el device que lo contiene y no se veria nada.
  it("si coincide un tag, se conserva su device -- con solo los tags que coinciden", () => {
    const out = filterLiveRows(rows, [{ id: "code", value: "caudal" }]);
    expect(out).toHaveLength(1);
    expect(out[0].code).toBe("bomba-01");
    expect(liveSubRows(out[0])?.map((r) => r.code)).toEqual(["caudal"]);
  });

  it("descarta el device cuando no coinciden ni el ni sus tags", () => {
    expect(filterLiveRows(rows, [{ id: "code", value: "inexistente" }])).toHaveLength(0);
  });

  it("filtra por edge, que es una columna solo de la fila de device", () => {
    const out = filterLiveRows(rows, [{ id: "edge", value: "e2" }]);
    expect(out).toHaveLength(1);
    expect(out[0].code).toBe("balanza-02");
  });

  it("combina varios filtros con AND", () => {
    expect(
      filterLiveRows(rows, [
        { id: "code", value: "bomba" },
        { id: "edge", value: "e2" },
      ])
    ).toHaveLength(0);
  });

  it("no muta el arreglo original al recortar los tags", () => {
    filterLiveRows(rows, [{ id: "code", value: "caudal" }]);
    expect(liveSubRows(rows[0])).toHaveLength(2);
  });
});

describe("edges sin devices", () => {
  // Un edge que dejo de reportar del todo es exactamente el modo de falla que el operador
  // necesita ver. Si no apareciera como fila, su Reset quedaria inalcanzable.
  it("aparece como fila propia cuando ningun device lo reporta", () => {
    const rows = buildLiveRows([], [edge("mudo")], [], NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("edge");
    expect(rows[0].code).toBe("mudo");
    expect(rows[0].edgeCode).toBe("mudo");
    // La columna Edge queda vacia: el codigo de la fila ya ES el edge.
    expect(rows[0].edge).toBe("");
  });

  it("no se duplica cuando el edge SI tiene devices", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [], NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("device");
  });

  it("un edge fuera del umbral de heartbeat se marca como caido", () => {
    const rows = buildLiveRows([], [edge("mudo", "online", stale)], [], NOW);
    expect(rows[0].lamp).toBe("bad");
  });

  it("convive con los devices de otros edges", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1"), edge("mudo")], [], NOW);
    expect(rows.map((r) => r.kind)).toEqual(["device", "edge"]);
  });
});

describe("la fila del device muestra valores, no contadores", () => {
  it("con un solo tag muestra su valor directo, sin hacer expandir", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [tag("e1", "d1", "t1")], NOW);
    expect(rows[0].detail).toBe("42");
  });

  it("con varios tags los une", () => {
    const rows = buildLiveRows(
      [device("e1", "d1")],
      [edge("e1")],
      [tag("e1", "d1", "t1"), tag("e1", "d1", "t2")],
      NOW
    );
    expect(rows[0].detail).toBe("42 · 42");
  });

  it("a partir del cuarto tag corta con +N para no reventar la columna", () => {
    const many = ["t1", "t2", "t3", "t4", "t5"].map((c) => tag("e1", "d1", c));
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], many, NOW);
    expect(rows[0].detail).toBe("42 · 42 · 42 +2");
  });

  it("sin tags cae a los contadores, que es lo unico que queda", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [], NOW);
    expect(rows[0].counts).toEqual({ ok: 3, stale: 1, down: 0 });
  });

  // Caso real del termohigrometro: antes se leia "0 · 1 · 51.7 +2" (alarma, estado, humedad) y
  // la temperatura quedaba escondida en el "+2", por el orden alfabetico.
  it("resume con las mediciones y deja alarma/estado/comunicacion para el +N", () => {
    const th = [
      { ...tag("e1", "d1", "tag_th_b01_alm"), value: 0 },
      { ...tag("e1", "d1", "tag_th_b01_estado"), value: 1 },
      { ...tag("e1", "d1", "tag_th_b01_hr"), value: 51.7 },
      { ...tag("e1", "d1", "tag_th_b01_temp"), value: 22.3 },
      { ...tag("e1", "d1", "tag_th_b01_vis"), value: 1 },
    ];
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], th, NOW);
    expect(rows[0].detail).toBe("51.7 · 22.3 +3");
    expect(liveSubRows(rows[0])?.map((r) => r.code)).toEqual([
      "tag_th_b01_hr",
      "tag_th_b01_temp",
      "tag_th_b01_alm",
      "tag_th_b01_estado",
      "tag_th_b01_vis",
    ]);
  });

  it("si todos los tags son auxiliares, los muestra igual", () => {
    const aux = [{ ...tag("e1", "d1", "x_estado"), value: 1 }];
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], aux, NOW);
    expect(rows[0].detail).toBe("1");
  });
});

describe("valueState: un valor viejo no se ve como vigente", () => {
  it("vigente con edge vivo y calidad buena", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [tag("e1", "d1", "t1")], NOW);
    expect(rows[0].valueState).toBe("live");
    expect(liveSubRows(rows[0])?.[0].valueState).toBe("live");
  });

  it("viejo cuando el edge dejo de reportar: es el ultimo valor conocido", () => {
    const rows = buildLiveRows(
      [device("e1", "d1")],
      [edge("e1", "online", stale)],
      [tag("e1", "d1", "t1", "Good")],
      NOW
    );
    expect(rows[0].valueState).toBe("stale");
    expect(liveSubRows(rows[0])?.[0].valueState).toBe("stale");
  });

  it("malo con calidad Bad, y conserva el motivo que antes quedaba escondido", () => {
    const bad = {
      ...tag("e1", "d1", "t1", "Bad"),
      quality: { status: "Bad", reason: "CommunicationFailure" },
    };
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [bad], NOW);
    const child = liveSubRows(rows[0])?.[0];
    expect(child?.valueState).toBe("bad");
    expect(child?.qualityReason).toBe("CommunicationFailure");
  });
});

describe("significado de los valores", () => {
  it("un tag con value_labels muestra el numero y lo que significa", () => {
    const vis = {
      ...tag("e1", "d1", "t_vis"),
      value: 2,
      metadata_json: { value_labels: { "1": "Comunica", "2": "Falla" } },
    };
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [vis], NOW);
    expect(liveSubRows(rows[0])?.[0].detail).toBe("2 · Falla");
  });

  it("un tag sin significados se ve como siempre", () => {
    const temp = { ...tag("e1", "d1", "t_temp"), value: "17.9 degC" };
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [temp], NOW);
    expect(liveSubRows(rows[0])?.[0].detail).toBe("17.9 degC");
  });
});

describe("fechas: cada tag muestra la suya", () => {
  // Antes la fecha del tag se dejaba en blanco cuando era IGUAL a la del dispositivo. Pero
  // `last_seen_at` del dispositivo es el MAX(ts) de sus tags, que llegan con microsegundos de
  // diferencia: la igualdad solo se daba en el tag mas reciente, que es justo el que quedaba en
  // blanco -- uno por dispositivo, saltando de tag en tag segun quien reportara ultimo.
  it("el tag mas reciente del dispositivo no queda en blanco", () => {
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [tag("e1", "d1", "t1")], NOW);
    expect(rows[0].lastSeen).toBe(fresh);
    expect(liveSubRows(rows[0])?.[0].lastSeen).toBe(fresh);
  });

  it("todos los tags de un dispositivo tienen fecha, sea cual sea el ultimo en reportar", () => {
    const viejo = { ...tag("e1", "d1", "t1"), ts: "2026-08-28T14:59:49.999900Z" };
    const nuevo = { ...tag("e1", "d1", "t2"), ts: fresh };
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [viejo, nuevo], NOW);
    expect(liveSubRows(rows[0])?.map((r) => r.lastSeen)).toEqual([viejo.ts, nuevo.ts]);
  });

  it("un tag desfasado muestra su propia fecha", () => {
    const rezagado = { ...tag("e1", "d1", "t1"), ts: "2026-08-28T14:30:00Z" };
    const rows = buildLiveRows([device("e1", "d1")], [edge("e1")], [rezagado], NOW);
    expect(liveSubRows(rows[0])?.[0].lastSeen).toBe("2026-08-28T14:30:00Z");
  });

  // last_seen_at es nullable: un dispositivo sin tags no tiene de donde derivarlo.
  it("tolera last_seen_at null sin romper la fila", () => {
    const sinFecha = { ...device("e1", "d1"), last_seen_at: null };
    const rows = buildLiveRows([sinFecha], [edge("e1")], [], NOW);
    expect(rows[0].lastSeen).toBe("");
  });
});

describe("splitRetired: los restos de pruebas no se mezclan con la planta", () => {
  const longAgo = "2026-08-01T10:00:00Z"; // casi un mes antes de NOW
  const yesterday = "2026-08-27T15:00:00Z";

  it("separa los devices de un edge que no reporta hace mas de una semana", () => {
    const edges = [edge("real"), edge("viejo", "online", longAgo)];
    const rows = buildLiveRows([device("real", "d1"), device("viejo", "d2")], edges, [], NOW);
    const { active, retired } = splitRetired(rows, edges, NOW);
    expect(active.map((r) => r.code)).toEqual(["d1"]);
    expect(retired.map((r) => r.code)).toEqual(["d2"]);
  });

  it("un edge callado desde ayer sigue activo: corre bajo solicitud", () => {
    const edges = [edge("balanza", "online", yesterday)];
    const rows = buildLiveRows([device("balanza", "d1")], edges, [], NOW);
    expect(splitRetired(rows, edges, NOW).active).toHaveLength(1);
  });

  it("un device que todavia no reporto NO se oculta si su edge esta activo", () => {
    const edges = [edge("real")];
    const nuevo = { ...device("real", "recien-agregado"), last_seen_at: null };
    const rows = buildLiveRows([nuevo], edges, [], NOW);
    expect(splitRetired(rows, edges, NOW).active.map((r) => r.code)).toEqual(["recien-agregado"]);
  });

  it("tambien separa las filas de edge sin devices", () => {
    const edges = [edge("huerfano-viejo", "online", longAgo)];
    const rows = buildLiveRows([], edges, [], NOW);
    expect(splitRetired(rows, edges, NOW).retired.map((r) => r.code)).toEqual(["huerfano-viejo"]);
  });
});

describe("sortLiveRows", () => {
  const rows = buildLiveRows(
    [device("e2", "bbb"), device("e1", "ccc"), device("e3", "aaa")],
    [edge("e1"), edge("e2"), edge("e3")],
    [tag("e1", "ccc", "t2"), tag("e1", "ccc", "t1")],
    NOW
  );

  it("sin orden pedido conserva el orden de armado", () => {
    expect(sortLiveRows(rows, []).map((r) => r.code)).toEqual(rows.map((r) => r.code));
  });

  it("ordena por la columna pedida, ascendente y descendente", () => {
    expect(sortLiveRows(rows, [{ id: "code", desc: false }]).map((r) => r.code)).toEqual([
      "aaa",
      "bbb",
      "ccc",
    ]);
    expect(sortLiveRows(rows, [{ id: "edge", desc: true }]).map((r) => r.edge)).toEqual([
      "e3",
      "e2",
      "e1",
    ]);
  });

  it("ordena solo los devices: los tags siguen colgados de su padre en su orden", () => {
    const sorted = sortLiveRows(rows, [{ id: "code", desc: true }]);
    expect(liveSubRows(sorted[0])?.map((r) => r.code)).toEqual(["t1", "t2"]);
  });
});

describe("searchLiveRows", () => {
  const rows = buildLiveRows(
    [device("th-mp01", "TH-B01"), device("lcc01", "BALA11")],
    [edge("th-mp01"), edge("lcc01")],
    [tag("th-mp01", "TH-B01", "tag_th_b01_temp"), tag("lcc01", "BALA11", "tag_peso")],
    NOW
  );

  it("vacio devuelve todo", () => {
    expect(searchLiveRows(rows, "  ")).toHaveLength(2);
  });

  it("encuentra por codigo de device o edge, sin distinguir mayusculas", () => {
    expect(searchLiveRows(rows, "bala").map((r) => r.code)).toEqual(["BALA11"]);
    expect(searchLiveRows(rows, "TH-MP").map((r) => r.code)).toEqual(["TH-B01"]);
  });

  it("encuentra por codigo de tag y conserva el device que lo contiene", () => {
    const out = searchLiveRows(rows, "temp");
    expect(out.map((r) => r.code)).toEqual(["TH-B01"]);
    expect(liveSubRows(out[0])?.map((r) => r.code)).toEqual(["tag_th_b01_temp"]);
  });
});
