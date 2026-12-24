import { type Accessor, createContext } from "solid-js";

export const GameActionsSlot = createContext<Accessor<HTMLElement | undefined>>(() => undefined);
