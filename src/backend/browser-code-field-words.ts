import type { AppLanguage } from "@openbot/contracts/app-language";

interface CodeFieldWords {
  readonly code: RegExp;
  readonly authenticatorApp: RegExp;
  readonly message: RegExp;
  readonly otherField: RegExp;
}

const CODE_FIELD_WORDS: Record<Exclude<AppLanguage, "system" | "en">, CodeFieldWords> = {
  ar: {
    code: /رمز|كود/,
    authenticatorApp: /تطبيق (?:ال)?مصادقة/,
    message: /بريد|[إا]يميل|(?:رسالة|رسائل) (?:ال)?(?:نصية|قصيرة)/,
    otherField: /استرداد|استعادة|احتياطي|بديل|طوارئ|هاتف|جوال|خصم|قسيمة|هدية|دعوة|إحالة|بطاقة|دولة|البلد/,
  },
  de: {
    code: /\b(?:sicherheits|bestatigungs|einmal|verifizierungs|authentifizierungs|zugangs)code\b|\btan\b/,
    authenticatorApp: /\bauthentifi(?:zierungs|kator|kations) ?app\b|\bauthentifikator\b|\bauthentisierungs ?app\b/,
    message: /\b(?:text|kurz)nachricht|\bmail ?adresse|\b(?:per|ihre|deine) mail\b/,
    otherField:
      /wiederherstell|ersatz|sicherungs|notfall|telefon|gutschein|rabatt|geschenk|einladung|empfehlung|karte|postleit|lander|vorwahl/,
  },
  es: {
    code: /\bcodigo\b/,
    authenticatorApp: /\bautenticador|\b(?:app|aplicacion) de autenticacion\b/,
    message: /\bcorreos?\b|\bmensajes? de texto\b/,
    otherField:
      /recuper|respaldo|copia de seguridad|alternativ|emergenc|telefono|celular|movil|cupon|descuento|regalo|promocion|invitacion|referid|tarjeta|\bpais\b/,
  },
  fr: {
    code: /\bcode\b/,
    authenticatorApp: /\bauthentificat(?:eur|rice)\b|\bappli(?:cation)? d authentification\b/,
    message: /\bcourriels?\b|\bmessages? texte|\btextos?\b|\b(?:par|votre|adresse|boite) mail\b/,
    otherField: /recuper|secours|sauvegarde|urgence|reduction|cadeau|parrainage|invitation|carte|\bpays\b/,
  },
  he: {
    code: /קוד/,
    authenticatorApp: /אפליקציי?ת ה?(?:אימות|מאמת)(?:$| )/,
    message: /דוא ?ל|דואר אלקטרוני|מייל|מסרו[ןנ]|סמס|הודע(?:ת|ות) ה?טקסט/,
    otherField: /שחזור|גיבוי|חלופי|חירום|טלפון|נייד|קופון|הנחה|מתנה|הזמנה|כרטיס|מיקוד|מדינה/,
  },
  id: {
    code: /\bkode\b/,
    authenticatorApp: /\baplikasi (?:peng)?autentikasi\b|\bautentikator\b/,
    message: /\bsurel\b|\bpesan (?:teks|singkat)\b/,
    otherField: /pemulihan|cadangan|darurat|telepon|ponsel|diskon|kupon|hadiah|undangan|kartu|negara|\bpos\b/,
  },
  it: {
    code: /\bcodice\b/,
    authenticatorApp: /\bautenticatore\b|\b(?:app|applicazione) di autenticazione\b/,
    message: /\bposta elettronica\b|\bmessaggio? di testo\b|\b(?:via|tua|indirizzo) mail\b/,
    otherField:
      /recuper|riserva|emergenz|telefono|cellulare|sconto|buono|regalo|invito|carta|fiscale|prefisso|\bpaese\b/,
  },
  ja: {
    code: /コード|認証番号|確認番号/,
    authenticatorApp: /認証用?アプリ|google ?認証システム/,
    message: /メール|(?:ショート|テキスト) ?メッセージ/,
    otherField:
      /回復|復旧|復元|リカバリ|バックアップ|予備|緊急|電話|携帯|クーポン|割引|ギフト|プロモ|招待|紹介|カード|郵便|国コード|国番号/,
  },
  ko: {
    code: /코드|인증 ?번호/,
    authenticatorApp: /(?<!본인 ?)인증 ?(?:앱|어플|애플리케이션)|otp ?앱/,
    message: /메일|문자 ?메시지|문자로|문자를 ?(?:보|발송|전송)/,
    otherField: /복구|복원|백업|대체|비상|전화|휴대|쿠폰|할인|선물|초대|추천|카드|우편|국가/,
  },
  nl: {
    code: /\b(?:verificatie|beveiligings|authenticatie|toegangs|bevestigings)code\b/,
    authenticatorApp: /\b(?:authenticatie|verificatie) ?app\b/,
    message: /\btekstbericht|\bsms|\be ?mail|\bmailadres/,
    otherField:
      /herstel|reserve|\bback up|\bnoodcode|telefoon|korting|cadeau|uitnodiging|verwijzing|kaart|\bland(?:code|nummer)/,
  },
  pl: {
    code: /\bkod(?:u|em)?\b/,
    authenticatorApp: /\baplikacj\w* (?:do )?uwierzytelnia(?:jac|ni)/,
    message: /\bwiadomosc\w* tekstow|\bpoczt\w* elektron|\bmail(?:em|a|u)\b/,
    otherField: /odzysk|zapasow|awaryjn|telefon|rabat|kupon|prezent|zaprosz|polecaj|kart|poczt|\bkraj/,
  },
  pt: {
    code: /\bcodigo\b/,
    authenticatorApp: /\bautenticador|\b(?:app|aplicativo|aplicacao) de autenticacao\b/,
    message: /\bcorreio elec?tronico\b|\bmensage(?:m|ns) de texto\b/,
    otherField:
      /recuper|reserva|copia de seguranca|telefone|celular|telemovel|cupom|cupao|desconto|presente|convite|indicacao|cartao|\bcep\b/,
  },
  ru: {
    code: /код/,
    authenticatorApp: /аутентификатор|приложени\S* (?:для )?(?:аутентификации|проверки подлинности)/,
    message: /почт|смс|[еи]мейл|электронн\S* адрес|текстов\S* сообщени/,
    otherField:
      /резерв|восстанов|запасн|аварийн|телефон|промо|купон|скидк|подароч|приглаш|реферал|карт|индекс|(?:^| )стран/,
  },
  th: {
    code: /รหัส/,
    authenticatorApp: /แอ[ปพ](?:พลิเคชัน|พลิเคชั่น)? ?(?:การ)?(?:ตรวจสอบสิทธิ์|ยืนยันตัวตน|รับรองความถูกต้อง)/,
    message: /อีเมล|เอสเอ็มเอส|ข้อความ(?:ตัวอักษร|สั้น)/,
    otherField: /รหัสผ่าน|กู้คืน|สำรอง|ฉุกเฉิน|โทรศัพท์|มือถือ|ส่วนลด|คูปอง|ของขวัญ|เชิญ|แนะนำ|บัตร|ไปรษณีย์|ประเทศ/,
  },
  tr: {
    code: /\bkod(?:u|unu)?\b/,
    authenticatorApp: /\bdogrula(?:ma|y[ıi]c[ıi]) uygulama/,
    message: /\be ?posta|\b(?:k[ıi]sa|metin) mesaj|\bmail(?:iniz| adres)/,
    otherField: /kurtarma|yedek|\bacil\b|telefon|indirim|kupon|hediye|davet|referans|kart|posta|\bulke/,
  },
  zh: {
    code: /验证码|动态码|安全码|代码/,
    authenticatorApp: /(?:验证|认证)(?:器|应用程序| ?app)|身份(?:验证|认证)应用/,
    message: /邮|短信|文字消息/,
    otherField: /恢复|备用|备份|应急|紧急|手机|电话|优惠|折扣|礼品|邀请|推荐|卡|国家|区号/,
  },
  "zh-Hant": {
    code: /驗證碼|動態碼|安全碼|代碼/,
    authenticatorApp: /(?:驗證|認證)(?:器|應用程式| ?app)/,
    message: /郵|簡訊|短訊|文字訊息/,
    otherField: /復原|恢復|備用|備份|救援|緊急|手機|電話|優惠|折扣|禮|邀請|推薦|卡|國家|區號/,
  },
};

function withoutAccents(pattern: string): string {
  return pattern
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");
}

function anyLanguage(kind: keyof CodeFieldWords): string {
  return `/${Object.values(CODE_FIELD_WORDS)
    .map((words) => withoutAccents(words[kind].source))
    .join("|")}/`;
}

export const CODE_FIELD_WORDS_SCRIPT = `const translated = { code: ${anyLanguage("code")}, authenticatorApp: ${anyLanguage("authenticatorApp")}, message: ${anyLanguage("message")}, otherField: ${anyLanguage("otherField")} };`;
