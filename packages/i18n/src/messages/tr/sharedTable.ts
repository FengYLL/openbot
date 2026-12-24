import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/sharedTable";

export const messages = {
  "sharedTable.title": "Tablo listesi",
  "sharedTable.description": "Ajanların görevler arasında sakladıkları, her kayıt kümesini başlatan ajanla birlikte",
  "sharedTable.close": "Tablo listesini kapat",
  "sharedTable.loading": "Tablolar getiriliyor…",
  "sharedTable.empty":
    "Henüz tablo yok. Bir görev turlar arasında kayıt gerektirdiğinde ajan kendisi bir tablo oluşturur ve her ajan onu kullanabilir.",
  "sharedTable.loadFailed": "Tablolar getirilemedi.",
  "sharedTable.deleteFailed": "Bu öğe silinemedi.",
  "sharedTable.madeOutside": "OpenBot dışında oluşturuldu · her ajan silebilir",
  "sharedTable.keptBy": "Sahibi: {name}",
  "sharedTable.keptByDeleted": "Sahibi olan ajan artık yok",
  "sharedTable.deleteName": "{name} öğesini sil",
  "sharedTable.confirmDelete": "Bu, her ajan için silinsin mi? Kayıtlar geri getirilemez.",
  "sharedTable.notCounted": "hesaba katılmadı",
  "sharedTable.records": {
    one: "{count} adet kayıt",
    other: "{count} adet kayıt",
  },
  "sharedTable.openName": "{name} tablosunu aç",
  "sharedTable.search": "Kayıt ara",
  "sharedTable.loadingRecords": "Kayıtlar yükleniyor…",
  "sharedTable.readFailed": "Kayıtlar yüklenemedi.",
  "sharedTable.noRecords": "Bu tabloda henüz kayıt yok.",
  "sharedTable.noMatch": "Eşleşen kayıt yok.",
  "sharedTable.record": "Kayıt",
  "sharedTable.previousRecord": "Önceki kayıt",
  "sharedTable.nextRecord": "Sonraki kayıt",
  "sharedTable.closeRecord": "Kaydı kapat",
  "sharedTable.emptyValue": "Boş",
} as const satisfies PartialTranslation<typeof source>;
