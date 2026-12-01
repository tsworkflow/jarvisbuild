/**
 * WP-AUTH2a fiks-runde 2 (N-1): katalog over EKSOTISKE KASTEDE VERDIER som en adapterhook, en lesefunksjon eller en transport kan finne på å kaste (en bevisst feilformet kastet verdi eller en adapter-bug).
 * Pipelinen skal gjøre ALLE disse til en fast, kodet årsak (`[A-Za-z0-9_:.-]`, aldri rå tekst) - aldri et kast ut av `preflight()`/`verify()`, og aldri en utført mutasjon uten ferdigstilt ledger-rad og audit-rad.
 *
 * `code` er den FORVENTEDE feilkoden (`errorCode` i `class-c-pipeline.ts`): lesbare former gir den kodede teksten, former som ikke kan leses (kast under lesing/koersjon) gir den faste `unreadable_error`.
 * `innerMarker` står i feilen som selve den eksotiske verdien kaster når den leses (getter, `toString`, Proxy-felle): den teksten skal ALDRI havne i et resultat, i ledgeren eller i audit.
 */
export const INNER_MARKER = "EXOTIC_INNER_MARKER";

export interface ExoticShape {
  id: string;
  /** Lager en FERSK verdi (aldri delt mellom tester). */
  make: () => unknown;
  /** Forventet kode fra `errorCode` (før kutt til 30 tegn i `adapter_error:<kode>`). */
  code: string;
  /** Sann hvis lesing/koersjon av verdien kaster (da er koden alltid `unreadable_error`). */
  unreadable: boolean;
  /** Sann hvis `instanceof` på verdien kaster (Proxy med `getPrototypeOf`-felle): dekker også `instanceof RollbackInvalid` i `buildRollback`. */
  instanceofThrows?: boolean;
}

const inner = (where: string): Error => new Error(`${INNER_MARKER}:${where}`);

export const EXOTIC_SHAPES: readonly ExoticShape[] = [
  { id: "null_prototype", make: () => Object.create(null) as unknown, code: "unreadable_error", unreadable: true },
  { id: "error_message_number", make: () => Object.assign(new Error("x"), { message: 42 as unknown as string }), code: "Error:_42", unreadable: false },
  { id: "error_message_object", make: () => Object.assign(new Error("x"), { message: {} as unknown as string }), code: "Error:__object_Object_", unreadable: false },
  { id: "error_message_null_prototype", make: () => Object.assign(new Error("x"), { message: Object.create(null) as unknown as string }), code: "unreadable_error", unreadable: true },
  { id: "error_message_undefined", make: () => Object.assign(new Error("x"), { message: undefined as unknown as string }), code: "Error", unreadable: false },
  { id: "plain_object_message_number", make: () => ({ message: 1 }), code: "_object_Object_", unreadable: false },
  { id: "plain_object_message_object", make: () => ({ message: {} }), code: "_object_Object_", unreadable: false },
  { id: "symbol", make: () => Symbol("boom"), code: "Symbol_boom_", unreadable: false },
  { id: "bigint", make: () => BigInt(10), code: "10", unreadable: false },
  { id: "getter_throws", make: () => Object.defineProperty(new Error("x"), "message", { get(): never { throw inner("getter"); } }), code: "unreadable_error", unreadable: true },
  { id: "to_string_throws", make: () => ({ toString(): never { throw inner("toString"); } }), code: "unreadable_error", unreadable: true },
  { id: "to_primitive_returns_object", make: () => ({ [Symbol.toPrimitive](): unknown { return {}; } }), code: "unreadable_error", unreadable: true },
  {
    id: "proxy_throws",
    make: () => new Proxy({}, {
      get(): never { throw inner("get"); },
      getPrototypeOf(): never { throw inner("getPrototypeOf"); },
      has(): never { throw inner("has"); },
      ownKeys(): never { throw inner("ownKeys"); },
      getOwnPropertyDescriptor(): never { throw inner("getOwnPropertyDescriptor"); }
    }),
    code: "unreadable_error", unreadable: true, instanceofThrows: true
  },
  { id: "proxy_of_error", make: () => new Proxy(new Error("x"), { get(): never { throw inner("get"); } }), code: "unreadable_error", unreadable: true },
  { id: "plain_string", make: () => "plain vendor failure", code: "plain_vendor_failure", unreadable: false },
  { id: "number", make: () => 42, code: "42", unreadable: false },
  { id: "null", make: () => null, code: "null", unreadable: false },
  { id: "undefined", make: () => undefined, code: "undefined", unreadable: false }
];

/** Kaster en fersk eksotisk verdi (typet `never`, slik at den kan brukes som adapterhook). */
export function thrower(shape: ExoticShape): () => never {
  return () => { throw shape.make(); };
}

/** Trygg beskrivelse av en verdi til feilmeldinger i testene (aldri et nytt kast, aldri tekst fra selve verdien). */
export function describeThrown(value: unknown): string {
  try {
    if (value instanceof Error) return `${value.name}:${typeof value.message === "string" ? value.message.slice(0, 80) : "non-string-message"}`;
    return typeof value;
  } catch {
    return "unreadable";
  }
}
