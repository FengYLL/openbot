import { isNullableRoutineModel, isRoutineModelEntries } from "@openbot/contracts/ipc";
import { guardedDecoder } from "@openbot/contracts/ipc-decoding";

export const decodeRoutineModelEntries = guardedDecoder(isRoutineModelEntries, "routine models response");
export const decodeRoutineModelChoice = guardedDecoder(isNullableRoutineModel, "routine model response");
