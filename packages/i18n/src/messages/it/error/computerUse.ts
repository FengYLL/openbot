import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/computerUse";

export const messages = {
  "error.computerUse.noAppToDrag": "Questa build di OpenBot non ha alcuna applicazione da trascinare.",
  "error.computerUse.helpWindowChanged":
    "La finestra della guida ai permessi è cambiata prima dell’inizio del trascinamento.",
  "error.computerUse.noAppToShow": "Questa build di OpenBot non ha alcuna applicazione da mostrare.",
  "error.computerUse.noDriver": "Questo computer non ha un driver per il Controllo del computer.",
  "error.computerUse.socketPathTooLong":
    "Il percorso del socket del Controllo del computer è di {length} caratteri e questo sistema ne consente {limit}.",
  "error.computerUse.socketDirectoryNotDirectory":
    "La directory del socket del Controllo del computer {path} non è una directory.",
  "error.computerUse.socketDirectoryOtherOwner":
    "La directory del socket del Controllo del computer {path} appartiene a un altro utente.",
  "error.computerUse.socketDirectoryShared":
    "La cartella del socket del Controllo del computer {path} è aperta ad altri utenti.",
  "error.computerUse.socketNotReady": "Non ha accettato una connessione in {seconds} secondi. {reason}",
  "error.computerUse.stoppedByUser":
    "L’utente ha fermato il Controllo del computer per questo agente. Non usare di nuovo il Controllo del computer in questo turno.",
  "error.computerUse.typingUnconfirmed":
    "type_text ha inviato i tasti, ma il campo non ha mostrato modifiche, quindi non si sa se il testo è arrivato.",
  "error.computerUse.typingUnconfirmedNext":
    "Leggi lo schermo prima di digitare di nuovo. Il testo può essere già presente: digita solo ciò che manca.",
} as const satisfies PartialTranslation<typeof source>;
