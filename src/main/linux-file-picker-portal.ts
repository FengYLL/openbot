import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Message, type MessageBus, sessionBus } from "@particle/dbus-next";
import { Effect, Schema } from "effect";

const logger = createOpenBotLogger("linux-file-picker-portal");

const PORTAL = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const DBUS = "org.freedesktop.DBus";
const FIRST_VERSION_FOR_FOLDERS = 3;
const ANSWER_TIMEOUT = "2 seconds";
const REQUEST_OWNER_NODE = /<node name="([^"/]+)"/gu;

const decodeVersion = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ value: Schema.Number })]));
const decodeText = Schema.decodeUnknownEffect(Schema.Tuple([Schema.String]));
const decodeProcessId = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Number]));

function call(bus: MessageBus, message: ConstructorParameters<typeof Message>[0]) {
  return Effect.tryPromise(() => bus.call(new Message(message))).pipe(Effect.map((reply) => reply?.body));
}

const portalOpensFilePickers = Effect.fn("LinuxFilePickerPortal.opensFilePickers")(function* (bus: MessageBus) {
  const body = yield* call(bus, {
    destination: PORTAL,
    path: PORTAL_PATH,
    interface: "org.freedesktop.DBus.Properties",
    member: "Get",
    signature: "ss",
    body: ["org.freedesktop.portal.FileChooser", "version"],
  });
  const [version] = yield* decodeVersion(body);
  return version.value >= FIRST_VERSION_FOR_FOLDERS;
});

const requestOwners = Effect.fn("LinuxFilePickerPortal.requestOwners")(function* (bus: MessageBus) {
  const body = yield* call(bus, {
    destination: PORTAL,
    path: `${PORTAL_PATH}/request`,
    interface: "org.freedesktop.DBus.Introspectable",
    member: "Introspect",
  });
  const [description] = yield* decodeText(body);
  return Array.from(description.matchAll(REQUEST_OWNER_NODE), ([, node = ""]) => `:${node.replaceAll("_", ".")}`);
});

const processOf = Effect.fn("LinuxFilePickerPortal.processOf")(function* (bus: MessageBus, connection: string) {
  const body = yield* call(bus, {
    destination: DBUS,
    path: "/org/freedesktop/DBus",
    interface: DBUS,
    member: "GetConnectionUnixProcessID",
    signature: "s",
    body: [connection],
  });
  const [processId] = yield* decodeProcessId(body);
  return processId;
});

export const noFilePickerIsOpen = Effect.fn("LinuxFilePickerPortal.noFilePickerIsOpen")(
  function* () {
    const bus = yield* Effect.acquireRelease(
      Effect.try(() => sessionBus().on("error", () => undefined)),
      (opened) => Effect.sync(() => opened.disconnect()),
    );
    if (!(yield* portalOpensFilePickers(bus))) return false;
    const owners = yield* requestOwners(bus);
    const processes = yield* Effect.all(owners.map((owner) => processOf(bus, owner)));
    return !processes.includes(process.pid);
  },
  Effect.scoped,
  Effect.timeout(ANSWER_TIMEOUT),
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      logger.info("The desktop did not tell if a file picker is open.", { cause: toLogValue(cause) });
      return false;
    }),
  ),
);
